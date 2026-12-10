import { Context, Data, Effect } from "effect";

export type SqlValue = string | number | null;
export type SqlRow = Record<string, SqlValue>;

/**
 * The synchronous SQL surface the repositories need. In the Worker it is the
 * Durable Object's SQLite storage; tests back it with `node:sqlite`.
 */
export interface SqlClientShape {
  readonly exec: <Row extends SqlRow = SqlRow>(
    query: string,
    ...bindings: ReadonlyArray<SqlValue>
  ) => ReadonlyArray<Row>;
}

export class SqlClient extends Context.Service<SqlClient, SqlClientShape>()(
  "stavka/inference/SqlClient",
) {}

/** A storage defect. It becomes HTTP 500, never a model status. */
export class RepositoryError extends Data.TaggedError("RepositoryError")<{
  readonly operation: string;
  readonly message: string;
}> {}

export const repositoryEffect = <A>(
  operation: string,
  evaluate: () => A,
): Effect.Effect<A, RepositoryError> =>
  Effect.try({
    try: evaluate,
    catch: (cause) =>
      new RepositoryError({
        operation,
        message: cause instanceof Error ? cause.message : "repository operation failed",
      }),
  });
