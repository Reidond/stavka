import { DatabaseSync } from "node:sqlite";

import { Layer } from "effect";

import { SqlClient, type SqlRow, type SqlValue } from "./sql";

/**
 * In-memory SQLite for tests and replay evaluation under Node. It runs the
 * same statements the Durable Object's storage runs in the Worker.
 */
export const memorySqlLayer = (): Layer.Layer<SqlClient> =>
  Layer.sync(SqlClient, () => {
    const database = new DatabaseSync(":memory:");
    return {
      exec: <Row extends SqlRow>(query: string, ...bindings: ReadonlyArray<SqlValue>) =>
        database.prepare(query).all(...bindings) as unknown as Array<Row>,
    };
  });
