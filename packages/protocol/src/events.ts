import { Schema } from "effect";

import { NonNegativeFinite, Text, Vector3 } from "./primitives";

export const EventType = Schema.Literals([
  "group_spawned",
  "group_despawned",
  "group_destroyed",
  "group_control_lost",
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
