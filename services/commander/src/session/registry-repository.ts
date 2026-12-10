import { SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer, Schema } from "effect";

import type { SqlExecutor } from "../storage/sql";
import { StorageError } from "./session-repository";

export interface RegistryEntry {
  readonly summary: SessionSummary;
  readonly updated_at_ms: number;
}

export interface RegistryRepositoryShape {
  readonly upsert: (summary: SessionSummary, atMs: number) => Effect.Effect<void, StorageError>;
  /** Most recently updated first. */
  readonly list: (limit: number) => Effect.Effect<ReadonlyArray<RegistryEntry>, StorageError>;
}

/** The only module that knows the registry's SQL schema. */
export class RegistryRepository extends Context.Service<
  RegistryRepository,
  RegistryRepositoryShape
>()("@stavka/commander/RegistryRepository") {}

const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionSummary));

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
      list: (limit) =>
        attempt("list sessions", () =>
          sql.run(
            "SELECT summary, updated_at_ms FROM sessions ORDER BY updated_at_ms DESC LIMIT ?",
            limit,
          ),
        ).pipe(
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
