import { Schema } from "effect";

import { ObjectiveStatus } from "./commands";
import { Natural, NonNegativeFinite, Text, uniqueBy, Vector3 } from "./primitives";

const byId = (label: string) => uniqueBy<{ readonly id: string }>((item) => item.id, label);
const byValue = (label: string) => uniqueBy<string>((id) => id, label);

export const MAX_OUTCOME_WINNERS = 8;

/**
 * How the game itself ended the mission, from the engine's own end data
 * (`SCR_GameModeEndData` passed to `OnGameModeEnd`), never made up. Sent only
 * by an addon that was asked (`config_updates.report_outcome`), on every tick
 * after the end and on the `mission_ended` disconnect.
 *
 * - `winner_factions`: the winners as protocol faction names (the envelope's
 *   `faction` values), `[]` when the game named no winner.
 * - `end_reason`: the engine's `EGameOverTypes` name, verbatim.
 * - `own_result`: for the envelope's faction: `won` when it is a winner,
 *   `none` when there is none, `lost` otherwise (`outcomeMatchesFaction`).
 */
export const MissionOutcome = Schema.Struct({
  winner_factions: Schema.Array(Text).check(
    Schema.isMaxLength(MAX_OUTCOME_WINNERS),
    byValue("outcome.winner_factions"),
  ),
  end_reason: Text,
  own_result: Schema.Literals(["won", "lost", "none"]),
});
export type MissionOutcome = typeof MissionOutcome.Type;

/** Why an outcome does not fit the faction that sent it, or `undefined` when it does. */
export const outcomeMatchesFaction = (
  faction: string,
  outcome: MissionOutcome | undefined,
): string | undefined => {
  if (outcome === undefined) return undefined;
  const expected =
    outcome.winner_factions.length === 0
      ? "none"
      : outcome.winner_factions.includes(faction)
        ? "won"
        : "lost";
  return outcome.own_result === expected
    ? undefined
    : `outcome.own_result must be "${expected}" for faction ${faction}`;
};

export const MissionState = Schema.Struct({
  id: Text,
  epoch: Natural,
  name: Text,
  map: Text,
  time_elapsed_seconds: NonNegativeFinite,
  player_count: Schema.Struct({ friendly: Natural, enemy: Natural }),
  /** Only from an addon asked with `report_outcome`, and only once the game has ended. */
  outcome: Schema.optionalKey(MissionOutcome),
});
export type MissionState = typeof MissionState.Type;

/**
 * `status` `contested` is the engine's own enemy presence: an enemy of the
 * base's owner within the base's radius, which is wider than the 50 m area a
 * capture needs (the addon logs it per base). It is not a capture.
 *
 * `capture_progress` is the engine's capture timer: 0 while no capture runs,
 * above 0 and below 1 while one does, 1 on a base the faction holds. A capture
 * runs only while the attackers in the capture area outnumber its defenders
 * there; while they do not it is interrupted and reads 0, and the engine
 * credits the time already run when it resumes.
 *
 * `capturable` says whether the faction can take the base now. It is on a
 * campaign base the faction does not hold, and only from an addon that was
 * asked for it (`config_updates.report_capturable`): `true` when the engine
 * would run the faction's capture timer with its squads in the area, `false`
 * when it would not (a headquarters, or a base out of radio range of the
 * faction's network). It is absent on a base the faction holds, on a planning
 * objective and from an addon that does not know the key; absent means
 * unknown, never `false`.
 *
 * `control_point` and `radio_range_meters` are on a campaign base, and only
 * from an addon that was asked for them (`config_updates.report_hq_facts`).
 * `control_point`: the game's own flag for the bases that count towards the
 * win. `radio_range_meters`: how far the base's own radio passes its owner's
 * signal on, the game's number at that moment (1 on a base that relays none),
 * left out for a base the faction's map does not show. Absent means not said.
 */
export const ObjectiveState = Schema.Struct({
  id: Text,
  name: Text,
  position: Vector3,
  status: ObjectiveStatus,
  capture_progress: NonNegativeFinite.check(Schema.isLessThanOrEqualTo(1)),
  capturable: Schema.optionalKey(Schema.Boolean),
  control_point: Schema.optionalKey(Schema.Boolean),
  radio_range_meters: Schema.optionalKey(NonNegativeFinite),
});
export type ObjectiveState = typeof ObjectiveState.Type;

/**
 * Every status `StavkaGroups.c` assigns. A status names the group's standing
 * order, not what it is doing: `engaged` means an `attack_group` or
 * `sweep_group` order was accepted, with or without an enemy in sight.
 */
export const GroupStatus = Schema.Literals([
  "initializing",
  "idle",
  "moving",
  "engaged",
  "defending",
  "patrolling",
]);
export type GroupStatus = typeof GroupStatus.Type;

/**
 * `current` may be 0 with `max` 0 while a spawned group is `initializing`;
 * both then grow together as members appear (2, 4, 6 over three ticks in the
 * 1.9.0.47 captures).
 */
export const Strength = Schema.Struct({ current: Natural, max: Natural });

/**
 * `controllable` is `false` while a player has the squad: a player is in the
 * group or controls one of its characters (`StavkaGroups.PlayerHold`). The
 * squad then takes no orders (`failed`, `group_not_controllable`). The key is
 * absent otherwise, and from an addon that was not asked for it
 * (`config_updates.report_player_control`): for a Commander that did not ask,
 * such a squad leaves the snapshot instead.
 */
export const GroupState = Schema.Struct({
  id: Text,
  faction: Text,
  template: Text,
  position: Vector3,
  strength: Strength,
  behavior: Text,
  status: GroupStatus,
  controllable: Schema.optionalKey(Schema.Boolean),
});
export type GroupState = typeof GroupState.Type;

/**
 * A contact as one friendly group perceives it. The addon sends one contact
 * per enemy soldier or vehicle a commanded squad perceives, so
 * `estimated_count` is always 1 and a squad of the enemy is as many contacts
 * as members were seen; enemies nobody perceives are in no contact. `type` is
 * `infantry` or `vehicle` by the engine's class of the perceived target and
 * `unknown` for anything else. `confidence` is only `confirmed` or `stale`
 * (last seen more than 15 seconds ago).
 */
export const KnownEnemy = Schema.Struct({
  id: Text,
  reported_by: Text,
  type: Schema.Literals(["unknown", "infantry", "vehicle"]),
  estimated_count: Natural,
  last_known_position: Vector3,
  confidence: Schema.Literals(["confirmed", "stale"]),
  age_seconds: NonNegativeFinite,
});
export type KnownEnemy = typeof KnownEnemy.Type;

export const Resources = Schema.Struct({
  manpower: Natural,
  vehicle_pool: Natural,
  reinforcement_cooldown_seconds: NonNegativeFinite,
  max_active_units: Natural,
});
export type Resources = typeof Resources.Type;

/** A native HQ task the faction's commander seat may create now (`hq_mode`). */
/**
 * `seize`: take a campaign base. `establish`: build a new base at a site the
 * game lists, only in an epoch whose connect set `hq_construction`.
 */
export const HqTaskKind = Schema.Literals(["seize", "establish"]);
export type HqTaskKind = typeof HqTaskKind.Type;

export const MAX_HQ_OPTIONS = 32;

/**
 * One task the game itself says is legal for the faction now: `seize` on a
 * campaign base that passes the engine's own checks for an AI commander's
 * seize task and has no seize task yet. `option_id` is `seize:<callsign>`,
 * `target_id` the base's objective id when the base is one.
 */
/**
 * Whether the game's AI squads can take a task's base (`hq_squads` epochs
 * only): `cannot_capture` when the engine's own seizing rules need players
 * there. Absent: unknown.
 */
export const HqSquadReach = Schema.Literals(["can_capture", "cannot_capture"]);
export type HqSquadReach = typeof HqSquadReach.Type;

/**
 * What the addon is doing for one Stavka task now, as the game counts it:
 * `groups` the AI groups Stavka orders for it, `members_alive` their living
 * soldiers, `stage` the addon's own step (not a claim about the game:
 * `capturing` only while the engine's seizing timer runs for the faction with
 * a squad there, `holding` a squad in the area with no timer running,
 * `awaiting_supplies` a recruitment the game refused for supplies,
 * `awaiting_capacity` the game's active-AI budget is full), and on
 * an `establish` task the supplies the engineer truck at the site holds
 * against the composition's catalog cost, the vehicles on it and, once placed,
 * the build progress. Sent
 * complete on every tick; a key absent is not reported, never 0.
 */
export const HqTaskActivity = Schema.Struct({
  groups: Natural,
  members_alive: Natural,
  stage: Schema.optionalKey(
    Schema.Literals([
      "moving",
      "capturing",
      "holding",
      "building",
      "awaiting_supplies",
      "awaiting_capacity",
      "idle",
    ]),
  ),
  supplies: Schema.optionalKey(
    Schema.Struct({ delivered: Natural, required: Schema.optionalKey(Natural) }),
  ),
  vehicles: Schema.optionalKey(Natural),
  /**
   * An `establish` task's placed composition: the build value it has and the
   * value it needs (`SCR_CampaignBuildingLayoutComponent`); only once placed.
   */
  build: Schema.optionalKey(Schema.Struct({ value: Natural, required: Natural })),
});
export type HqTaskActivity = typeof HqTaskActivity.Type;

export const HqOption = Schema.Struct({
  option_id: Text,
  kind: HqTaskKind,
  target_id: Schema.optionalKey(Text),
  label: Text,
  /** The game's site of an `establish` option. */
  position: Schema.optionalKey(Vector3),
  /** Only in an epoch whose connect set `hq_squads`. */
  squads: Schema.optionalKey(HqSquadReach),
});
export type HqOption = typeof HqOption.Type;

/** A native task Stavka made or took over that is still live. */
export const HqTask = Schema.Struct({
  task_id: Text,
  kind: HqTaskKind,
  target_id: Schema.optionalKey(Text),
  state: Schema.Literals(["created", "assigned"]),
  /** Only in an epoch whose connect set `hq_squads`. */
  squads: Schema.optionalKey(HqSquadReach),
  /** What the addon is doing for this task now (`hq_squads` epochs); absent: not reported. */
  activity: Schema.optionalKey(HqTaskActivity),
});
export type HqTask = typeof HqTask.Type;

/**
 * A task of `tasks` that is over, as the game ended it. `outcome` is the
 * final state the game set (`SCR_ETaskState`), or `deleted` when the task is
 * gone and the game set none. `reason` is what the addon read from the game at
 * that moment, or that Stavka itself cancelled the task; absent when neither
 * says anything, never a guess.
 */
export const HqEndedTask = Schema.Struct({
  task_id: Text,
  kind: HqTaskKind,
  target_id: Schema.optionalKey(Text),
  outcome: Schema.Literals(["completed", "cancelled", "failed", "deleted"]),
  reason: Schema.optionalKey(Text),
});
export type HqEndedTask = typeof HqEndedTask.Type;

/**
 * What the faction's squads cost and what pays for them (`hq_squads` epochs,
 * from an addon asked with `report_hq_facts`). Squads are raised at the
 * faction's headquarters and at the bases it holds that have a barracks:
 * `available` is the supplies those bases hold now, `kept` what they hold back
 * of it (for the players who respawn and arm there, and at the headquarters
 * for the next build), `squad_price` the game's catalog price of one squad. A
 * base raises a squad only from what it has beyond what it keeps, and one base
 * pays a squad: with several bases the sums are an upper bound.
 */
export const HqSupplies = Schema.Struct({
  available: Natural,
  kept: Natural,
  squad_price: Natural,
});
export type HqSupplies = typeof HqSupplies.Type;

/**
 * The AI squads Stavka raised for the seat that are alive and still its own
 * (`hq_squads` epochs, from an addon asked with `report_hq_facts`): `total`,
 * and `free` those of them that wait for a task, which a new task gets before
 * any recruitment.
 */
export const HqSquads = Schema.Struct({ total: Natural, free: Natural });
export type HqSquads = typeof HqSquads.Type;

/**
 * The game's own win rule and where the faction stands in it (from an addon
 * asked with `report_hq_facts`): a faction wins by holding `needed` of the
 * `total` control points for `hold_seconds` without a break. `held` is the
 * game's count for the faction now: the control points it owns that its radio
 * reaches. `seconds_left` is on the wire only while the game's victory timer
 * runs for the faction: what is left of it, standing still while an enemy
 * capture of one of those control points pauses it.
 */
export const HqVictory = Schema.Struct({
  needed: Natural,
  total: Natural,
  hold_seconds: NonNegativeFinite,
  held: Natural,
  seconds_left: Schema.optionalKey(NonNegativeFinite),
});
export type HqVictory = typeof HqVictory.Type;

/**
 * Why the seat's list of options is empty while Stavka is in control of the
 * seat (from an addon asked with `report_no_option`): the one thing the game
 * waits for or lacks (`packages/protocol/README.md`, "Why there is no
 * option"). `count` and `seconds` come with the reasons that have them.
 */
export const HqNoOption = Schema.Struct({
  reason: Schema.Literals([
    "building",
    "cannot_build",
    "capture",
    "checking_sites",
    "held_back",
    "mined",
    "no_site",
    "no_squad",
    "no_supplies",
    "no_target",
    "no_truck",
    "truck_for_players",
  ]),
  count: Schema.optionalKey(Natural),
  seconds: Schema.optionalKey(NonNegativeFinite),
});
export type HqNoOption = typeof HqNoOption.Type;

/**
 * The faction commander seat as the game shows it, sent complete on every
 * tick of an epoch whose `connect` set `hq_mode` and on no other.
 * `seat` `player`: a human holds the faction's commander role; nothing is
 * selected for it. `revision` grows whenever the seat or the options change.
 */
export const HqState = Schema.Struct({
  revision: Natural,
  seat: Schema.Literals(["vacant", "player"]),
  options: Schema.Array(HqOption).check(
    Schema.isMaxLength(MAX_HQ_OPTIONS),
    uniqueBy<HqOption>((option) => option.option_id, "hq.options"),
  ),
  tasks: Schema.optionalKey(
    Schema.Array(HqTask).check(
      Schema.isMaxLength(MAX_HQ_OPTIONS),
      uniqueBy<HqTask>((task) => task.task_id, "hq.tasks"),
    ),
  ),
  /**
   * The tasks that ended since the last acknowledged tick, oldest first: only
   * from an addon asked with `report_ended_tasks`, and only when there are any.
   * Each is sent on every tick until one that carried it is acknowledged.
   */
  ended_tasks: Schema.optionalKey(
    Schema.Array(HqEndedTask).check(Schema.isMaxLength(MAX_HQ_OPTIONS)),
  ),
  /** Only from an addon asked with `report_hq_facts`; the first two only in an `hq_squads` epoch. */
  supplies: Schema.optionalKey(HqSupplies),
  squads: Schema.optionalKey(HqSquads),
  victory: Schema.optionalKey(HqVictory),
  /** Only from an addon asked with `report_no_option`, and only beside an empty `options`. */
  no_option: Schema.optionalKey(HqNoOption),
});
export type HqState = typeof HqState.Type;

export const Snapshot = Schema.Struct({
  mission: MissionState,
  objectives: Schema.Array(ObjectiveState).check(byId("objectives")),
  friendly_groups: Schema.Array(GroupState).check(byId("friendly_groups")),
  known_enemies: Schema.Array(KnownEnemy).check(byId("known_enemies")),
  resources: Resources,
  /** Only in an `hq_mode` epoch, and always there. */
  hq: Schema.optionalKey(HqState),
});
export type Snapshot = typeof Snapshot.Type;

export const GroupMovement = Schema.Struct({ id: Text, position: Vector3 });

/**
 * `StavkaSnapshot.Build` delta. All nine keys are always present. Note that
 * `objectives_upserted` and `known_enemies_upserted` carry every current
 * objective and contact on every delta, not only the changed ones; only groups
 * are filtered against the acknowledged baseline.
 */
export const Changes = Schema.Struct({
  mission: MissionState,
  groups_upserted: Schema.Array(GroupState).check(byId("groups_upserted")),
  groups_moved: Schema.Array(GroupMovement).check(byId("groups_moved")),
  groups_destroyed: Schema.Array(Text).check(byValue("groups_destroyed")),
  objectives_upserted: Schema.Array(ObjectiveState).check(byId("objectives_upserted")),
  objectives_removed: Schema.Array(Text).check(byValue("objectives_removed")),
  known_enemies_upserted: Schema.Array(KnownEnemy).check(byId("known_enemies_upserted")),
  known_enemies_expired: Schema.Array(Text).check(byValue("known_enemies_expired")),
  resources: Resources,
  /** Only in an `hq_mode` epoch, and always there: complete, never a diff. */
  hq: Schema.optionalKey(HqState),
});
export type Changes = typeof Changes.Type;
