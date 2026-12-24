import { Schema } from "effect";

import { Natural, PositiveFinite, Text, Vector3 } from "./primitives";

/**
 * The addon reads any text as `behavior` but executes only these two; anything
 * else is answered with a `failed` receipt, reason `unsupported_behavior`.
 */
export const GroupBehavior = Schema.Literals(["native", "defend"]);
export type GroupBehavior = typeof GroupBehavior.Type;

export const ObjectiveStatus = Schema.Literals(["friendly", "enemy", "neutral", "contested"]);
export type ObjectiveStatus = typeof ObjectiveStatus.Type;

/** `StavkaCommand.ReadParams`: finite, above 0 and at most 2000 metres. */
export const Radius = PositiveFinite.check(Schema.isLessThanOrEqualTo(2000));
export const DEFAULT_DEFEND_RADIUS_METERS = 30;

const command = <const Type extends string, Params extends Schema.Top>(
  type: Type,
  params: Params,
) => Schema.Struct({ command_id: Text, type: Schema.Literal(type), params });

const destination = Schema.Struct({
  group_id: Text,
  destination: Vector3,
  behavior: Schema.optionalKey(GroupBehavior),
});

export const SpawnGroupCommand = command(
  "spawn_group",
  Schema.Struct({
    template: Text,
    position: Vector3,
    faction: Schema.optionalKey(Text),
    behavior: Schema.optionalKey(GroupBehavior),
    target_objective: Schema.optionalKey(Text),
  }),
);
export const DespawnGroupCommand = command("despawn_group", Schema.Struct({ group_id: Text }));
export const MoveGroupCommand = command("move_group", destination);
export const AttackGroupCommand = command("attack_group", destination);
export const SweepGroupCommand = command("sweep_group", destination);
export const DefendGroupCommand = command(
  "defend_group",
  Schema.Struct({ group_id: Text, position: Vector3, radius: Schema.optionalKey(Radius) }),
);
export const PatrolGroupCommand = command(
  "patrol_group",
  Schema.Struct({ group_id: Text, position: Vector3, radius: Radius }),
);

export const SetObjectiveParams = Schema.Union([
  Schema.Struct({
    objective_id: Text,
    action: Schema.Literal("create"),
    position: Vector3,
    status: Schema.optionalKey(ObjectiveStatus),
  }),
  Schema.Struct({
    objective_id: Text,
    action: Schema.Literal("update"),
    position: Schema.optionalKey(Vector3),
    status: Schema.optionalKey(ObjectiveStatus),
  }).check(
    Schema.makeFilter((params) =>
      params.position !== undefined || params.status !== undefined
        ? undefined
        : "objective update requires position or status",
    ),
  ),
  Schema.Struct({ objective_id: Text, action: Schema.Literal("remove") }),
  Schema.Struct({
    objective_id: Text,
    action: Schema.Literal("assign"),
    assignee_group_id: Text,
  }),
]);
export const SetObjectiveCommand = command("set_objective", SetObjectiveParams);

/**
 * The only command of an `hq_mode` epoch: create the native task the addon
 * listed as `option_id` in `hq.options` at `revision`. The addon checks the
 * game's eligibility again and fails closed.
 */
export const SelectHqTaskCommand = command(
  "select_hq_task",
  Schema.Struct({ option_id: Text, revision: Natural }),
);

/** The commands the addon executes; `select_hq_task` only in an `hq_mode` epoch. */
export const Command = Schema.Union([
  SpawnGroupCommand,
  DespawnGroupCommand,
  MoveGroupCommand,
  AttackGroupCommand,
  SweepGroupCommand,
  DefendGroupCommand,
  PatrolGroupCommand,
  SetObjectiveCommand,
  SelectHqTaskCommand,
]);
export type Command = typeof Command.Type;
export type CommandType = Command["type"];

export const ReceiptStatus = Schema.Literals(["accepted", "completed", "failed"]);
export type ReceiptStatus = typeof ReceiptStatus.Type;

/**
 * `StavkaCommandReceipt.ToJson`. `reason` is omitted when empty. It is not only
 * a failure reason: a `spawn_group` receipt carries the new group id in
 * `reason` on both `accepted` and `completed`.
 */
export const CommandReceipt = Schema.Struct({
  command_id: Text,
  status: ReceiptStatus,
  reason: Schema.optionalKey(Text),
});
export type CommandReceipt = typeof CommandReceipt.Type;

/**
 * Every `reason` the addon emits on a `failed` receipt (`StavkaGroups.c`).
 * `destination_not_reached`: the engine gave up a move, attack, sweep or
 * defend while the squad was still far from where it was sent (a defend only
 * before the squad reached its post), and the addon's one repeat of the order
 * ended the same way. The squad could not walk there.
 * `ai_limit`: the engine's limit of active AI has no room for another squad, or
 * on a despawn would have none in the place of the one to remove, which stays;
 * `max_active_units` then says how many squads there can be.
 * `cannot_despawn_now`: a living player is near the squad to remove, and it can
 * join no other squad.
 * `script_error`: an error in the addon's own script ended a squad command.
 * `order_too_old`: the reply came more than 40 s after its tick was first
 * sent, so the order answers a snapshot that is gone.
 * `spawn_not_at_held_objective`: the base the squad was to appear at is not
 * the faction's any more.
 *
 * `hq_*` reasons answer commands of an `hq_mode` epoch: the selection named
 * an older `revision` or came too late as above, its option is no longer legal
 * in the game, a human holds the commander seat, or the game's own task
 * creation refused it; `hq_mode_legacy_disabled` answers any squad command
 * there.
 */
export const KNOWN_FAILURE_REASONS = [
  "invalid_or_unsupported_command",
  "unsupported_behavior",
  "unsupported_command",
  "group_not_controllable",
  "group_initializing",
  "mission_group_cannot_be_deleted",
  "cannot_despawn_now",
  "template_or_faction_not_allowed",
  "unknown_target_objective",
  "spawn_not_at_held_objective",
  "reinforcement_limit",
  "ai_limit",
  "receipt_limit",
  "invalid_position",
  "prefab_unavailable",
  "spawn_failed",
  "spawn_timeout",
  "waypoint_unavailable",
  "waypoint_spawn_failed",
  "native_capture_is_engine_owned",
  "objective_exists_or_limit",
  "unknown_objective",
  "despawned",
  "superseded",
  "control_lost",
  "group_destroyed",
  "order_timeout",
  "destination_not_reached",
  "script_error",
  "order_too_old",
  "hq_revision_stale",
  "hq_option_unavailable",
  "hq_seat_held_by_player",
  "hq_native_refused",
  "hq_mode_legacy_disabled",
  "hq_construction_disabled",
] as const;
