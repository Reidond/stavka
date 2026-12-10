import { DatabaseSync } from "node:sqlite";

import type { SqlExecutor, SqlRow, SqlValue } from "../../src/storage/sql";

/** What Durable Object SQLite allows in one statement; `node:sqlite` allows far more. */
export const MAX_BOUND_PARAMETERS = 100;

/**
 * An in-memory SQLite database behind the same interface a Durable Object
 * gives, with the same limit on bound parameters, so that a statement that
 * would fail in production fails here too.
 */
export const memorySql = (): SqlExecutor => {
  const database = new DatabaseSync(":memory:");
  return {
    run: (statement: string, ...bindings: ReadonlyArray<SqlValue>) => {
      if (bindings.length > MAX_BOUND_PARAMETERS) {
        throw new Error(
          `too many SQL variables: ${bindings.length} bound, at most ${MAX_BOUND_PARAMETERS} allowed`,
        );
      }
      return database.prepare(statement).all(...bindings) as unknown as ReadonlyArray<SqlRow>;
    },
  };
};
