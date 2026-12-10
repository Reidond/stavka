/** A value SQLite stores for this service. */
export type SqlValue = string | number | null;

export type SqlRow = Record<string, SqlValue>;

/**
 * The one capability a repository needs from its host: run one statement with
 * positional bindings and get the rows back. A Durable Object provides it from
 * `ctx.storage.sql`; tests provide it from an in-memory SQLite database.
 */
export interface SqlExecutor {
  readonly run: (statement: string, ...bindings: ReadonlyArray<SqlValue>) => ReadonlyArray<SqlRow>;
}
