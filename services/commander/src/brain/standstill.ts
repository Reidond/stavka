import type { GroupState } from "@stavka/protocol";

import type { GroupMemory, World } from "../session/model";
import { distance } from "../session/world";
import {
  CAPTURE_RADIUS_METERS,
  captureRunning,
  type CurrentOrder,
  STALL_RADIUS_METERS,
} from "./orders";
import { enemiesNear } from "./strength";

/**
 * A squad that has stayed within this of one place has not moved. A squad on
 * the march covers it in under a minute; one that fights or looks for cover
 * wanders about inside it.
 */
export const STANDSTILL_RADIUS_METERS = 50;
/**
 * A squad that is not where its order sends it and has not moved for this long
 * is not carrying the order out. In the live match of 2026-12-15 squads stood
 * 300 to 430 m short of their target for two to twelve minutes, under fire or
 * not, and the general was shown a running order and a distance.
 */
export const STANDSTILL_MS = 120_000;

/** Where a group has stayed, and since when. */
export type Stood = NonNullable<GroupMemory["stood"]>;

/** The place the group has stayed at once it is seen at `position`; the same object while it stays. */
export const stoodAt = (
  previous: Stood | undefined,
  position: GroupState["position"],
  nowMs: number,
): Stood =>
  previous !== undefined && distance(previous.position, position) <= STANDSTILL_RADIUS_METERS
    ? previous
    : { position, since_ms: nowMs };

/**
 * For how long a group has not moved although its order sends it somewhere
 * else, or `null`: it moves, it is where the order wants it, the order names
 * no place, or it has not been `STANDSTILL_MS` yet. Time before the order does
 * not count.
 */
export const standsStillMs = (
  group: Pick<GroupState, "position">,
  stood: Stood | undefined,
  order: Pick<CurrentOrder, "position" | "radius" | "at_ms"> | undefined,
  nowMs: number,
): number | null => {
  if (stood === undefined || order === undefined || order.position === null) return null;
  const wanted = (order.radius ?? CAPTURE_RADIUS_METERS) + STANDSTILL_RADIUS_METERS;
  if (distance(group.position, order.position) <= wanted) return null;
  const still = nowMs - Math.max(stood.since_ms, order.at_ms);
  return still >= STANDSTILL_MS ? still : null;
};

/**
 * Whether the rule commander takes a squad for stuck: it stands still
 * (`standsStillMs`) more than `STALL_RADIUS_METERS` from where its order sends
 * it, and nothing there explains it. Nearer than that an attack is judged by
 * `isHeldUp`, and a hold is as good as kept. A known enemy within
 * `contactRangeMeters` or a casualty in the last `STANDSTILL_MS` is a fight; a
 * capture that runs at the order's objective, or where the squad stands, is
 * work under way.
 */
export const isStuck = (
  group: Pick<GroupState, "position">,
  memory: Pick<GroupMemory, "stood" | "casualties_at_ms"> | undefined,
  order: CurrentOrder | undefined,
  world: World,
  contactRangeMeters: number,
  nowMs: number,
): boolean =>
  memory !== undefined &&
  order !== undefined &&
  order.position !== null &&
  standsStillMs(group, memory.stood, order, nowMs) !== null &&
  distance(group.position, order.position) > STALL_RADIUS_METERS &&
  enemiesNear(world.contacts, group.position, contactRangeMeters) === 0 &&
  !memory.casualties_at_ms.some((at) => nowMs - at < STANDSTILL_MS) &&
  !world.objectives.some(
    (objective) =>
      captureRunning(objective) &&
      (objective.id === order.objective_id ||
        distance(group.position, objective.position) <= STALL_RADIUS_METERS),
  );
