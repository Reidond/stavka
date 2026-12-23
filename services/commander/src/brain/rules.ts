import type { Doctrine, GroupState, ObjectiveState, Vector3 } from "@stavka/protocol";

import type { GroupMemory, OrderDraft, World } from "../session/model";
import { distance, wirePosition } from "../session/world";
import {
  canBeTaken,
  captureRunning,
  type CurrentOrder,
  isFresh,
  REISSUE_AFTER_MS,
  stillMakesSense,
  UNANCHORED_ORDER_KEEP_MS,
} from "./orders";
import { SPAWN_COST, SPAWN_TEMPLATES } from "./planner";
import { coolingDown, DESTINATION_NOT_REACHED, setbacksAfter } from "./setbacks";
import { isStuck } from "./standstill";
import {
  DEFENDED_RADIUS_METERS,
  type Defended,
  defendersOf,
  enemiesNear,
  isWeak,
} from "./strength";

export { REISSUE_AFTER_MS } from "./orders";

export interface RuleInput {
  readonly world: World;
  readonly groups: Readonly<Record<string, GroupMemory>>;
  /** The order each group holds now (queued, sent or accepted), by group id. */
  readonly current: Readonly<Record<string, CurrentOrder>>;
  readonly doctrine: Doctrine;
  readonly nowMs: number;
  /** Spawns queued or sent whose group has not appeared yet. */
  readonly pendingSpawns: number;
  /** Manpower the rules never spend below. */
  readonly reserveManpower: number;
  /** A contact this close to a friendly objective threatens it. */
  readonly threatRangeMeters: number;
  /** A squad with a known enemy this close is under fire, and not stuck. */
  readonly contactRangeMeters: number;
  /** What is remembered of each objective's defenders (`rememberDefenders`); none: only what is in sight. */
  readonly defended?: Defended;
}

/** Share of the force kept on defence, by doctrine. */
export const GARRISON_SHARE: Record<Doctrine, number> = {
  defensive: 0.6,
  balanced: 0.4,
  aggressive: 0.2,
};
export const DEFEND_RADIUS_METERS = 50;
/** No reinforcement while a squad without work stands this close to where it would appear. */
export const SPAWN_CLEAR_METERS = 150;
/** The rules' threat range for a held objective, and the range at which a squad is fighting. */
export const THREAT_RANGE_METERS = DEFENDED_RADIUS_METERS;
/**
 * An assault on a defended objective starts only with at least this many own
 * soldiers per known defender, all squads of it ordered in the same cycle...
 */
export const ASSAULT_RATIO = 2;
/** ...and goes on while the squads in it are not outnumbered by its known defenders. */
export const HOLD_RATIO = 1;
/** An attacker farther than this from a threatened held objective is not called home. */
export const RECALL_RANGE_METERS = 1000;
/** Each group already heading for a target makes it this much less attractive. */
const CROWDING_PENALTY_METERS = 400;
/** Each known defender makes a target this much less attractive. */
const DEFENDER_PENALTY_METERS = 100;

type Task =
  | {
      readonly kind: "defend";
      readonly objective: ObjectiveState;
      readonly why?: "withdraw" | "gather";
      /** The target the group would have attacked had it been able to get there. */
      readonly instead?: ObjectiveState;
    }
  | {
      readonly kind: "attack";
      readonly objective: ObjectiveState;
      /** The nearer target the group cannot get to now. */
      readonly instead?: ObjectiveState;
    };

const sorted = <A>(items: ReadonlyArray<A>, compare: (left: A, right: A) => number) =>
  [...items].sort(compare);

const byId = <A extends { readonly id: string }>(left: A, right: A): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

const pickNearest = (
  from: Vector3,
  candidates: ReadonlyArray<ObjectiveState>,
  load: ReadonlyMap<string, number>,
  defenders: (objective: ObjectiveState) => number = () => 0,
): ObjectiveState | undefined => {
  let best: ObjectiveState | undefined;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const cost =
      distance(from, candidate.position) +
      (load.get(candidate.id) ?? 0) * CROWDING_PENALTY_METERS +
      defenders(candidate) * DEFENDER_PENALTY_METERS;
    if (cost < bestCost) {
      best = candidate;
      bestCost = cost;
    }
  }
  return best;
};

/**
 * Whether the rules leave a group with the order it holds: the order can still
 * be under way (`isFresh`), it still has a point (`stillMakesSense`), and, when
 * it names no objective the rules could judge it by, it is not older than
 * `UNANCHORED_ORDER_KEEP_MS`.
 */
const keeps = (
  group: GroupState,
  order: CurrentOrder | undefined,
  world: World,
  nowMs: number,
): order is CurrentOrder => {
  if (order === undefined) return false;
  if (!isFresh(order, group, nowMs) || !stillMakesSense(order, world)) return false;
  return order.objective_id !== null || nowMs - order.at_ms < UNANCHORED_ORDER_KEEP_MS;
};

/**
 * A group without an order gets one, unless it would be the order it was last
 * given, that order did not fail, and it is younger than `REISSUE_AFTER_MS`:
 * an order that has just ended is not repeated at once.
 */
const needsOrder = (memory: GroupMemory | undefined, task: Task, nowMs: number): boolean => {
  const assignment = memory?.assignment ?? null;
  const wanted = task.kind === "defend" ? "defend_group" : "attack_group";
  if (assignment === null || !assignment.active) return true;
  if (assignment.objective_id !== task.objective.id || assignment.command_type !== wanted) {
    return true;
  }
  return nowMs - assignment.at_ms >= REISSUE_AFTER_MS;
};

/** The order the group holds, when it is stuck on its way there (`brain/standstill.ts`). */
const stuckOrder = (input: RuleInput, group: GroupState): CurrentOrder | undefined => {
  const order = input.current[group.id];
  const memory = input.groups[group.id];
  return isStuck(group, memory, order, input.world, input.contactRangeMeters, input.nowMs)
    ? order
    : undefined;
};

/**
 * What each group that is stuck on its way to an objective is to remember of
 * it, before the rules decide: the same as when the addon says that it did not
 * get there (`brain/setbacks.ts`). One that already stays away from the
 * objective has nothing new to remember.
 */
export const stuckSetbacks = (input: RuleInput) =>
  input.world.groups.flatMap((group) => {
    const memory = input.groups[group.id];
    const order = stuckOrder(input, group);
    const objectiveId = order?.objective_id ?? null;
    if (order === undefined || objectiveId === null) return [];
    if (coolingDown(memory, objectiveId, input.nowMs, group.position)) return [];
    const setbacks = setbacksAfter(
      memory?.setbacks,
      {
        type: order.type,
        objective_id: objectiveId,
        status: "failed",
        reason: DESTINATION_NOT_REACHED,
      },
      input.nowMs,
      group.position,
    );
    return setbacks === undefined
      ? []
      : [{ group_id: group.id, objective_id: objectiveId, setbacks }];
  });

const soldiers = (groups: ReadonlyArray<GroupState>): number =>
  groups.reduce((sum, group) => sum + group.strength.current, 0);

/**
 * The deterministic baseline: garrison what is held, defend what is
 * threatened, attack the nearest objective that is not held and can be taken
 * now, and reinforce inside the caps. The same input always yields the same orders.
 *
 * Under fire it counts (`PRODUCT.md` section 5.3). A squad at or below half
 * strength is never sent into an assault and is withdrawn from one. An
 * objective with known defenders is attacked only by squads ordered in
 * together with twice their number, and the assault is given up when the
 * squads in it are outnumbered while no capture runs; until then the squads
 * gather at the held objective nearest to it. A squad fighting elsewhere is
 * not called home, nor one farther than `RECALL_RANGE_METERS`. No
 * reinforcement appears where a known enemy is within the threat range.
 *
 * A group is not sent to an objective it could not get to lately
 * (`brain/setbacks.ts`): after its attack or hold there ended
 * `destination_not_reached`, or `order_timeout` twice in a row, it takes the
 * next-best target, or holds the nearest held objective it can reach, for
 * `UNREACHABLE_COOLDOWN_MS`. A group that can get to none of them is given no
 * order and stays where it is; it holds no reinforcement back.
 *
 * Assignments are stable. A group keeps the order it holds while that order is
 * pending or being carried out and still has a point; only a group without
 * such an order is given one. A squad stuck on its way is one: the objective
 * counts as one it could not get to (`stuckSetbacks`), and with nowhere else to
 * go it goes on as it is. Three things take a group off a kept order: a
 * garrison larger than the doctrine's share gives its newest defenders back
 * to the attack, but never one too weak for it, a held objective that is
 * threatened with nobody on it and nobody free calls the nearest attacker
 * home, and an assault that is lost, or a squad too weak for it, withdraws.
 * None repeats an order or trades two groups' places.
 */
export const ruleOrders = (input: RuleInput): ReadonlyArray<OrderDraft> => {
  const { world, nowMs } = input;
  const controllable = sorted(
    world.groups.filter(
      (group) =>
        group.status !== "initializing" &&
        group.strength.current > 0 &&
        input.groups[group.id]?.uncontrollable !== true,
    ),
    byId,
  );
  const objectives = sorted(world.objectives, byId);
  const held = objectives.filter((objective) => objective.status === "friendly");
  // What is not held, and of that what can be taken now: an objective out of
  // radio range of the faction's network is nobody's target until it is in it.
  const notHeld = objectives.filter((objective) => objective.status !== "friendly");
  const targets = notHeld.filter(canBeTaken);
  const defenders = (objective: ObjectiveState) => defendersOf(objective, world, input.defended);
  /** Not an objective the group could not get to lately. */
  const reachable = (group: GroupState, objective: ObjectiveState) =>
    !coolingDown(input.groups[group.id], objective.id, nowMs, group.position);
  const enemyWithin = (position: Vector3) =>
    enemiesNear(world.contacts, position, input.threatRangeMeters) > 0;
  // `contested` with `capturable` said is a base of another owner with squads
  // in it: a target when it can be taken, nothing when it cannot, and never a
  // post to defend. Without the field it is treated as before.
  const threatened = objectives.filter(
    (objective) =>
      (objective.status === "contested" && objective.capturable === undefined) ||
      (objective.status === "friendly" && enemyWithin(objective.position)),
  );
  const threatenedIds = new Set(threatened.map((objective) => objective.id));
  /** In contact with an enemy that is not the one at `objective`: busy where it is. */
  const fightingElsewhere = (group: GroupState, objective: ObjectiveState) =>
    world.contacts.some(
      (contact) =>
        distance(contact.last_known_position, group.position) <= THREAT_RANGE_METERS &&
        distance(contact.last_known_position, objective.position) > input.threatRangeMeters,
    );

  // Groups that keep their order, and what each objective already has on it.
  const kept = new Map<string, CurrentOrder>();
  const load = new Map<string, number>();
  const addLoad = (objectiveId: string, by: number) =>
    load.set(objectiveId, (load.get(objectiveId) ?? 0) + by);
  for (const group of controllable) {
    const order = input.current[group.id];
    if (!keeps(group, order, world, nowMs) || stuckOrder(input, group) !== undefined) continue;
    kept.set(group.id, order);
    if (order.objective_id !== null) addLoad(order.objective_id, 1);
  }
  const released = new Map<string, CurrentOrder>();
  const release = (groupId: string) => {
    const order = kept.get(groupId);
    if (order === undefined) return;
    kept.delete(groupId);
    released.set(groupId, order);
    if (order.objective_id !== null) addLoad(order.objective_id, -1);
  };
  const keptDefenders = () =>
    controllable.filter((group) => {
      const order = kept.get(group.id);
      return order !== undefined && order.type === "defend_group" && order.objective_id !== null;
    });
  const keptAttackers = (objectiveId: string) =>
    controllable.filter((group) => {
      const order = kept.get(group.id);
      return order?.type === "attack_group" && order.objective_id === objectiveId;
    });

  // 0. A squad too weak for an assault leaves it, and so does every squad of
  //    an assault outnumbered by the objective's known defenders while no
  //    capture runs there: they fall back to a held objective (step 3).
  const withdrawing = new Set<string>();
  for (const target of notHeld) {
    const attackers = keptAttackers(target.id);
    if (attackers.length === 0) continue;
    for (const group of attackers) {
      if (isWeak(group)) {
        release(group.id);
        withdrawing.add(group.id);
      }
    }
    const fit = attackers.filter((group) => !withdrawing.has(group.id));
    const known = defenders(target);
    if (known > 0 && soldiers(fit) < HOLD_RATIO * known && !captureRunning(target)) {
      for (const group of fit) {
        release(group.id);
        withdrawing.add(group.id);
      }
    }
  }

  const garrison =
    held.length > 0 && controllable.length >= 2
      ? Math.max(1, Math.round(controllable.length * GARRISON_SHARE[input.doctrine]))
      : 0;

  // 0. A garrison above the doctrine's share gives its newest defenders back,
  //    as long as there is something they can attack and their post is quiet.
  //    A weak squad cannot attack: it stays, and a sound one goes instead.
  if (targets.length > 0) {
    const spare = sorted(
      keptDefenders().filter(
        (group) =>
          !isWeak(group) &&
          !threatenedIds.has(kept.get(group.id)?.objective_id ?? "") &&
          targets.some((target) => reachable(group, target)),
      ),
      (left, right) =>
        (kept.get(right.id)?.at_ms ?? 0) - (kept.get(left.id)?.at_ms ?? 0) || byId(left, right),
    );
    let excess = keptDefenders().length - garrison;
    for (const group of spare) {
      if (excess <= 0) break;
      release(group.id);
      excess -= 1;
    }
  }

  const tasks = new Map<string, Task>();
  const assign = (group: GroupState, task: Task) => {
    tasks.set(group.id, task);
    addLoad(task.objective.id, 1);
  };
  const isFree = (group: GroupState) => !kept.has(group.id) && !tasks.has(group.id);
  const closest = (
    to: Vector3,
    eligible: (group: GroupState) => boolean,
  ): GroupState | undefined => {
    let best: GroupState | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const group of controllable) {
      if (!eligible(group)) continue;
      const groupDistance = distance(group.position, to);
      if (groupDistance < bestDistance) {
        best = group;
        bestDistance = groupDistance;
      }
    }
    return best;
  };

  // 1. A threatened objective with nobody on it gets the nearest free group.
  //    With none free, a held one calls the nearest attacker home that is
  //    within reach and not fighting elsewhere.
  for (const objective of threatened) {
    if ((load.get(objective.id) ?? 0) > 0) continue;
    let group = closest(
      objective.position,
      (candidate) => isFree(candidate) && reachable(candidate, objective),
    );
    if (group === undefined && objective.status === "friendly") {
      group = closest(objective.position, (candidate) => {
        const order = kept.get(candidate.id);
        return (
          order !== undefined &&
          order.type === "attack_group" &&
          distance(candidate.position, objective.position) <= RECALL_RANGE_METERS &&
          !fightingElsewhere(candidate, objective) &&
          reachable(candidate, objective)
        );
      });
      if (group !== undefined) release(group.id);
    }
    if (group !== undefined) assign(group, { kind: "defend", objective });
  }

  // 2. A doctrine share of the force garrisons what is held, the weakest
  //    squads first: they are the ones that cannot attack.
  if (garrison > 0) {
    let posted =
      keptDefenders().length + [...tasks.values()].filter((task) => task.kind === "defend").length;
    while (posted < garrison) {
      const objective = sorted(
        held,
        (left, right) => (load.get(left.id) ?? 0) - (load.get(right.id) ?? 0) || byId(left, right),
      )[0];
      if (objective === undefined) break;
      const free = (candidate: GroupState) => isFree(candidate) && reachable(candidate, objective);
      const group =
        closest(objective.position, (candidate) => free(candidate) && isWeak(candidate)) ??
        closest(objective.position, free);
      if (group === undefined) break;
      assign(group, { kind: "defend", objective });
      posted += 1;
    }
  }

  // 3. Everyone else without an order attacks, or holds when nothing is left
  //    to take. A weak squad holds the nearest held objective instead. A
  //    target or post the group could not get to lately is skipped for the
  //    next-best one; with no target it holds the nearest post it can get to,
  //    and with neither it is given nothing and stays where it is.
  const proposed = new Map<string, Array<GroupState>>();
  for (const group of controllable) {
    if (!isFree(group)) continue;
    const canReach = (objective: ObjectiveState) => reachable(group, objective);
    const post = pickNearest(group.position, held.filter(canReach), load);
    const withdraw = withdrawing.has(group.id) ? { why: "withdraw" as const } : {};
    if (isWeak(group)) {
      if (post !== undefined) assign(group, { kind: "defend", objective: post, why: "withdraw" });
      continue;
    }
    const nearest = pickNearest(group.position, targets, load, defenders);
    const instead = nearest !== undefined && !canReach(nearest) ? { instead: nearest } : {};
    const target = pickNearest(group.position, targets.filter(canReach), load, defenders);
    if (target !== undefined) {
      assign(group, { kind: "attack", objective: target, ...instead });
      proposed.set(target.id, [...(proposed.get(target.id) ?? []), group]);
      continue;
    }
    if (post !== undefined) {
      assign(group, { kind: "defend", objective: post, ...withdraw, ...instead });
    }
  }
  //    A defended target is attacked only by enough squads at once: twice its
  //    known defenders to start, as many to join an assault under way. Short
  //    of that, the squads gather at the held objective nearest to it that
  //    each can get to; a squad that can get to none waits where it is.
  for (const [targetId, squads] of proposed) {
    const target = targets.find((candidate) => candidate.id === targetId);
    if (target === undefined) continue;
    const known = defenders(target);
    if (known === 0) continue;
    const committed = soldiers(keptAttackers(targetId));
    const needed = (committed > 0 ? HOLD_RATIO : ASSAULT_RATIO) * known;
    if (committed + soldiers(squads) >= needed) continue;
    if (held.length === 0) continue;
    for (const group of squads) {
      addLoad(targetId, -1);
      const staging = pickNearest(
        target.position,
        held.filter((objective) => reachable(group, objective)),
        new Map(),
      );
      if (staging === undefined) {
        tasks.delete(group.id);
        continue;
      }
      assign(group, {
        kind: "defend",
        objective: staging,
        why: withdrawing.has(group.id) ? "withdraw" : "gather",
      });
    }
  }

  const drafts: Array<OrderDraft> = [];
  for (const group of controllable) {
    const task = tasks.get(group.id);
    if (task === undefined || !needsOrder(input.groups[group.id], task, nowMs)) continue;
    // A group released from an order and given the same one again keeps it:
    // the planner would refuse the copy (`already_ordered`), every cycle, and
    // each refusal is a decision in the log.
    const before = released.get(group.id);
    if (
      before !== undefined &&
      before.objective_id === task.objective.id &&
      before.type === (task.kind === "defend" ? "defend_group" : "attack_group")
    ) {
      continue;
    }
    const position = wirePosition(task.objective.position);
    const detour =
      task.instead === undefined
        ? ""
        : ` ${group.id} could not get to ${task.instead.name} lately.`;
    if (task.kind === "attack") {
      drafts.push({
        body: { type: "attack_group", params: { group_id: group.id, destination: position } },
        intent: `Take ${task.objective.name} with ${group.id}.${detour}`,
        objective_id: task.objective.id,
      });
      continue;
    }
    drafts.push({
      body: {
        type: "defend_group",
        params: { group_id: group.id, position, radius: DEFEND_RADIUS_METERS },
      },
      intent:
        (task.why === "withdraw"
          ? `Withdraw ${group.id} to ${task.objective.name}.`
          : task.why === "gather"
            ? `Gather ${group.id} at ${task.objective.name} for a stronger assault.`
            : `Hold ${task.objective.name} with ${group.id}.`) + detour,
      objective_id: task.objective.id,
    });
  }

  // 4. One reinforcement at a time, at the held objective farthest from
  //    trouble that has no known enemy within the threat range, and only when
  //    the squads already there have work.
  const resources = world.resources;
  const template = SPAWN_TEMPLATES[0];
  if (resources !== null && template !== undefined && held.length > 0) {
    const pending = input.pendingSpawns;
    const affordable =
      pending === 0 &&
      resources.manpower - SPAWN_COST >= input.reserveManpower &&
      world.groups.length < resources.max_active_units &&
      resources.reinforcement_cooldown_seconds === 0;
    if (affordable) {
      const dangers: ReadonlyArray<Vector3> = [
        ...notHeld.map((objective) => objective.position),
        ...world.contacts.map((contact) => contact.last_known_position),
      ];
      const safety = (objective: ObjectiveState): number =>
        dangers.length === 0
          ? 0
          : Math.min(...dangers.map((danger) => distance(danger, objective.position)));
      // A squad that stands there and could get to no target says that the next
      // one would not get out either (issue 73).
      const shut = (objective: ObjectiveState): boolean =>
        targets.length > 0 &&
        controllable.some(
          (group) =>
            distance(group.position, objective.position) <= SPAWN_CLEAR_METERS &&
            !targets.some((target) => reachable(group, target)),
        );
      const base = sorted(
        held.filter((objective) => !enemyWithin(objective.position)),
        (left, right) =>
          Number(shut(left)) - Number(shut(right)) ||
          safety(right) - safety(left) ||
          byId(left, right),
      )[0];
      // A squad that is still forming, wherever it is, or stands there idle is
      // the reinforcement: it gets its order first. One the rules have nothing
      // for, because it could get nowhere, is not.
      const waiting =
        base !== undefined &&
        world.groups.some(
          (group) =>
            input.groups[group.id]?.uncontrollable !== true &&
            (group.status === "initializing" ||
              (group.status === "idle" &&
                group.strength.current > 0 &&
                !isFree(group) &&
                distance(group.position, base.position) <= SPAWN_CLEAR_METERS)),
        );
      if (base !== undefined && !waiting) {
        drafts.push({
          body: {
            type: "spawn_group",
            params: {
              template,
              position: wirePosition(base.position),
              target_objective: base.id,
            },
          },
          intent: `Reinforce at ${base.name}.`,
          objective_id: base.id,
        });
      }
    }
  }
  return drafts;
};
