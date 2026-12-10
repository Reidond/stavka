import { Command, MAX_COMMANDS_PER_REPLY, type Vector3 } from "@stavka/protocol";
import { Schema } from "effect";

import {
  type CommandBody,
  groupIdOf,
  type GroupMemory,
  type OrderDraft,
  type World,
} from "../session/model";
import { checkPosition, type MapIndex } from "../session/world";

/** Each spawned squad costs six manpower (`StavkaGroups.Spawn`). */
export const SPAWN_COST = 6;
/** The addon's template allowlist today (`PRODUCT.md` section 8, gap 1). */
export const SPAWN_TEMPLATES: ReadonlyArray<string> = ["infantry_squad"];

export type Rejection =
  | "invalid_command"
  | "unknown_group"
  | "group_not_controllable"
  | "group_initializing"
  | "position_outside_map"
  | "position_not_traversable"
  | "position_outside_known_area"
  | "template_not_allowed"
  | "faction_not_allowed"
  | "unknown_target_objective"
  | "manpower_reserve"
  | "group_cap"
  | "reinforcement_cooldown"
  | "no_resources_reported"
  | "not_spawned_by_commander"
  | "unknown_objective"
  | "objective_exists"
  | "duplicate_group_order"
  | "too_many_orders";

export interface PlannerContext {
  readonly faction: string;
  readonly world: World;
  readonly map: MapIndex | null;
  readonly groups: Readonly<Record<string, GroupMemory>>;
  /** Spawn commands already queued or sent whose group has not appeared yet. */
  readonly pendingSpawns: number;
}

const isCommand = Schema.is(Command);

const positionOf = (body: CommandBody): Vector3 | null => {
  switch (body.type) {
    case "spawn_group":
    case "defend_group":
    case "patrol_group":
      return body.params.position;
    case "move_group":
    case "attack_group":
    case "sweep_group":
      return body.params.destination;
    case "set_objective":
      return "position" in body.params ? (body.params.position ?? null) : null;
    case "despawn_group":
      return null;
  }
};

const checkGroup = (context: PlannerContext, groupId: string): Rejection | null => {
  const group = context.world.groups.find((candidate) => candidate.id === groupId);
  if (group === undefined) return "unknown_group";
  if (context.groups[groupId]?.uncontrollable === true) return "group_not_controllable";
  if (group.status === "initializing") return "group_initializing";
  return null;
};

/**
 * Every check of `PRODUCT.md` section 5.3 for one order. `spawnsBefore` is the
 * number of spawns accepted earlier in the same batch.
 */
export const checkOrder = (
  context: PlannerContext,
  body: CommandBody,
  spawnsBefore = 0,
): Rejection | null => {
  if (!isCommand({ ...body, command_id: "check" })) return "invalid_command";

  const groupId = groupIdOf(body);
  if (groupId !== null) {
    const problem = checkGroup(context, groupId);
    if (problem !== null) return problem;
  }

  const position = positionOf(body);
  if (position !== null) {
    if (!position.every((value) => Number.isFinite(value))) return "invalid_command";
    const problem = checkPosition(context.map, position, context.world);
    if (problem !== null) return problem;
  }

  switch (body.type) {
    case "spawn_group": {
      const { params } = body;
      if (!SPAWN_TEMPLATES.includes(params.template)) return "template_not_allowed";
      if (params.faction !== undefined && params.faction !== context.faction) {
        return "faction_not_allowed";
      }
      if (
        params.target_objective !== undefined &&
        !context.world.objectives.some((objective) => objective.id === params.target_objective)
      ) {
        return "unknown_target_objective";
      }
      const resources = context.world.resources;
      if (resources === null) return "no_resources_reported";
      const pending = context.pendingSpawns + spawnsBefore;
      if (resources.reinforcement_cooldown_seconds > 0) return "reinforcement_cooldown";
      if (context.world.groups.length + pending >= resources.max_active_units) return "group_cap";
      if (resources.manpower < SPAWN_COST * (pending + 1)) return "manpower_reserve";
      return null;
    }
    case "despawn_group":
      return context.groups[body.params.group_id]?.spawned === true
        ? null
        : "not_spawned_by_commander";
    case "set_objective": {
      const exists = context.world.objectives.some(
        (objective) => objective.id === body.params.objective_id,
      );
      if (body.params.action === "create") return exists ? "objective_exists" : null;
      return exists ? null : "unknown_objective";
    }
    default:
      return null;
  }
};

export interface PlannedOrder {
  readonly draft: OrderDraft;
  readonly rejection: Rejection | null;
}

/**
 * Checks a decider's orders in the order given. One order per group per
 * decision, and never more orders than one reply can carry.
 */
export const planOrders = (
  context: PlannerContext,
  drafts: ReadonlyArray<OrderDraft>,
): ReadonlyArray<PlannedOrder> => {
  const seenGroups = new Set<string>();
  let spawns = 0;
  let accepted = 0;
  return drafts.map((draft) => {
    const reject = (rejection: Rejection): PlannedOrder => ({ draft, rejection });
    if (accepted >= MAX_COMMANDS_PER_REPLY) return reject("too_many_orders");
    const groupId = groupIdOf(draft.body);
    if (groupId !== null && seenGroups.has(groupId)) return reject("duplicate_group_order");
    const rejection = checkOrder(context, draft.body, spawns);
    if (rejection !== null) return reject(rejection);
    if (groupId !== null) seenGroups.add(groupId);
    if (draft.body.type === "spawn_group") spawns += 1;
    accepted += 1;
    return { draft, rejection: null };
  });
};
