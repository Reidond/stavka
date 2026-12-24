import { Schema } from "effect";

import { Command, CommandReceipt } from "./commands";
import { GameEvent } from "./events";
import { MapBriefing } from "./map";
import {
  CommanderMode,
  Doctrine,
  Envelope,
  MAX_COMMANDS_PER_REPLY,
  MAX_EVENTS_PER_TICK,
  MAX_PLAYERS_DEBRIEF_LINES,
  MAX_RECEIPTS_PER_TICK,
  MAX_WAR_MATCHES,
  Natural,
  NonNegativeFinite,
  PositiveFinite,
  PositiveInteger,
  PROTOCOL_VERSION,
  PlayersLine,
  Text,
  uniqueBy,
} from "./primitives";
import { Changes, MissionOutcome, outcomeMatchesFaction, Snapshot } from "./state";

/** `StavkaConfig.ConnectJson`. */
export const ConnectRequest = Schema.Struct({
  ...Envelope,
  mission_id: Text,
  map_name: Text,
  doctrine: Doctrine,
  /**
   * The addon plays the faction's native commander seat (`hq` state,
   * `select_hq_task`) and runs no squads. Known before the first tick; an
   * older Commander refuses the key, so the addon never runs this mode against
   * one that does not know it.
   */
  hq_mode: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Only with `hq_mode`: the game's own AI squads carry out the native tasks
   * Stavka creates (`packages/protocol/README.md`, "Squads on the seat's
   * tasks"). Set by the epoch's first connect; a later one must match. An
   * older Commander refuses the key, so the addon never runs squads against
   * one that does not know it.
   */
  hq_squads: Schema.optionalKey(Schema.Literal(true)),
  /**
   * Only with `hq_mode` and `hq_squads`: the seat may also create the game's
   * own Establish tasks, which the addon's AI members build and supply with
   * the game's own resources (`packages/protocol/README.md`, "Establish and
   * logistics"). Set by the epoch's first connect; a later one must match.
   * An older Commander refuses the key.
   */
  hq_construction: Schema.optionalKey(Schema.Literal(true)),
}).check(
  Schema.makeFilter((body) =>
    body.hq_squads === true && body.hq_mode !== true
      ? "hq_squads is sent only together with hq_mode"
      : body.hq_construction === true && (body.hq_mode !== true || body.hq_squads !== true)
        ? "hq_construction is sent only together with hq_mode and hq_squads"
        : undefined,
  ),
);
export type ConnectRequest = typeof ConnectRequest.Type;

/**
 * `StavkaWire.DecodeConnect`. The addon treats `accepted: false` as a failed
 * request and retries with backoff; refuse a connect with a 4xx instead.
 */
export const ConnectResponse = Schema.Struct({
  protocol_version: Schema.Literal(PROTOCOL_VERSION),
  accepted: Schema.Literal(true),
  request_full_snapshot: Schema.Boolean,
  /** Milliseconds. The addon clamps the resulting interval to 0.1–60 seconds. */
  tick_rate_hint: PositiveFinite,
});
export type ConnectResponse = typeof ConnectResponse.Type;

/** `StavkaTerrain.Upload`. */
export const MapRequest = Schema.Struct({
  ...Envelope,
  mission_id: Text,
  briefing: MapBriefing,
});
export type MapRequest = typeof MapRequest.Type;

/**
 * `StavkaRuntime.Stop` sends `reason: "mission_ended"`, best effort. An addon
 * asked with `report_outcome` adds the game's own `outcome` to a
 * `mission_ended` disconnect when the engine gave end data.
 */
export const DisconnectRequest = Schema.Struct({
  ...Envelope,
  reason: Text,
  outcome: Schema.optionalKey(MissionOutcome),
}).check(
  Schema.makeFilter((body) =>
    body.outcome !== undefined && body.reason !== "mission_ended"
      ? "outcome is sent only with reason mission_ended"
      : outcomeMatchesFaction(body.faction, body.outcome),
  ),
);
export type DisconnectRequest = typeof DisconnectRequest.Type;

/**
 * Reply to `map` and `disconnect`. The addon reads only the HTTP status of
 * these two calls, so the body is for logs and tests.
 */
export const Acknowledgement = Schema.Struct({
  protocol_version: Schema.Literal(PROTOCOL_VERSION),
  accepted: Schema.Literal(true),
});
export type Acknowledgement = typeof Acknowledgement.Type;

const TickBase = {
  ...Envelope,
  tick_id: Natural,
  /** Unix seconds. */
  timestamp: NonNegativeFinite,
  full_snapshot_interval: PositiveInteger,
  /** Always `[]` from the shipped addon (PRODUCT.md section 8, gap 5). */
  sergeant_reports: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(0)),
  events: Schema.Array(GameEvent).check(
    Schema.isMaxLength(MAX_EVENTS_PER_TICK),
    uniqueBy<GameEvent>((event) => event.id, "events"),
  ),
  command_results: Schema.Array(CommandReceipt).check(
    Schema.isMaxLength(MAX_RECEIPTS_PER_TICK),
    uniqueBy<CommandReceipt>((receipt) => receipt.command_id, "command_results"),
  ),
};

export const FullTickRequest = Schema.Struct({
  ...TickBase,
  type: Schema.Literal("full"),
  snapshot: Snapshot,
}).check(
  Schema.makeFilter((tick) => outcomeMatchesFaction(tick.faction, tick.snapshot.mission.outcome)),
);
export type FullTickRequest = typeof FullTickRequest.Type;

export const DeltaTickRequest = Schema.Struct({
  ...TickBase,
  type: Schema.Literal("delta"),
  /** The last tick the addon saw acknowledged. */
  since_tick: Natural,
  changes: Changes,
}).check(
  Schema.makeFilter((tick) =>
    tick.since_tick < tick.tick_id ? undefined : "since_tick must precede tick_id",
  ),
  Schema.makeFilter((tick) => outcomeMatchesFaction(tick.faction, tick.changes.mission.outcome)),
);
export type DeltaTickRequest = typeof DeltaTickRequest.Type;

export const TickRequest = Schema.Union([FullTickRequest, DeltaTickRequest]);
export type TickRequest = typeof TickRequest.Type;

/** `StavkaWire.DecodeTick` rejects values outside these bounds; `StavkaRuntime` then clamps. */
export const ConfigUpdates = Schema.Struct({
  full_snapshot_interval: Schema.optionalKey(PositiveInteger),
  delta_movement_threshold_meters: Schema.optionalKey(NonNegativeFinite),
  contact_expiry_seconds: Schema.optionalKey(PositiveFinite),
  detection_range_meters: Schema.optionalKey(PositiveFinite),
  /**
   * `true` asks the addon to put `capturable` on its objectives from the next
   * tick, for the rest of the game process. Bodies are decoded with unknown
   * keys refused, so an addon sends that key only to a Commander that asked;
   * an addon that does not know this update ignores it.
   */
  report_capturable: Schema.optionalKey(Schema.Boolean),
  /**
   * `true` asks the addon to keep a squad a player has in the snapshot with
   * `controllable: false`, and to send `group_control_returned` when the
   * player lets it go, for the rest of the game process. An addon that was
   * not asked drops such a squad from the snapshot; one that does not know
   * this update ignores it.
   */
  report_player_control: Schema.optionalKey(Schema.Boolean),
  /**
   * `true` asks the addon to report how the game ended (`mission.outcome` on
   * every tick after the end, `outcome` on the `mission_ended` disconnect),
   * for the rest of the game process. An addon that does not know this
   * update ignores it and never sends the key.
   */
  report_outcome: Schema.optionalKey(Schema.Boolean),
  /**
   * `true` asks the addon to report how each native task ended
   * (`hq.ended_tasks`), for the rest of the game process. An addon that does
   * not know this update ignores it and never sends the key.
   */
  report_ended_tasks: Schema.optionalKey(Schema.Boolean),
});
export type ConfigUpdates = typeof ConfigUpdates.Type;

const WarMatches = Natural.check(Schema.isLessThanOrEqualTo(MAX_WAR_MATCHES));

/**
 * The war a native seat's side is in, before the match that runs, as `[won,
 * lost, to_win]`: the matches it won and lost, and how many win the war
 * (`packages/protocol/README.md`, "The war a match belongs to"). A list of
 * numbers and no object: the addon's reader takes a list of any other shape as
 * none, and cannot tell whether a value is an object before it enters it.
 */
export const WarScore = Schema.Tuple([
  WarMatches,
  WarMatches,
  WarMatches.check(Schema.isGreaterThanOrEqualTo(1)),
]);
export type WarScore = typeof WarScore.Type;

export const CommanderStatus = Schema.Struct({
  mode: CommanderMode,
  connected: Schema.Boolean,
  decision_pending: Schema.Boolean,
  active_groups: Natural,
  doctrine: Text,
  /**
   * What the model in the faction's native seat wants now, for the players of
   * that faction and nobody else (`packages/protocol/README.md`, "What the
   * seat wants"). Only in an `hq_mode` epoch, in mode `llm`, while the seat is
   * `vacant`. An addon that does not know the key ignores it.
   */
  intent: Schema.optionalKey(PlayersLine),
  /**
   * What the model in the faction's native seat wanted in the match that is
   * over, for the players of every side (`packages/protocol/README.md`, "What
   * the players read after the match"). Only in an `hq_mode` epoch, in the
   * answer to a tick that carries the game's own `mission.outcome`. An addon
   * that does not know the key ignores it.
   */
  players_debrief: Schema.optionalKey(
    Schema.Array(PlayersLine).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_PLAYERS_DEBRIEF_LINES),
    ),
  ),
  /**
   * The score of the seat's war before this match, for one line on the game's
   * end screen that the addon makes itself (`packages/protocol/README.md`, "The
   * war a match belongs to"). Only in an `hq_mode` epoch, from the first decision
   * of the model that was applied in it. An addon that does not know the key
   * ignores it.
   */
  war: Schema.optionalKey(WarScore),
});
export type CommanderStatus = typeof CommanderStatus.Type;

/**
 * `StavkaWire.DecodeTick`. Every key is required, `config_updates` included
 * (send `{}`). `tick_id` must echo the request or the addon discards the reply
 * and retries the same body.
 */
export const TickResponse = Schema.Struct({
  protocol_version: Schema.Literal(PROTOCOL_VERSION),
  tick_id: Natural,
  /** Milliseconds. */
  tick_rate_hint: PositiveFinite,
  request_full_snapshot: Schema.Boolean,
  config_updates: ConfigUpdates,
  commander_status: CommanderStatus,
  commands: Schema.Array(Command).check(
    Schema.isMaxLength(MAX_COMMANDS_PER_REPLY),
    uniqueBy<Command>((command) => command.command_id, "commands"),
  ),
});
export type TickResponse = typeof TickResponse.Type;

export const EMPTY_REQUEST_BODY = "EMPTY_REQUEST_BODY" as const;

/**
 * Error body for non-2xx replies. The addon reads only `error.code`, and only
 * to recognise `EMPTY_REQUEST_BODY` on a 400 in a body of at most 4096
 * characters, which it retries up to three times.
 */
export const ErrorEnvelope = Schema.Struct({
  error: Schema.Struct({ code: Text, message: Schema.String }),
});
export type ErrorEnvelope = typeof ErrorEnvelope.Type;
