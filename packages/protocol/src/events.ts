import { Schema } from "effect";

import { NonNegativeFinite, Text, Vector3 } from "./primitives";

/**
 * `group_control_lost`: a player took the squad, or the group is gone or
 * changed faction. `group_control_returned`: the player let it go and it
 * takes orders again; sent only by an addon that was asked for `controllable`
 * (`config_updates.report_player_control`).
 */
export const EventType = Schema.Literals([
  "group_spawned",
  "group_despawned",
  "group_destroyed",
  "group_control_lost",
  "group_control_returned",
  "casualty",
  "enemy_detected",
]);
export type EventType = typeof EventType.Type;

export const EventSignificance = Schema.Literals(["notable", "urgent"]);
export type EventSignificance = typeof EventSignificance.Type;

/**
 * `StavkaGroups.Event`. `id` is `<session_id>:<mission_epoch>:<sequence>` and
 * `timestamp` is Unix seconds. Events are resent until the tick that carried
 * them is acknowledged, so consumers de-duplicate by `id`.
 */
export const GameEvent = Schema.Struct({
  id: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(160)),
  type: EventType,
  timestamp: NonNegativeFinite,
  significance: EventSignificance,
  group_id: Text,
  position: Vector3,
});
export type GameEvent = typeof GameEvent.Type;
