import { DatabaseSync } from "node:sqlite";

import type { SqlExecutor, SqlRow, SqlValue } from "../../src/storage/sql";

/** An in-memory SQLite database behind the same interface a Durable Object gives. */
export const memorySql = (): SqlExecutor => {
  const database = new DatabaseSync(":memory:");
  return {
    run: (statement: string, ...bindings: ReadonlyArray<SqlValue>) =>
      database.prepare(statement).all(...bindings) as unknown as ReadonlyArray<SqlRow>,
  };
};
