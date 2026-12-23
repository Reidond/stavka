import { Match, SessionNote } from "@stavka/commander-api";
import type { Command, GameEvent, ReceiptStatus, TickResponse } from "@stavka/protocol";
import { Context, Data, Effect, Layer, Schema } from "effect";

import type { SqlExecutor, SqlRow, SqlValue } from "../storage/sql";
import {
  type CommandCount,
  type CommandRecord,
  type CommandStatus,
  DebriefDoc,
  type DecisionRecord,
  Forgotten,
  KeptMatch,
  Meta,
  StoredMap,
  Tactical,
  type UnmatchedReceiptRecord,
  World,
} from "./model";

export class StorageError extends Data.TaggedError("StorageError")<{
  readonly operation: string;
  readonly cause: unknown;
}> {}

export interface StoredTickReply {
  readonly body_hash: string;
  readonly reply: TickResponse;
}

export interface CommandPatch {
  readonly status: CommandStatus;
  /** `null` clears the stored one; `undefined` leaves it. */
  readonly reason?: string | null | undefined;
  readonly sent_tick_id?: number | null;
  readonly sent_at_ms?: number | null;
  readonly attempts?: number;
  readonly updated_at_ms: number;
}

type Read<A> = Effect.Effect<A, StorageError>;

export interface SessionRepositoryShape {
  /**
   * Forgets the documents held in memory, so that the next load reads storage:
   * after a transaction was rolled back they are not what is stored.
   */
  readonly reread: Effect.Effect<void>;
  /** Empties every table, then keeps `kept`: all that stays of the session. */
  readonly forget: (kept: Forgotten) => Read<void>;
  /** What the last forget kept; `null` for a session that never was forgotten. */
  readonly loadForgotten: Read<Forgotten | null>;
  readonly loadMeta: Read<Meta | null>;
  readonly saveMeta: (meta: Meta) => Read<void>;
  readonly loadWorld: Read<World | null>;
  readonly saveWorld: (world: World) => Read<void>;
  readonly loadTactical: Read<Tactical | null>;
  readonly saveTactical: (tactical: Tactical) => Read<void>;
  readonly loadMap: Read<StoredMap | null>;
  readonly saveMap: (map: StoredMap) => Read<void>;
  readonly clearMap: Read<void>;

  /** The debrief of one mission epoch. */
  readonly loadDebrief: (epoch: number) => Read<DebriefDoc | null>;
  /** The debrief of the last epoch that got one. */
  readonly loadLastDebrief: Read<DebriefDoc | null>;
  /** Those a model is writing, of whatever epoch. */
  readonly listWritingDebriefs: Read<ReadonlyArray<DebriefDoc>>;
  /** Stores it with its own epoch, whichever the session is in. */
  readonly saveDebrief: (debrief: DebriefDoc) => Read<void>;
  /** Keeps a match when the next one begins; `endedAtMs` is what `pruneLog` goes by. */
  readonly keepMatch: (match: KeptMatch, endedAtMs: number) => Read<void>;
  readonly findMatch: (epoch: number) => Read<KeptMatch | null>;
  /** Newest first. `before`: only epochs below that one. */
  readonly listMatches: (limit: number, before?: number) => Read<ReadonlyArray<Match>>;

  readonly findTickReply: (epoch: number, tickId: number) => Read<StoredTickReply | null>;
  readonly saveTickReply: (
    epoch: number,
    tickId: number,
    bodyHash: string,
    reply: TickResponse,
  ) => Read<void>;
  /** Drops replies of older epochs and of ticks before `keepFromTickId`. */
  readonly pruneTickReplies: (epoch: number, keepFromTickId: number) => Read<void>;

  readonly insertCommand: (record: CommandRecord) => Read<void>;
  readonly updateCommand: (commandId: string, patch: CommandPatch) => Read<void>;
  readonly findCommand: (commandId: string) => Read<CommandRecord | null>;
  /** Commands of one epoch in the given statuses, oldest first. */
  readonly listCommands: (
    epoch: number,
    statuses: ReadonlyArray<CommandStatus>,
  ) => Read<ReadonlyArray<CommandRecord>>;
  /**
   * The commands that were queued and not dropped, the last changed first, over
   * every epoch. `before` leaves out that one and every one listed ahead of it.
   */
  readonly listRecentCommands: (
    limit: number,
    before?: Pick<CommandRecord, "updated_at_ms" | "seq">,
  ) => Read<ReadonlyArray<CommandRecord>>;
  readonly listCommandsOfDecisions: (
    decisionIds: ReadonlyArray<string>,
  ) => Read<ReadonlyArray<CommandRecord>>;
  /**
   * What became of the epoch's commands that none of these decisions gave,
   * counted: a long mission has more of them than an object can hold in memory.
   * Only `reasons` are told apart, any other reads `null`: many name a task.
   * `named` are those of `commandIds`.
   */
  readonly countOtherCommands: (
    epoch: number,
    decisionIds: ReadonlyArray<string>,
    apart: {
      readonly reasons: ReadonlyArray<string>;
      readonly commandIds: ReadonlyArray<string>;
    },
  ) => Read<ReadonlyArray<CommandCount & { readonly named: boolean }>>;

  readonly saveDecision: (record: DecisionRecord) => Read<void>;
  readonly findDecision: (id: string) => Read<DecisionRecord | null>;
  /** Newest first. `actor` narrows to one decider, `before` to those with a lower `seq`. */
  readonly listDecisions: (
    limit: number,
    actor?: DecisionRecord["actor"],
    before?: number,
  ) => Read<ReadonlyArray<DecisionRecord>>;

  /** Stores an event once; false when its id was already seen. */
  readonly recordEvent: (epoch: number, event: GameEvent, atMs: number) => Read<boolean>;
  readonly listRecentEvents: (limit: number) => Read<ReadonlyArray<GameEvent>>;

  /**
   * Drops the commands, decisions and events from before `beforeMs` and the
   * matches that were over by then, and all but the `keepMatches` last matches.
   */
  readonly pruneLog: (beforeMs: number, keepMatches: number) => Read<void>;

  /**
   * Keeps receipts that name no command of this session, in the order given,
   * then drops all but the `keep` newest. A receipt already kept for the same
   * epoch, command id and status is not stored again: the addon repeats a
   * receipt until its tick is acknowledged.
   */
  readonly recordUnmatchedReceipts: (
    receipts: ReadonlyArray<UnmatchedReceiptRecord>,
    keep: number,
  ) => Read<void>;
  /** Newest first. */
  readonly listUnmatchedReceipts: (limit: number) => Read<ReadonlyArray<UnmatchedReceiptRecord>>;
}

/** The only module that knows a session's SQL schema. */
export class SessionRepository extends Context.Service<SessionRepository, SessionRepositoryShape>()(
  "@stavka/commander/SessionRepository",
) {}

/** After every time and every `seq`: a list with no `before` starts here. */
const NEVER = Number.MAX_SAFE_INTEGER;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS documents (
    name TEXT PRIMARY KEY,
    body TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS tick_replies (
    mission_epoch INTEGER NOT NULL,
    tick_id INTEGER NOT NULL,
    body_hash TEXT NOT NULL,
    reply TEXT NOT NULL,
    PRIMARY KEY (mission_epoch, tick_id)
  )`,
  `CREATE TABLE IF NOT EXISTS commands (
    command_id TEXT PRIMARY KEY,
    mission_epoch INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    command TEXT NOT NULL,
    group_id TEXT,
    objective_id TEXT,
    intent TEXT NOT NULL,
    decision_id TEXT,
    status TEXT NOT NULL,
    reason TEXT,
    sent_tick_id INTEGER,
    sent_at_ms INTEGER,
    attempts INTEGER NOT NULL,
    created_at_ms INTEGER NOT NULL,
    updated_at_ms INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS commands_by_status ON commands (mission_epoch, status, seq)`,
  `CREATE INDEX IF NOT EXISTS commands_by_decision ON commands (decision_id)`,
  `CREATE INDEX IF NOT EXISTS commands_by_update ON commands (updated_at_ms, seq)`,
  `CREATE TABLE IF NOT EXISTS decisions (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    actor TEXT NOT NULL,
    record TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS decisions_by_seq ON decisions (seq)`,
  `CREATE INDEX IF NOT EXISTS decisions_by_actor ON decisions (actor, seq)`,
  `CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    mission_epoch INTEGER NOT NULL,
    received_at_ms INTEGER NOT NULL,
    event TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS events_by_time ON events (received_at_ms)`,
  // One row for each match before the running one, and for that one, too, once
  // it has a debrief: then `record` and `ended_at_ms` are still empty.
  `CREATE TABLE IF NOT EXISTS matches (
    mission_epoch INTEGER PRIMARY KEY,
    ended_at_ms INTEGER,
    record TEXT,
    debrief TEXT,
    writing INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS matches_writing ON matches (mission_epoch) WHERE writing = 1`,
  // `seq` is the rowid: SQLite gives each new row one above the largest in the
  // table, and pruning removes only the smallest, so a larger `seq` is newer.
  `CREATE TABLE IF NOT EXISTS unmatched_receipts (
    seq INTEGER PRIMARY KEY,
    mission_epoch INTEGER NOT NULL,
    command_id TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    tick_id INTEGER NOT NULL,
    received_at_ms INTEGER NOT NULL,
    UNIQUE (mission_epoch, command_id, status)
  )`,
] as const;

const text = (row: SqlRow, key: string): string => String(row[key]);
const numberOrNull = (row: SqlRow, key: string): number | null =>
  row[key] === null || row[key] === undefined ? null : Number(row[key]);
const textOrNull = (row: SqlRow, key: string): string | null =>
  row[key] === null || row[key] === undefined ? null : String(row[key]);

const toCommand = (row: SqlRow): CommandRecord => ({
  command_id: text(row, "command_id"),
  mission_epoch: Number(row["mission_epoch"]),
  seq: Number(row["seq"]),
  command: JSON.parse(text(row, "command")) as Command,
  group_id: textOrNull(row, "group_id"),
  objective_id: textOrNull(row, "objective_id"),
  intent: text(row, "intent"),
  decision_id: textOrNull(row, "decision_id"),
  status: text(row, "status") as CommandStatus,
  reason: textOrNull(row, "reason"),
  sent_tick_id: numberOrNull(row, "sent_tick_id"),
  sent_at_ms: numberOrNull(row, "sent_at_ms"),
  attempts: Number(row["attempts"]),
  created_at_ms: Number(row["created_at_ms"]),
  updated_at_ms: Number(row["updated_at_ms"]),
});

const marks = (count: number): string => Array.from({ length: count }, () => "?").join(", ");

/**
 * Durable Object SQLite accepts at most 100 bound parameters in one statement.
 * A list of ids longer than this is read in several statements.
 */
const MAX_BINDINGS = 90;

const slices = <A>(items: ReadonlyArray<A>, size: number): ReadonlyArray<ReadonlyArray<A>> => {
  const parts: Array<ReadonlyArray<A>> = [];
  for (let index = 0; index < items.length; index += size) {
    parts.push(items.slice(index, index + size));
  }
  return parts;
};

/**
 * What a session kept of its last matches before the `matches` table existed:
 * one document, newest first, as were the notes of each. Another document held
 * the last debrief, whichever match that was of.
 */
const OldMatches = Schema.Array(
  Schema.Struct({ ...Match.fields, notes: Schema.Array(SessionNote) }),
);

/**
 * Builds the repository over one SQLite database. Documents are decoded with
 * their schema once and then served from memory: a Durable Object is the only
 * writer of its own storage.
 */
export const makeSessionRepository = (
  sql: SqlExecutor,
): Effect.Effect<SessionRepositoryShape, StorageError> =>
  Effect.gen(function* () {
    const attempt = <A>(operation: string, body: () => A): Read<A> =>
      Effect.try({ try: body, catch: (cause) => new StorageError({ operation, cause }) });
    const run = (operation: string, statement: string, ...bindings: ReadonlyArray<SqlValue>) =>
      attempt(operation, () => sql.run(statement, ...bindings));

    for (const statement of SCHEMA) yield* run("initialize", statement);

    const decode = <S extends Schema.Top & { readonly DecodingServices: never }>(
      name: string,
      schema: S,
      json: string,
    ): Read<S["Type"]> =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(json).pipe(
        Effect.mapError((cause) => new StorageError({ operation: `decode ${name}`, cause })),
      );

    const cache = new Map<string, unknown>();
    const document = <S extends Schema.Top & { readonly DecodingServices: never }>(
      name: string,
      schema: S,
    ) => {
      const load: Read<S["Type"] | null> = Effect.gen(function* () {
        if (cache.has(name)) return cache.get(name) as S["Type"] | null;
        const rows = yield* run(`load ${name}`, "SELECT body FROM documents WHERE name = ?", name);
        const row = rows[0];
        if (row === undefined) {
          cache.set(name, null);
          return null;
        }
        const value = yield* decode(name, schema, text(row, "body"));
        cache.set(name, value);
        return value;
      });
      const save = (value: S["Type"]): Read<void> =>
        run(
          `save ${name}`,
          "INSERT INTO documents (name, body) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET body = excluded.body",
          name,
          JSON.stringify(value),
        ).pipe(
          Effect.map(() => {
            cache.set(name, value);
          }),
        );
      const clear: Read<void> = run(
        `clear ${name}`,
        "DELETE FROM documents WHERE name = ?",
        name,
      ).pipe(
        Effect.map(() => {
          cache.set(name, null);
        }),
      );
      return { load, save, clear };
    };

    const meta = document("meta", Meta);
    const world = document("world", World);
    const tactical = document("tactical", Tactical);
    const map = document("map", StoredMap);
    const forgotten = document("forgotten", Forgotten);

    const debriefsOf = (rows: ReadonlyArray<SqlRow>) =>
      Effect.forEach(rows, (row) => decode("debrief", DebriefDoc, text(row, "debrief")));
    const saveDebrief = (doc: DebriefDoc): Read<void> =>
      run(
        "save debrief",
        `INSERT INTO matches (mission_epoch, debrief, writing) VALUES (?, ?, ?)
         ON CONFLICT (mission_epoch) DO UPDATE SET
           debrief = excluded.debrief, writing = excluded.writing`,
        doc.mission_epoch,
        JSON.stringify(doc),
        doc.status === "writing" ? 1 : 0,
      ).pipe(Effect.asVoid);
    const keepMatch = (match: KeptMatch, endedAtMs: number): Read<void> =>
      run(
        "keep match",
        `INSERT INTO matches (mission_epoch, ended_at_ms, record) VALUES (?, ?, ?)
         ON CONFLICT (mission_epoch) DO UPDATE SET
           ended_at_ms = excluded.ended_at_ms, record = excluded.record`,
        match.mission_epoch,
        endedAtMs,
        JSON.stringify(match),
      ).pipe(Effect.asVoid);

    // A session from before the `matches` table moves what it kept into it, once.
    const oldDebrief = document("debrief", DebriefDoc);
    const oldMatches = document("earlier_matches", OldMatches);
    const debrief = yield* oldDebrief.load;
    const earlier = yield* oldMatches.load;
    if (debrief !== null) {
      const { mission_epoch, started_at_ms } = debrief;
      yield* saveDebrief(debrief);
      // Of a match the session went on from before it kept any, nothing else is left.
      if (mission_epoch < ((yield* meta.load)?.mission_epoch ?? 0)) {
        yield* keepMatch(
          { mission_epoch, map_name: null, last_tick_at_ms: null, notes: [] },
          started_at_ms,
        );
      }
      yield* oldDebrief.clear;
    }
    if (earlier !== null) {
      for (const match of earlier) {
        yield* keepMatch(
          { ...match, notes: [...match.notes].reverse() },
          match.last_tick_at_ms ?? match.outcome?.reported_at_ms ?? 0,
        );
      }
      yield* oldMatches.clear;
    }

    const decisionOf = (row: SqlRow): DecisionRecord =>
      JSON.parse(text(row, "record")) as DecisionRecord;

    return {
      reread: Effect.sync(() => {
        cache.clear();
      }),
      forget: (kept) =>
        Effect.gen(function* () {
          for (const statement of SCHEMA) {
            const table = /^CREATE TABLE IF NOT EXISTS (\w+)/.exec(statement)?.[1];
            if (table !== undefined) yield* run("forget", `DELETE FROM ${table}`);
          }
          cache.clear();
          yield* forgotten.save(kept);
        }),
      loadForgotten: forgotten.load,
      loadMeta: meta.load,
      saveMeta: meta.save,
      loadWorld: world.load,
      saveWorld: world.save,
      loadTactical: tactical.load,
      saveTactical: tactical.save,
      loadMap: map.load,
      saveMap: map.save,
      clearMap: map.clear,

      loadDebrief: (epoch) =>
        run(
          "load debrief",
          "SELECT debrief FROM matches WHERE mission_epoch = ? AND debrief IS NOT NULL",
          epoch,
        ).pipe(
          Effect.flatMap(debriefsOf),
          Effect.map((docs) => docs[0] ?? null),
        ),
      loadLastDebrief: run(
        "load last debrief",
        `SELECT debrief FROM matches WHERE debrief IS NOT NULL
         ORDER BY mission_epoch DESC LIMIT 1`,
      ).pipe(
        Effect.flatMap(debriefsOf),
        Effect.map((docs) => docs[0] ?? null),
      ),
      listWritingDebriefs: run(
        "list writing debriefs",
        "SELECT debrief FROM matches WHERE writing = 1 ORDER BY mission_epoch",
      ).pipe(Effect.flatMap(debriefsOf)),
      saveDebrief,
      keepMatch,
      findMatch: (epoch) =>
        run(
          "find match",
          "SELECT record FROM matches WHERE mission_epoch = ? AND record IS NOT NULL",
          epoch,
        ).pipe(
          Effect.flatMap(([row]) =>
            row === undefined
              ? Effect.succeed(null)
              : decode("match", KeptMatch, text(row, "record")),
          ),
        ),
      listMatches: (limit, before = NEVER) =>
        run(
          "list matches",
          `SELECT json_remove(record, '$.notes', '$.timeline', '$.source') AS entry FROM matches
           WHERE record IS NOT NULL AND mission_epoch < ?
           ORDER BY mission_epoch DESC LIMIT ?`,
          before,
          limit,
        ).pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) => decode("match", Match, text(row, "entry"))),
          ),
        ),

      findTickReply: (epoch, tickId) =>
        run(
          "find tick reply",
          "SELECT body_hash, reply FROM tick_replies WHERE mission_epoch = ? AND tick_id = ?",
          epoch,
          tickId,
        ).pipe(
          Effect.map((rows) => {
            const row = rows[0];
            return row === undefined
              ? null
              : {
                  body_hash: text(row, "body_hash"),
                  reply: JSON.parse(text(row, "reply")) as TickResponse,
                };
          }),
        ),
      saveTickReply: (epoch, tickId, bodyHash, reply) =>
        run(
          "save tick reply",
          "INSERT OR REPLACE INTO tick_replies (mission_epoch, tick_id, body_hash, reply) VALUES (?, ?, ?, ?)",
          epoch,
          tickId,
          bodyHash,
          JSON.stringify(reply),
        ).pipe(Effect.asVoid),
      pruneTickReplies: (epoch, keepFromTickId) =>
        run(
          "prune tick replies",
          "DELETE FROM tick_replies WHERE mission_epoch < ? OR (mission_epoch = ? AND tick_id < ?)",
          epoch,
          epoch,
          keepFromTickId,
        ).pipe(Effect.asVoid),

      insertCommand: (record) =>
        run(
          "insert command",
          `INSERT INTO commands (command_id, mission_epoch, seq, command, group_id, objective_id,
            intent, decision_id, status, reason, sent_tick_id, sent_at_ms, attempts,
            created_at_ms, updated_at_ms)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          record.command_id,
          record.mission_epoch,
          record.seq,
          JSON.stringify(record.command),
          record.group_id,
          record.objective_id,
          record.intent,
          record.decision_id,
          record.status,
          record.reason,
          record.sent_tick_id,
          record.sent_at_ms,
          record.attempts,
          record.created_at_ms,
          record.updated_at_ms,
        ).pipe(Effect.asVoid),
      updateCommand: (commandId, patch) =>
        run(
          "update command",
          `UPDATE commands SET status = ?, reason = CASE WHEN ? THEN ? ELSE reason END,
            sent_tick_id = COALESCE(?, sent_tick_id), sent_at_ms = COALESCE(?, sent_at_ms),
            attempts = COALESCE(?, attempts), updated_at_ms = ?
           WHERE command_id = ?`,
          patch.status,
          patch.reason === undefined ? 0 : 1,
          patch.reason ?? null,
          patch.sent_tick_id ?? null,
          patch.sent_at_ms ?? null,
          patch.attempts ?? null,
          patch.updated_at_ms,
          commandId,
        ).pipe(Effect.asVoid),
      findCommand: (commandId) =>
        run("find command", "SELECT * FROM commands WHERE command_id = ?", commandId).pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : toCommand(rows[0]))),
        ),
      listCommands: (epoch, statuses) =>
        statuses.length === 0
          ? Effect.succeed([])
          : run(
              "list commands",
              `SELECT * FROM commands WHERE mission_epoch = ? AND status IN (${marks(statuses.length)}) ORDER BY seq`,
              epoch,
              ...statuses,
            ).pipe(Effect.map((rows) => rows.map(toCommand))),
      listRecentCommands: (limit, before = { updated_at_ms: NEVER, seq: NEVER }) =>
        run(
          "list recent commands",
          `SELECT * FROM commands
           WHERE status != 'rejected' AND (updated_at_ms, seq) < (?, ?)
           ORDER BY updated_at_ms DESC, seq DESC LIMIT ?`,
          before.updated_at_ms,
          before.seq,
          limit,
        ).pipe(Effect.map((rows) => rows.map(toCommand))),
      listCommandsOfDecisions: (decisionIds) =>
        Effect.forEach(slices(decisionIds, MAX_BINDINGS), (ids) =>
          run(
            "list commands of decisions",
            `SELECT * FROM commands WHERE decision_id IN (${marks(ids.length)}) ORDER BY seq`,
            ...ids,
          ),
        ).pipe(
          Effect.map((parts) =>
            parts
              .flat()
              .map(toCommand)
              .sort(
                (left, right) => left.mission_epoch - right.mission_epoch || left.seq - right.seq,
              ),
          ),
        ),
      countOtherCommands: (epoch, decisionIds, { reasons, commandIds }) =>
        run(
          "count other commands",
          `SELECT status, told, named, COUNT(*) AS times FROM (
             SELECT seq, status,
               CASE WHEN reason IN (SELECT value FROM json_each(?)) THEN reason END AS told,
               command_id IN (SELECT value FROM json_each(?)) AS named
             FROM commands
             WHERE mission_epoch = ?
               AND (decision_id IS NULL OR decision_id NOT IN (SELECT value FROM json_each(?)))
           ) GROUP BY status, told, named ORDER BY MIN(seq)`,
          JSON.stringify(reasons),
          JSON.stringify(commandIds),
          epoch,
          JSON.stringify(decisionIds),
        ).pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              status: text(row, "status") as CommandStatus,
              reason: textOrNull(row, "told"),
              named: Number(row["named"]) === 1,
              times: Number(row["times"]),
            })),
          ),
        ),

      saveDecision: (record) =>
        run(
          "save decision",
          `INSERT INTO decisions (id, seq, actor, record) VALUES (?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET record = excluded.record`,
          record.id,
          record.seq,
          record.actor,
          JSON.stringify(record),
        ).pipe(Effect.asVoid),
      findDecision: (id) =>
        run("find decision", "SELECT record FROM decisions WHERE id = ?", id).pipe(
          Effect.map((rows) => (rows[0] === undefined ? null : decisionOf(rows[0]))),
        ),
      listDecisions: (limit, actor, before = NEVER) =>
        (actor === undefined
          ? run(
              "list decisions",
              "SELECT record FROM decisions WHERE seq < ? ORDER BY seq DESC LIMIT ?",
              before,
              limit,
            )
          : run(
              "list decisions",
              "SELECT record FROM decisions WHERE actor = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
              actor,
              before,
              limit,
            )
        ).pipe(Effect.map((rows) => rows.map(decisionOf))),

      recordEvent: (epoch, event, atMs) =>
        Effect.gen(function* () {
          const seen = yield* run("find event", "SELECT id FROM events WHERE id = ?", event.id);
          if (seen.length > 0) return false;
          yield* run(
            "insert event",
            "INSERT INTO events (id, mission_epoch, received_at_ms, event) VALUES (?, ?, ?, ?)",
            event.id,
            epoch,
            atMs,
            JSON.stringify(event),
          );
          return true;
        }),
      listRecentEvents: (limit) =>
        run(
          "list recent events",
          "SELECT event FROM events ORDER BY received_at_ms DESC, id DESC LIMIT ?",
          limit,
        ).pipe(
          Effect.map((rows) => rows.map((row) => JSON.parse(text(row, "event")) as GameEvent)),
        ),

      pruneLog: (beforeMs, keepMatches) =>
        Effect.gen(function* () {
          yield* run("prune events", "DELETE FROM events WHERE received_at_ms < ?", beforeMs);
          yield* run("prune commands", "DELETE FROM commands WHERE updated_at_ms < ?", beforeMs);
          yield* run(
            "prune matches",
            `DELETE FROM matches WHERE ended_at_ms < ? OR mission_epoch NOT IN
              (SELECT mission_epoch FROM matches ORDER BY mission_epoch DESC LIMIT ?)`,
            beforeMs,
            keepMatches,
          );
          // Decisions are numbered as they are made: the search reads the old
          // ones and stops at the first that stays.
          yield* run(
            "prune decisions",
            `DELETE FROM decisions WHERE seq < COALESCE(
              (SELECT seq FROM decisions
               WHERE json_extract(record, '$.started_at_ms') >= ? ORDER BY seq LIMIT 1),
              (SELECT MAX(seq) + 1 FROM decisions))`,
            beforeMs,
          );
        }),

      recordUnmatchedReceipts: (receipts, keep) =>
        Effect.gen(function* () {
          if (receipts.length === 0) return;
          for (const receipt of receipts) {
            yield* run(
              "insert unmatched receipt",
              `INSERT OR IGNORE INTO unmatched_receipts
                (mission_epoch, command_id, status, reason, tick_id, received_at_ms)
               VALUES (?, ?, ?, ?, ?, ?)`,
              receipt.mission_epoch,
              receipt.command_id,
              receipt.status,
              receipt.reason,
              receipt.tick_id,
              receipt.received_at_ms,
            );
          }
          yield* run(
            "prune unmatched receipts",
            `DELETE FROM unmatched_receipts WHERE seq NOT IN
              (SELECT seq FROM unmatched_receipts ORDER BY seq DESC LIMIT ?)`,
            Math.max(0, Math.trunc(keep)),
          );
        }),
      listUnmatchedReceipts: (limit) =>
        run(
          "list unmatched receipts",
          `SELECT mission_epoch, command_id, status, reason, tick_id, received_at_ms
           FROM unmatched_receipts ORDER BY seq DESC LIMIT ?`,
          limit,
        ).pipe(
          Effect.map((rows) =>
            rows.map((row): UnmatchedReceiptRecord => ({
              mission_epoch: Number(row["mission_epoch"]),
              command_id: text(row, "command_id"),
              status: text(row, "status") as ReceiptStatus,
              reason: textOrNull(row, "reason"),
              tick_id: Number(row["tick_id"]),
              received_at_ms: Number(row["received_at_ms"]),
            })),
          ),
        ),
    };
  });

export const layerSessionRepository = (sql: SqlExecutor) =>
  Layer.effect(SessionRepository, makeSessionRepository(sql));
