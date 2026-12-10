import type { Operation } from "@stavka/inference-api";
import { Context, Effect, Layer, Option } from "effect";

import { type RepositoryError, repositoryEffect, SqlClient } from "./sql";

export interface StoredResult {
  /** `requestHash` of the request that produced the result. */
  readonly request_hash: string;
  /** The result exactly as it was returned, still to be decoded. */
  readonly result: unknown;
}

export interface IdempotencyRepositoryShape {
  readonly find: (
    operation: Operation,
    requestId: string,
  ) => Effect.Effect<Option.Option<StoredResult>, RepositoryError>;
  /** Keeps the first result for a key; a second store for it is ignored. */
  readonly store: (entry: {
    readonly operation: Operation;
    readonly request_id: string;
    readonly request_hash: string;
    readonly result: unknown;
    readonly stored_at_ms: number;
  }) => Effect.Effect<void, RepositoryError>;
  readonly prune: (olderThanMs: number) => Effect.Effect<void, RepositoryError>;
}

export class IdempotencyRepository extends Context.Service<
  IdempotencyRepository,
  IdempotencyRepositoryShape
>()("stavka/inference/IdempotencyRepository") {}

interface ResultRow extends Record<string, string | number | null> {
  readonly request_hash: string;
  readonly result_json: string;
}

export const IdempotencyRepositoryLive = Layer.effect(
  IdempotencyRepository,
  Effect.gen(function* () {
    const sql = yield* SqlClient;

    yield* repositoryEffect("idempotency.initialize", () => {
      sql.exec(`CREATE TABLE IF NOT EXISTS idempotency (
        operation TEXT NOT NULL,
        request_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL,
        stored_at_ms INTEGER NOT NULL,
        PRIMARY KEY (operation, request_id)
      )`);
      sql.exec(
        `CREATE INDEX IF NOT EXISTS idempotency_stored_at ON idempotency (stored_at_ms)`,
      );
    });

    return {
      find: (operation, requestId) =>
        repositoryEffect("idempotency.find", (): Option.Option<StoredResult> => {
          const row = sql.exec<ResultRow>(
            `SELECT request_hash, result_json FROM idempotency
             WHERE operation = ? AND request_id = ?`,
            operation,
            requestId,
          )[0];
          return row === undefined
            ? Option.none()
            : Option.some({
                request_hash: row.request_hash,
                result: JSON.parse(row.result_json) as unknown,
              });
        }),
      store: (entry) =>
        repositoryEffect("idempotency.store", () => {
          sql.exec(
            `INSERT INTO idempotency
               (operation, request_id, request_hash, result_json, stored_at_ms)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(operation, request_id) DO NOTHING`,
            entry.operation,
            entry.request_id,
            entry.request_hash,
            JSON.stringify(entry.result),
            entry.stored_at_ms,
          );
        }),
      prune: (olderThanMs) =>
        repositoryEffect("idempotency.prune", () => {
          sql.exec(`DELETE FROM idempotency WHERE stored_at_ms < ?`, olderThanMs);
        }),
    };
  }),
);
