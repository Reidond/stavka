import type { CommandType, ObjectiveState, Vector3 } from "@stavka/protocol";

import type { GroupMemory, Setback } from "../session/model";
import { distance } from "../session/world";

/**
 * How long the rule commander keeps a group away from an objective its order
 * could not reach (issues 71 and 73): fifteen minutes.
 *
 * - `destination_not_reached` is the engine's verdict, not bad luck. The addon
 *   has already given the order a second time, and both tries ended with the
 *   waypoint dropped far from the destination (move error `UNREACHABLE` in
 *   issue 71). Nothing changes that while the squad stands where it stands, so
 *   the same order fails again 8 s later; repeated on every decision, 45 s
 *   apart, it is twenty futile orders in fifteen minutes. A hold the squad
 *   cannot walk to ends the same way (issue 73).
 * - 900 s is what the addon gives one attack before it ends it `order_timeout`
 *   (`StavkaGroups.c`). The squad spends no longer on something else (another
 *   objective, or the nearest held post) than one more try would have cost,
 *   and that also moves it, so the next try starts from somewhere else.
 * - A few decision intervals would still fill the Commands tab with the same
 *   failure every few minutes; an hour would keep a squad out of a fight it
 *   may reach from its next position for most of a session.
 */
export const UNREACHABLE_COOLDOWN_MS = 900_000;
/**
 * The wait ends early once the group is this much nearer to the objective than
 * it stood when its order there failed: the verdict was about the way from that
 * place. In the live match of 2026-12-15 a squad failed to reach Moss Hill 66 s
 * into the match, before it had left its start, and came within 160 m of the
 * base later; for the rest of the fifteen minutes it still counted as unable to
 * get there. One that has only walked away, to the post it holds meanwhile, has
 * the blocked way before it again.
 */
export const UNREACHABLE_NEARER_METERS = 200;

/**
 * The `order_timeout`s in a row, on orders of one group to one objective, that
 * put the objective in the same cooldown. One is not evidence: the addon's
 * 900 s ran out, which a long march, a fight on the way or a slow start
 * explains, and a second try often arrives. Two in a row are thirty minutes
 * without arriving: the squad is not getting there. In issue 71 the squad ran
 * into five, seventy-five minutes, before the engine said so outright.
 */
export const TIMEOUTS_BEFORE_COOLDOWN = 2;

/** At most this many objectives are remembered per group; the oldest is dropped first. */
export const SETBACK_LIMIT = 8;

/**
 * The addon's reasons for an order it gave up on (`KNOWN_FAILURE_REASONS`):
 * `destination_not_reached` for a move, attack, sweep or hold, `order_timeout`
 * for a move, attack or sweep (a hold has no deadline).
 */
export const DESTINATION_NOT_REACHED = "destination_not_reached";
export const ORDER_TIMEOUT = "order_timeout";

/**
 * The only orders the addon ends for want of arriving: a move, attack or
 * sweep, and a hold whose post the squad never reached (issue 73).
 */
const REACHING: ReadonlySet<CommandType> = new Set([
  "move_group",
  "attack_group",
  "sweep_group",
  "defend_group",
]);

/** A setback still says something: a cooldown that runs, or timeouts that count. */
const live = (setback: Setback, nowMs: number): boolean =>
  setback.timeouts > 0 || (setback.until_ms !== null && nowMs < setback.until_ms);

/**
 * A group's setbacks once the addon has ended one of its orders, or
 * `undefined` when that end changes nothing. Only a move, attack, sweep or hold
 * that names an objective counts. `destination_not_reached` starts the cooldown at
 * once; an `order_timeout` counts, and the `TIMEOUTS_BEFORE_COOLDOWN`th in a
 * row starts it; one that completed forgets the objective. Any other end
 * (superseded, lost, destroyed) says nothing about the way there. Setbacks
 * that no longer say anything are dropped on the way.
 */
export const setbacksAfter = (
  setbacks: ReadonlyArray<Setback> | undefined,
  order: {
    readonly type: CommandType;
    readonly objective_id: string | null;
    readonly status: "completed" | "failed";
    readonly reason: string | null;
  },
  nowMs: number,
  /** Where the group stands now, if the snapshot has it. */
  position?: Vector3,
): ReadonlyArray<Setback> | undefined => {
  const objectiveId = order.objective_id;
  const wait = {
    until_ms: nowMs + UNREACHABLE_COOLDOWN_MS,
    ...(position === undefined ? {} : { from: position }),
  };
  if (objectiveId === null || !REACHING.has(order.type)) return undefined;
  const known = setbacks ?? [];
  const entry = known.find((setback) => setback.objective_id === objectiveId);
  let next: Setback | null;
  if (order.status === "completed") {
    if (entry === undefined) return undefined;
    next = null;
  } else if (order.reason === DESTINATION_NOT_REACHED) {
    next = { objective_id: objectiveId, timeouts: 0, ...wait };
  } else if (order.reason === ORDER_TIMEOUT) {
    const timeouts = (entry?.timeouts ?? 0) + 1;
    next =
      timeouts >= TIMEOUTS_BEFORE_COOLDOWN
        ? { objective_id: objectiveId, timeouts: 0, ...wait }
        : { ...entry, objective_id: objectiveId, timeouts, until_ms: entry?.until_ms ?? null };
  } else {
    return undefined;
  }
  const others = known.filter(
    (setback) => setback.objective_id !== objectiveId && live(setback, nowMs),
  );
  return [...others, ...(next === null ? [] : [next])].slice(-SETBACK_LIMIT);
};

/**
 * Whether the rule commander keeps the group away from the objective now: an
 * order of its to there ended `destination_not_reached`, or
 * `TIMEOUTS_BEFORE_COOLDOWN` in a row ended `order_timeout`, or the rules found
 * it stuck on its way there (`stuckSetbacks`), less than
 * `UNREACHABLE_COOLDOWN_MS` ago, and it is not `UNREACHABLE_NEARER_METERS`
 * nearer to it now (`position`) than it was then.
 */
export const coolingDown = (
  memory: Pick<GroupMemory, "setbacks"> | undefined,
  objective: Pick<ObjectiveState, "id" | "position">,
  nowMs: number,
  position?: Vector3,
): boolean =>
  memory?.setbacks?.some(
    (setback) =>
      setback.objective_id === objective.id &&
      setback.until_ms !== null &&
      nowMs < setback.until_ms &&
      (position === undefined ||
        setback.from === undefined ||
        distance(setback.from, objective.position) - distance(position, objective.position) <
          UNREACHABLE_NEARER_METERS),
  ) === true;
