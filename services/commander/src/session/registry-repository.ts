import { AiGrant, SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer, Option, Schema } from "effect";

import type { SqlExecutor } from "../storage/sql";
import { StorageError } from "./session-repository";

export interface RegistryEntry {
  readonly summary: SessionSummary;
  readonly updated_at_ms: number;
}

/** What a row says of the grant of its session. */
export interface GrantRow {
  readonly session_id: string;
  readonly faction: string;
  readonly connected: boolean;
  readonly mission_ended: boolean;
  /** `null` when the row has none, or one this Commander cannot read. */
  readonly grant: AiGrant | null;
}

export interface RegistryRepositoryShape {
  readonly upsert: (summary: SessionSummary, atMs: number) => Effect.Effect<void, StorageError>;
  /**
   * Every live session, then at most `limit` of the others; each kind most
   * recently updated first. Live: the summary says connected, and its last
   * tick, or without one its last update, is not before `liveSinceMs`.
   */
  readonly list: (
    limit: number,
    liveSinceMs: number,
  ) => Effect.Effect<ReadonlyArray<RegistryEntry>, StorageError>;
  /** Every row that is connected or has a grant; of the rest of a summary nothing is read. */
  readonly listGrants: Effect.Effect<ReadonlyArray<GrantRow>, StorageError>;
  /** Whether there was a row. */
  readonly remove: (sessionId: string, faction: string) => Effect.Effect<boolean, StorageError>;
  /**
   * Drops the rows last updated before `deadBeforeMs`, and those of sessions
   * that never sent a tick last updated before `unusedBeforeMs`.
   */
  readonly prune: (
    deadBeforeMs: number,
    unusedBeforeMs: number,
  ) => Effect.Effect<void, StorageError>;
}

/** The only module that knows the registry's SQL schema. */
export class RegistryRepository extends Context.Service<
  RegistryRepository,
  RegistryRepositoryShape
>()("@stavka/commander/RegistryRepository") {}

const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionSummary));

const decodeGrant = Schema.decodeUnknownOption(Schema.fromJsonString(AiGrant));

/** Takes one binding, the time a live session was last heard at or after. */
const LIVE = `json_extract(summary, '$.connected')
  AND COALESCE(json_extract(summary, '$.last_tick_at_ms'), updated_at_ms) >= ?`;

export const makeRegistryRepository = (
  sql: SqlExecutor,
): Effect.Effect<RegistryRepositoryShape, StorageError> =>
  Effect.gen(function* () {
    const attempt = <A>(operation: string, body: () => A) =>
      Effect.try({ try: body, catch: (cause) => new StorageError({ operation, cause }) });
    yield* attempt("initialize registry", () =>
      sql.run(`CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT NOT NULL,
        faction TEXT NOT NULL,
        summary TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY (session_id, faction)
      )`),
    );
    yield* attempt("initialize registry", () =>
      sql.run("CREATE INDEX IF NOT EXISTS sessions_updated ON sessions (updated_at_ms)"),
    );
    return {
      upsert: (summary, atMs) =>
        attempt("upsert session", () =>
          sql.run(
            `INSERT INTO sessions (session_id, faction, summary, updated_at_ms) VALUES (?, ?, ?, ?)
             ON CONFLICT (session_id, faction)
             DO UPDATE SET summary = excluded.summary, updated_at_ms = excluded.updated_at_ms`,
            summary.session_id,
            summary.faction,
            JSON.stringify(summary),
            atMs,
          ),
        ).pipe(Effect.asVoid),
      listGrants: attempt("list grants", () =>
        sql
          .run(
            `SELECT session_id, faction,
               json_extract(summary, '$.connected') AS connected,
               json_extract(summary, '$.mission_ended') AS mission_ended,
               json_extract(summary, '$.grant') AS ai_grant
             FROM sessions
             WHERE json_extract(summary, '$.connected')
               OR json_extract(summary, '$.grant') IS NOT NULL
             ORDER BY session_id, faction`,
          )
          .map((row) => ({
            session_id: String(row["session_id"]),
            faction: String(row["faction"]),
            connected: Number(row["connected"]) === 1,
            mission_ended: Number(row["mission_ended"]) === 1,
            grant: Option.getOrNull(decodeGrant(row["ai_grant"])),
          })),
      ),
      remove: (sessionId, faction) =>
        attempt("remove session", () =>
          sql.run(
            "DELETE FROM sessions WHERE session_id = ? AND faction = ? RETURNING session_id",
            sessionId,
            faction,
          ),
        ).pipe(Effect.map((rows) => rows.length > 0)),
      prune: (deadBeforeMs, unusedBeforeMs) =>
        attempt("prune sessions", () =>
          sql.run(
            `DELETE FROM sessions WHERE updated_at_ms < ?
               AND (updated_at_ms < ? OR json_extract(summary, '$.last_tick_at_ms') IS NULL)`,
            unusedBeforeMs,
            deadBeforeMs,
          ),
        ).pipe(Effect.asVoid),
      list: (limit, liveSinceMs) =>
        attempt("list sessions", () => [
          ...sql.run(
            `SELECT summary, updated_at_ms FROM sessions WHERE ${LIVE}
             ORDER BY updated_at_ms DESC`,
            liveSinceMs,
          ),
          ...sql.run(
            `SELECT summary, updated_at_ms FROM sessions WHERE NOT (${LIVE})
             ORDER BY updated_at_ms DESC LIMIT ?`,
            liveSinceMs,
            limit,
          ),
        ]).pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) =>
              decodeSummary(String(row["summary"])).pipe(
                Effect.map((summary) => ({
                  summary,
                  updated_at_ms: Number(row["updated_at_ms"]),
                })),
                Effect.mapError(
                  (cause) => new StorageError({ operation: "decode session summary", cause }),
                ),
              ),
            ),
          ),
        ),
    };
  });

export const layerRegistryRepository = (sql: SqlExecutor) =>
  Layer.effect(RegistryRepository, makeRegistryRepository(sql));
