import type { Doctrine, GroupState, ObjectiveState, Vector3 } from "@stavka/protocol";

import type { GroupMemory, OrderDraft, World } from "../session/model";
import { distance, wirePosition } from "../session/world";
import { SPAWN_COST, SPAWN_TEMPLATES } from "./planner";

export interface RuleInput {
  readonly world: World;
  readonly groups: Readonly<Record<string, GroupMemory>>;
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
/** An order is reissued when its group has sat idle this long after it. */
export const REISSUE_AFTER_MS = 120_000;
export const DEFEND_RADIUS_METERS = 50;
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

const needsOrder = (
  group: GroupState,
  memory: GroupMemory | undefined,
  task: Task,
  nowMs: number,
): boolean => {
  const assignment = memory?.assignment ?? null;
  const wanted = task.kind === "defend" ? "defend_group" : "attack_group";
  if (assignment === null || !assignment.active) return true;
  if (assignment.objective_id !== task.objective.id || assignment.command_type !== wanted) {
    return true;
  }
  return group.status === "idle" && nowMs - assignment.at_ms >= REISSUE_AFTER_MS;
};

/**
 * The deterministic baseline: garrison what is held, defend what is
 * threatened, attack the nearest objective that is not held, and reinforce
 * inside the caps. The same input always yields the same orders.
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
  const targets = objectives.filter((objective) => objective.status !== "friendly");
  const threatened = objectives.filter(
    (objective) =>
      objective.status === "contested" ||
      (objective.status === "friendly" &&
        world.contacts.some(
          (contact) =>
            distance(contact.last_known_position, objective.position) <= input.threatRangeMeters,
        )),
  );

  const tasks = new Map<string, Task>();
  const load = new Map<string, number>();
  const free = new Set(controllable.map((group) => group.id));
  const assign = (group: GroupState, task: Task) => {
    tasks.set(group.id, task);
    free.delete(group.id);
    load.set(task.objective.id, (load.get(task.objective.id) ?? 0) + 1);
  };
  const closestFree = (to: Vector3): GroupState | undefined => {
    let best: GroupState | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const group of controllable) {
      if (!free.has(group.id)) continue;
      const groupDistance = distance(group.position, to);
      if (groupDistance < bestDistance) {
        best = group;
        bestDistance = groupDistance;
      }
    }
    return best;
  };

  // 1. One defender for every threatened objective, nearest group first.
  for (const objective of threatened) {
    const group = closestFree(objective.position);
    if (group !== undefined) assign(group, { kind: "defend", objective });
  }

  // 2. A doctrine share of the force garrisons what is held.
  if (held.length > 0 && controllable.length >= 2) {
    const garrison = Math.max(1, Math.round(controllable.length * GARRISON_SHARE[input.doctrine]));
    let defenders = [...tasks.values()].filter((task) => task.kind === "defend").length;
    while (defenders < garrison && free.size > 0) {
      const objective = sorted(
        held,
        (left, right) => (load.get(left.id) ?? 0) - (load.get(right.id) ?? 0) || byId(left, right),
      )[0];
      if (objective === undefined) break;
      const group = closestFree(objective.position);
      if (group === undefined) break;
      assign(group, { kind: "defend", objective });
      defenders += 1;
    }
  }

  // 3. Everyone else attacks, or holds when nothing is left to take.
  for (const group of controllable) {
    if (!free.has(group.id)) continue;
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
    if (task === undefined || !needsOrder(group, input.groups[group.id], task, nowMs)) continue;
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

  // 4. One reinforcement per cycle, at the held objective farthest from trouble.
  const resources = world.resources;
  const template = SPAWN_TEMPLATES[0];
  if (resources !== null && template !== undefined && held.length > 0) {
    const pending = input.pendingSpawns;
    const affordable =
      resources.manpower - SPAWN_COST * (pending + 1) >= input.reserveManpower &&
      world.groups.length + pending < resources.max_active_units &&
      resources.reinforcement_cooldown_seconds === 0;
    if (affordable) {
      const dangers: ReadonlyArray<Vector3> = [
        ...targets.map((objective) => objective.position),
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
      if (base !== undefined) {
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
