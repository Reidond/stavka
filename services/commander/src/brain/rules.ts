import type { Doctrine, GroupState, ObjectiveState, Vector3 } from "@stavka/protocol";

import type { GroupMemory, OrderDraft, World } from "../session/model";
import { distance, wirePosition } from "../session/world";
import {
  canBeTaken,
  type CurrentOrder,
  isFresh,
  REISSUE_AFTER_MS,
  stillMakesSense,
  UNANCHORED_ORDER_KEEP_MS,
} from "./orders";
import { SPAWN_COST, SPAWN_TEMPLATES } from "./planner";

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
/** Each group already heading for a target makes it this much less attractive. */
const CROWDING_PENALTY_METERS = 400;

type Task =
  | { readonly kind: "defend"; readonly objective: ObjectiveState }
  | { readonly kind: "attack"; readonly objective: ObjectiveState };

const sorted = <A>(items: ReadonlyArray<A>, compare: (left: A, right: A) => number) =>
  [...items].sort(compare);

const byId = <A extends { readonly id: string }>(left: A, right: A): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

const pickNearest = (
  from: Vector3,
  candidates: ReadonlyArray<ObjectiveState>,
  load: ReadonlyMap<string, number>,
): ObjectiveState | undefined => {
  let best: ObjectiveState | undefined;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const cost =
      distance(from, candidate.position) + (load.get(candidate.id) ?? 0) * CROWDING_PENALTY_METERS;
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

/**
 * The deterministic baseline: garrison what is held, defend what is
 * threatened, attack the nearest objective that is not held and can be taken
 * now, and reinforce inside the caps. The same input always yields the same orders.
 *
 * Assignments are stable. A group keeps the order it holds while that order is
 * pending or being carried out and still has a point; only a group without
 * such an order is given one. Two things take a group off a kept order: a
 * garrison larger than the doctrine's share gives its newest defenders back
 * to the attack, and a held objective that is threatened with nobody on it and
 * nobody free calls the nearest attacker home. Neither repeats an order or
 * trades two groups' places.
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
  // `contested` with `capturable` said is a base of another owner with squads
  // in it: a target when it can be taken, nothing when it cannot, and never a
  // post to defend. Without the field it is treated as before.
  const threatened = objectives.filter(
    (objective) =>
      (objective.status === "contested" && objective.capturable === undefined) ||
      (objective.status === "friendly" &&
        world.contacts.some(
          (contact) =>
            distance(contact.last_known_position, objective.position) <= input.threatRangeMeters,
        )),
  );
  const threatenedIds = new Set(threatened.map((objective) => objective.id));

  // Groups that keep their order, and what each objective already has on it.
  const kept = new Map<string, CurrentOrder>();
  const load = new Map<string, number>();
  const addLoad = (objectiveId: string, by: number) =>
    load.set(objectiveId, (load.get(objectiveId) ?? 0) + by);
  for (const group of controllable) {
    const order = input.current[group.id];
    if (!keeps(group, order, world, nowMs)) continue;
    kept.set(group.id, order);
    if (order.objective_id !== null) addLoad(order.objective_id, 1);
  }
  const release = (groupId: string) => {
    const order = kept.get(groupId);
    if (order === undefined) return;
    kept.delete(groupId);
    if (order.objective_id !== null) addLoad(order.objective_id, -1);
  };
  const keptDefenders = () =>
    controllable.filter((group) => {
      const order = kept.get(group.id);
      return order !== undefined && order.type === "defend_group" && order.objective_id !== null;
    });

  const garrison =
    held.length > 0 && controllable.length >= 2
      ? Math.max(1, Math.round(controllable.length * GARRISON_SHARE[input.doctrine]))
      : 0;

  // 0. A garrison above the doctrine's share gives its newest defenders back,
  //    as long as there is something to attack and their post is quiet.
  if (targets.length > 0) {
    const spare = sorted(
      keptDefenders().filter((group) => !threatenedIds.has(kept.get(group.id)?.objective_id ?? "")),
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
  //    With none free, a held one calls the nearest attacker home.
  for (const objective of threatened) {
    if ((load.get(objective.id) ?? 0) > 0) continue;
    let group = closest(objective.position, isFree);
    if (group === undefined && objective.status === "friendly") {
      group = closest(objective.position, (candidate) => {
        const order = kept.get(candidate.id);
        return order !== undefined && order.type === "attack_group";
      });
      if (group !== undefined) release(group.id);
    }
    if (group !== undefined) assign(group, { kind: "defend", objective });
  }

  // 2. A doctrine share of the force garrisons what is held.
  if (garrison > 0) {
    let defenders =
      keptDefenders().length + [...tasks.values()].filter((task) => task.kind === "defend").length;
    while (defenders < garrison) {
      const objective = sorted(
        held,
        (left, right) => (load.get(left.id) ?? 0) - (load.get(right.id) ?? 0) || byId(left, right),
      )[0];
      if (objective === undefined) break;
      const group = closest(objective.position, isFree);
      if (group === undefined) break;
      assign(group, { kind: "defend", objective });
      defenders += 1;
    }
  }

  // 3. Everyone else without an order attacks, or holds when nothing is left to take.
  for (const group of controllable) {
    if (!isFree(group)) continue;
    const target = pickNearest(group.position, targets, load);
    if (target !== undefined) {
      assign(group, { kind: "attack", objective: target });
      continue;
    }
    const post = pickNearest(group.position, held, load);
    if (post !== undefined) assign(group, { kind: "defend", objective: post });
  }

  const drafts: Array<OrderDraft> = [];
  for (const group of controllable) {
    const task = tasks.get(group.id);
    if (task === undefined || !needsOrder(input.groups[group.id], task, nowMs)) continue;
    const position = wirePosition(task.objective.position);
    drafts.push(
      task.kind === "defend"
        ? {
            body: {
              type: "defend_group",
              params: { group_id: group.id, position, radius: DEFEND_RADIUS_METERS },
            },
            intent: `Hold ${task.objective.name} with ${group.id}.`,
            objective_id: task.objective.id,
          }
        : {
            body: { type: "attack_group", params: { group_id: group.id, destination: position } },
            intent: `Take ${task.objective.name} with ${group.id}.`,
            objective_id: task.objective.id,
          },
    );
  }

  // 4. One reinforcement at a time, at the held objective farthest from
  //    trouble, and only when the squads already there have work.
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
      const base = sorted(
        held,
        (left, right) => safety(right) - safety(left) || byId(left, right),
      )[0];
      // A squad that is still forming, or stands there idle, is the
      // reinforcement: it gets its order first.
      const waiting =
        base !== undefined &&
        world.groups.some(
          (group) =>
            input.groups[group.id]?.uncontrollable !== true &&
            (group.status === "initializing" ||
              (group.status === "idle" &&
                group.strength.current > 0 &&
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
