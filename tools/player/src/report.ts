import { closeSync, fstatSync, openSync, readFileSync, readSync } from "node:fs";

import { Clock, Effect, Schema } from "effect";

import { NotReady } from "./failure";

/**
 * What the test server says about the player: the lines of
 * `$profile:stavka-report.jsonl`, written by `StavkaReporter.c` of
 * `mods/StavkaTools`. It is read to check and to steer, never to act.
 */
const Place = Schema.Tuple([Schema.Number, Schema.Number, Schema.Number]);
export type Place = typeof Place.Type;

export const Player = Schema.Struct({
  kind: Schema.Literal("player"),
  t: Schema.Number,
  utc: Schema.Number,
  id: Schema.Number,
  faction: Schema.String,
  group: Schema.NullOr(
    Schema.Struct({ id: Schema.Number, leader: Schema.Boolean, recruits: Schema.Number }),
  ),
  deployed: Schema.Boolean,
  alive: Schema.Boolean,
  at: Schema.optional(Place),
  looks: Schema.optional(Schema.Number),
  up: Schema.optional(Schema.Number),
  vehicle: Schema.optional(
    Schema.NullOr(
      Schema.Struct({ name: Schema.String, heading: Schema.Number, speed: Schema.Number }),
    ),
  ),
});
export type Player = typeof Player.Type;

const Near = Schema.Struct({
  what: Schema.Literals(["soldier", "vehicle", "sign"]),
  at: Place,
  name: Schema.optional(Schema.String),
  heading: Schema.optional(Schema.Number),
  faction: Schema.optional(Schema.String),
  player: Schema.optional(Schema.Number),
  squad: Schema.optional(Schema.String),
  recruited: Schema.optional(Schema.Boolean),
  riding: Schema.optional(Schema.Boolean),
});
export type Near = typeof Near.Type;

export const World = Schema.Struct({
  kind: Schema.Literal("world"),
  t: Schema.Number,
  utc: Schema.Number,
  commander: Schema.Record(Schema.String, Schema.NullOr(Schema.Number)),
  /** Every base a side holds. */
  bases: Schema.Array(Schema.Struct({ name: Schema.String, faction: Schema.String, at: Place })),
  tasks: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      faction: Schema.String,
      title: Schema.String,
      state: Schema.String,
      assignees: Schema.Number,
      at: Place,
    }),
  ),
  squads: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      faction: Schema.String,
      phase: Schema.String,
      task: Schema.String,
      alive: Schema.Number,
      at: Schema.NullOr(Place),
    }),
  ),
  near: Schema.Array(Near),
});
export type World = typeof World.Type;

/** The end of the file; a world line is a few KB and one is written every second. */
const TAIL_BYTES = 128 * 1024;

const tail = (path: string) =>
  Effect.try({
    try: () => {
      const file = openSync(path, "r");
      try {
        const size = fstatSync(file).size;
        const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
        readSync(file, buffer, 0, buffer.length, size - buffer.length);
        return buffer.toString("utf8");
      } finally {
        closeSync(file);
      }
    },
    catch: () => new NotReady({ message: `the test server has written no report (${path})` }),
  });

const latest = <S extends Schema.Decoder<unknown>>(path: string, kind: string, schema: S) =>
  Effect.gen(function* () {
    const text = yield* tail(path);
    // The last line may still be being written: only lines that have ended count.
    const lines = text.slice(0, text.lastIndexOf("\n") + 1).split("\n");
    const found = lines.findLast((line) => line.startsWith(`{"kind":"${kind}"`));
    if (found === undefined) {
      return yield* new NotReady({
        message:
          kind === "player" ? "no player is on the test server" : "the test server has not started",
      });
    }
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(found).pipe(
      Effect.mapError((error) => new NotReady({ message: `a report line: ${error.message}` })),
    );
  });

/** Older than this and the game or the connection has stopped. */
const STALE_SECONDS = 5;

/** The player as the server saw them within the last tenth of a second. */
export const readPlayer = (path: string) =>
  Effect.gen(function* () {
    const player = yield* latest(path, "player", Player);
    const age = (yield* Clock.currentTimeMillis) / 1000 - player.utc;
    if (age > STALE_SECONDS) {
      return yield* new NotReady({
        message: `the player left the test server ${Math.round(age)} s ago, or the server stopped`,
      });
    }
    return player;
  });

export const readWorld = (path: string) => latest(path, "world", World);

/** Where a squad has been, a point every few metres, from the whole report. */
export const readTrack = (path: string, squad: string) =>
  Effect.try({
    try: () => {
      const track: Array<Place> = [];
      for (const line of readFileSync(path, "utf8").split("\n").slice(0, -1)) {
        if (!line.startsWith('{"kind":"world"')) continue;
        const { squads } = Schema.decodeUnknownSync(Schema.fromJsonString(World))(line);
        const at = squads.find(({ id }) => id === squad)?.at;
        const last = track.at(-1);
        if (at && (last === undefined || distance(last, at) > 4)) track.push(at);
      }
      return track;
    },
    catch: (error) => new NotReady({ message: `${path}: ${String(error)}` }),
  });

// --- geometry ----------------------------------------------------------------

/** Metres over the ground. */
export const distance = (from: Place, to: Place) => Math.hypot(to[0] - from[0], to[2] - from[2]);

/** The compass bearing from one place to another: 0 north, 90 east. */
export const bearing = (from: Place, to: Place) =>
  ((Math.atan2(to[0] - from[0], to[2] - from[2]) * 180) / Math.PI + 360) % 360;

/** The shorter way round from one bearing to another: right is positive. */
export const turnTo = (from: number, to: number) => ((((to - from) % 360) + 540) % 360) - 180;
