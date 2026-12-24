import { AiGrant, SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer, Option, Schema } from "effect";

import type { SqlExecutor } from "../storage/sql";
import { StorageError } from "./session-repository";

export interface RegistryEntry {
  readonly summary: SessionSummary;
  readonly updated_at_ms: number;
}

/** A session that has a row, and the grant the row shows. */
export interface KnownSession {
  readonly session_id: string;
  readonly faction: string;
  /** `null` when the row has none, or one this Commander cannot read. */
  readonly grant: AiGrant | null;
}

export interface RegistryRepositoryShape {
  readonly upsert: (summary: SessionSummary, atMs: number) => Effect.Effect<void, StorageError>;
  /**
   * Every live session, then every other one whose grant has not expired by
   * `now`, then at most `limit` of the rest; each kind most recently updated
   * first. Live: the summary says connected, and its last tick, or without one
   * its last update, is not before `liveSinceMs`.
   */
  readonly list: (
    limit: number,
    liveSinceMs: number,
    now: number,
  ) => Effect.Effect<ReadonlyArray<RegistryEntry>, StorageError>;
  /** Every row, without a limit; of a summary only the grant is read. */
  readonly known: Effect.Effect<ReadonlyArray<KnownSession>, StorageError>;
  /** Whether there was a row. */
  readonly remove: (sessionId: string, faction: string) => Effect.Effect<boolean, StorageError>;
  /**
   * Drops the rows last updated before `deadBeforeMs`, and those of sessions
   * that never sent a tick last updated before `unusedBeforeMs`. A row whose
   * grant has not expired by `now` stays: without it nobody would find the
   * grant to end it.
   */
  readonly prune: (
    deadBeforeMs: number,
    unusedBeforeMs: number,
    now: number,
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

/** Takes one binding, the time after which the grant of a row ends. */
const GRANTED = `COALESCE(json_extract(summary, '$.grant.expires_at_ms'), 0) > ?`;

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
      known: attempt("list every session", () =>
        sql
          .run(
            `SELECT session_id, faction, json_extract(summary, '$.grant') AS ai_grant
             FROM sessions ORDER BY session_id, faction`,
          )
          .map((row) => ({
            session_id: String(row["session_id"]),
            faction: String(row["faction"]),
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
      prune: (deadBeforeMs, unusedBeforeMs, now) =>
        attempt("prune sessions", () =>
          sql.run(
            `DELETE FROM sessions WHERE updated_at_ms < ?
               AND (updated_at_ms < ? OR json_extract(summary, '$.last_tick_at_ms') IS NULL)
               AND NOT (${GRANTED})`,
            unusedBeforeMs,
            deadBeforeMs,
            now,
          ),
        ).pipe(Effect.asVoid),
      list: (limit, liveSinceMs, now) =>
        attempt("list sessions", () => [
          ...sql.run(
            `SELECT summary, updated_at_ms FROM sessions WHERE ${LIVE}
             ORDER BY updated_at_ms DESC`,
            liveSinceMs,
          ),
          ...sql.run(
            `SELECT summary, updated_at_ms FROM sessions WHERE NOT (${LIVE}) AND ${GRANTED}
             ORDER BY updated_at_ms DESC`,
            liveSinceMs,
            now,
          ),
          ...sql.run(
            `SELECT summary, updated_at_ms FROM sessions WHERE NOT (${LIVE}) AND NOT (${GRANTED})
             ORDER BY updated_at_ms DESC LIMIT ?`,
            liveSinceMs,
            now,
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
