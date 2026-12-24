import { Schema } from "effect";

/** Protocol v1 limits. `StavkaWire.c` and `StavkaSnapshot.c` enforce the same numbers. */
export const PROTOCOL_VERSION = 1 as const;
export const MAX_BODY_BYTES = 900_000;
export const MAX_COMMANDS_PER_REPLY = 64;
export const MAX_RECEIPTS_PER_TICK = 256;
export const MAX_EVENTS_PER_TICK = 256;
export const MAX_TEXT_LENGTH = 128;
export const MAX_COORDINATE = 1_000_000;
/** The longest line the addon shows to players (`PlayersLine`). */
export const MAX_PLAYERS_LINE_LENGTH = 160;
/** The most lines of `commander_status.players_debrief`. */
export const MAX_PLAYERS_DEBRIEF_LINES = 3;
/** The most matches `commander_status.war` counts on a side, and the most it takes to win one. */
export const MAX_WAR_MATCHES = 99;

/** A new session's `session_id` and `faction`: what a path of the operator API can name. */
export const MAX_ADDRESS_LENGTH = 100;
/** How far a `mission_epoch` may be ahead of the Commander's clock in seconds: a day. */
export const MAX_EPOCH_AHEAD_SECONDS = 86_400;

const hasNoControlCharacters = Schema.makeFilter<string>((value) => {
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) return "text must not contain control characters";
  }
  return undefined;
});

/**
 * No plain space at either end. The game's own `string.Trim` takes no other
 * space off, so a base's name may end in a no-break space, which JavaScript's
 * trim counts as one. Refusing that would stop the addon's bridge.
 */
export const isTrimmedByTheGame = Schema.makeFilter<string>((value) =>
  value.startsWith(" ") || value.endsWith(" ")
    ? "text must not start or end with a space"
    : undefined,
);

/** `StavkaWire.IsText`: 1–128 characters, trimmed, no control characters. */
export const Text = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(MAX_TEXT_LENGTH),
  isTrimmedByTheGame,
  hasNoControlCharacters,
);
export type Text = typeof Text.Type;

/**
 * One line for the players' screens, `StavkaWire.IsPlayersLine`: 1–160
 * characters out of ASCII letters, digits, spaces and `.,;:!?'"()/+-`. So it
 * holds nothing the game's text widgets read as markup (`<`, `>`), a format
 * parameter (`%`) or a string-table key (`#`).
 */
export const PlayersLine = Schema.String.check(
  Schema.isMaxLength(MAX_PLAYERS_LINE_LENGTH),
  Schema.isTrimmed(),
  Schema.isPattern(/^[A-Za-z0-9 .,;:!?'"()/+-]+$/),
);
export type PlayersLine = typeof PlayersLine.Type;

export const Finite = Schema.Number.check(Schema.isFinite());
export const NonNegativeFinite = Finite.check(Schema.isGreaterThanOrEqualTo(0));
export const PositiveFinite = Finite.check(Schema.isGreaterThan(0));
export const Natural = NonNegativeFinite.check(Schema.isInt());
export const PositiveInteger = PositiveFinite.check(Schema.isInt());

/** `StavkaWire.ReadPosition`: finite and within ±1,000,000. */
export const Coordinate = Finite.check(
  Schema.isBetween({ minimum: -MAX_COORDINATE, maximum: MAX_COORDINATE }),
);

/** World position `[x, y, z]`; `y` is height. */
export const Vector3 = Schema.Tuple([Coordinate, Coordinate, Coordinate]);
export type Vector3 = typeof Vector3.Type;

export const Faction = Text;
export const Doctrine = Schema.Literals(["balanced", "aggressive", "defensive"]);
export type Doctrine = typeof Doctrine.Type;

export const CommanderMode = Schema.Literals(["rule", "llm", "degraded"]);
export type CommanderMode = typeof CommanderMode.Type;

/** Every game body carries these four fields (`StavkaConfig.IdentityJson`). */
export const Envelope = {
  protocol_version: Schema.Literal(PROTOCOL_VERSION),
  session_id: Text,
  faction: Faction,
  mission_epoch: Natural,
};

export const uniqueBy = <A>(key: (item: A) => string, label: string) =>
  Schema.makeFilter<ReadonlyArray<A>>((items) => {
    const seen = new Set<string>();
    for (const item of items) {
      const id = key(item);
      if (seen.has(id)) return `${label} must be unique; duplicate "${id}"`;
      seen.add(id);
    }
    return undefined;
  });
