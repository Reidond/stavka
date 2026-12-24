import { Command, MAX_COMMANDS_PER_REPLY } from "@stavka/protocol";
import { Schema } from "effect";

import {
  type CommandBody,
  groupIdOf,
  type GroupMemory,
  type OrderDraft,
  type World,
} from "../session/model";
import { checkPosition, distance, type MapIndex } from "../session/world";
import {
  canBeTaken,
  CAPTURE_RADIUS_METERS,
  type CurrentOrder,
  heldObjectives,
  isFresh,
  positionOf,
  sameEffect,
} from "./orders";
import { DEFENDED_RADIUS_METERS, type Defended, defendersOf, isWeak } from "./strength";

/** Each spawned squad costs six manpower (`StavkaGroups.Spawn`). */
export const SPAWN_COST = 6;
/**
 * A reinforcement appears on ground the faction holds: no farther than this
 * from a held objective (`heldObjectives`: a base under attack is still one).
 * The addon puts a squad wherever it is asked to, so without this a decider
 * could raise one inside an enemy base.
 */
export const SPAWN_AT_HELD_METERS = DEFENDED_RADIUS_METERS;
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
  | "spawn_not_at_held_objective"
  | "objective_not_capturable"
  | "group_too_weak"
  | "manpower_reserve"
  | "group_cap"
  | "reinforcement_cooldown"
  | "no_resources_reported"
  | "not_spawned_by_commander"
  | "unknown_objective"
  | "objective_exists"
  | "duplicate_group_order"
  | "already_ordered"
  | "too_many_orders";

export interface PlannerContext {
  readonly faction: string;
  readonly world: World;
  readonly map: MapIndex | null;
  readonly groups: Readonly<Record<string, GroupMemory>>;
  /** Spawn commands already queued or sent whose group has not appeared yet. */
  readonly pendingSpawns: number;
  /** Manpower no spawn may take the faction below, whoever orders it. */
  readonly reserveManpower: number;
  /** The order each group holds now, by group id: the newest, also one that has not left yet. */
  readonly current: Readonly<Record<string, CurrentOrder>>;
  /** The order each group was last sent: the one it carries out while a newer one waits to leave. */
  readonly running: Readonly<Record<string, CurrentOrder>>;
  readonly nowMs: number;
  /** What is remembered of each objective's defenders (`brain/strength.ts`). */
  readonly defended?: Defended;
}

const isCommand = Schema.is(Command);

export const checkGroup = (context: PlannerContext, groupId: string): Rejection | null => {
  const group = context.world.groups.find((candidate) => candidate.id === groupId);
  if (group === undefined) return "unknown_group";
  if (context.groups[groupId]?.uncontrollable === true) return "group_not_controllable";
  if (group.status === "initializing") return "group_initializing";
  return null;
};

/**
 * Every check of `PRODUCT.md` section 5.3 for one order. `spawnsBefore` is the
 * number of spawns accepted earlier in the same batch, `leaving` the number of
 * squads sent away earlier in it: the game carries the orders out in turn.
 */
export const checkOrder = (
  context: PlannerContext,
  body: CommandBody,
  spawnsBefore = 0,
  leaving = 0,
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
      if (
        !heldObjectives(context.world.objectives).some(
          (objective) => distance(objective.position, params.position) <= SPAWN_AT_HELD_METERS,
        )
      ) {
        return "spawn_not_at_held_objective";
      }
      const resources = context.world.resources;
      if (resources === null) return "no_resources_reported";
      const pending = context.pendingSpawns + spawnsBefore;
      if (resources.reinforcement_cooldown_seconds > 0) return "reinforcement_cooldown";
      if (context.world.groups.length - leaving + pending >= resources.max_active_units) {
        return "group_cap";
      }
      if (resources.manpower - SPAWN_COST * (pending + 1) < context.reserveManpower) {
        return "manpower_reserve";
      }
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

/**
 * An attack on an objective the faction cannot take now is refused: the squad
 * would stand in the base for nothing. So is an attack by a squad at or below
 * half strength on an objective with known defenders (`group_too_weak`): it
 * would be lost for nothing (`PRODUCT.md` section 5.3). The objective is the
 * one the order names, or the one whose capture area holds the destination.
 * A sweep into a capture area is an attack here: the addon ends both the same
 * way, when the base is held. A sweep anywhere else (a sergeant's flank) is
 * not, whatever objective its group is working on.
 *
 * A weak squad may not go among a base's known defenders either: they are
 * counted as far as `DEFENDED_RADIUS_METERS` from it, and a sergeant's press
 * or flank goes for one of them, not for the base.
 */
export const checkAttack = (
  context: PlannerContext,
  body: CommandBody,
  objectiveId: string | null,
): Rejection | null => {
  if (body.type !== "attack_group" && body.type !== "sweep_group") return null;
  const { destination } = body.params;
  const objective = context.world.objectives.find((candidate) =>
    objectiveId === null || body.type === "sweep_group"
      ? distance(candidate.position, destination) <= CAPTURE_RADIUS_METERS
      : candidate.id === objectiveId,
  );
  const attacked = objective?.status === "friendly" ? undefined : objective;
  if (attacked !== undefined && !canBeTaken(attacked)) return "objective_not_capturable";
  const group = context.world.groups.find((candidate) => candidate.id === body.params.group_id);
  if (group === undefined || !isWeak(group)) return null;
  const held = heldObjectives(context.world.objectives);
  const amongDefenders = context.world.objectives.some(
    (candidate) =>
      (candidate === attacked ||
        (!held.includes(candidate) &&
          distance(candidate.position, destination) <= DEFENDED_RADIUS_METERS)) &&
      defendersOf(candidate, context.world, context.defended) > 0,
  );
  return amongDefenders ? "group_too_weak" : null;
};

export interface PlannedOrder {
  readonly draft: OrderDraft;
  readonly rejection: Rejection | null;
  /**
   * On `already_ordered`: the command that already does what the draft asks.
   * An order of the group that waits to leave after it is no longer wanted.
   */
  readonly keeps?: string;
}

/**
 * The command by which the group already holds this very order and can still
 * be carrying it out: its newest, or the one it was last sent while the newest
 * has not left. A change of kind or of place is a decision and is never this.
 */
const alreadyOrdered = (
  context: PlannerContext,
  groupId: string,
  body: CommandBody,
): string | null => {
  const group = context.world.groups.find((candidate) => candidate.id === groupId);
  if (group === undefined) return null;
  const same = [context.current[groupId], context.running[groupId]].find(
    (order) =>
      order !== undefined && isFresh(order, group, context.nowMs) && sameEffect(body, order),
  );
  return same?.command_id ?? null;
};

/**
 * Checks a decider's orders in the order given. One order per group per
 * decision, the first that stands, never more orders than one reply can carry,
 * and no order that repeats the one its group is already carrying out: the
 * addon would fail the running order as `superseded` and start the same one
 * again.
 */
export const planOrders = (
  context: PlannerContext,
  drafts: ReadonlyArray<OrderDraft>,
): ReadonlyArray<PlannedOrder> => {
  const seenGroups = new Set<string>();
  let spawns = 0;
  let leaving = 0;
  let accepted = 0;
  return drafts.map((draft) => {
    const reject = (rejection: Rejection): PlannedOrder => ({ draft, rejection });
    if (accepted >= MAX_COMMANDS_PER_REPLY) return reject("too_many_orders");
    const groupId = groupIdOf(draft.body);
    if (groupId !== null && seenGroups.has(groupId)) return reject("duplicate_group_order");
    const rejection =
      checkOrder(context, draft.body, spawns, leaving) ??
      checkAttack(context, draft.body, draft.objective_id);
    if (rejection !== null) return reject(rejection);
    if (groupId !== null) {
      // Also when the group goes on as it is: that is this decision's order for it.
      seenGroups.add(groupId);
      const keeps = alreadyOrdered(context, groupId, draft.body);
      if (keeps !== null) return { draft, rejection: "already_ordered", keeps };
    }
    if (draft.body.type === "spawn_group") spawns += 1;
    if (draft.body.type === "despawn_group") leaving += 1;
    accepted += 1;
    return { draft, rejection: null };
  });
};
