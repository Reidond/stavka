import type { CommandType, GroupState, ObjectiveState, Vector3 } from "@stavka/protocol";

import { type CommandBody, type CommandRecord, groupIdOf, type World } from "../session/model";
import { distance } from "../session/world";

/**
 * The order a group holds now: its newest command that is queued, sent or
 * accepted. A command that completed, failed or was dropped is not one.
 */
export interface CurrentOrder {
  readonly command_id: string;
  readonly type: CommandType;
  readonly objective_id: string | null;
  /** Where it sends the group; `null` when the command names no place. */
  readonly position: Vector3 | null;
  readonly radius: number | null;
  /** When it was queued. */
  readonly at_ms: number;
  /** `pending` has no receipt yet; `executing` was accepted by the addon. */
  readonly state: "pending" | "executing";
}

/** An order whose group has sat idle this long after it is not being carried out. */
export const REISSUE_AFTER_MS = 120_000;
/**
 * The addon gives up on a move, attack or sweep after 900 seconds
 * (`StavkaGroups.Assign`). A minute later, an order of those kinds that is
 * still open here is one whose end was never reported.
 */
export const ORDER_STALE_MS = 960_000;
/**
 * The rule commander leaves an order that names no objective (a sergeant's
 * reaction, a general's order to a bare position) alone for this long, then
 * takes the group back.
 */
export const UNANCHORED_ORDER_KEEP_MS = 300_000;
/** Two orders of one kind this close together send the group to the same place. */
export const SAME_PLACE_METERS = 25;

export const positionOf = (body: CommandBody): Vector3 | null => {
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

const radiusOf = (body: CommandBody): number | null =>
  body.type === "defend_group" || body.type === "patrol_group"
    ? (body.params.radius ?? null)
    : null;

/** Every group's current order, from the session's open commands. */
export const currentOrders = (
  open: ReadonlyArray<CommandRecord>,
): Readonly<Record<string, CurrentOrder>> => {
  const newest = new Map<string, CommandRecord>();
  for (const command of open) {
    if (command.group_id === null) continue;
    if (command.status !== "queued" && command.status !== "sent" && command.status !== "accepted") {
      continue;
    }
    const known = newest.get(command.group_id);
    if (known === undefined || command.seq > known.seq) newest.set(command.group_id, command);
  }
  const orders: Record<string, CurrentOrder> = {};
  for (const [groupId, command] of newest) {
    const { command_id: _id, ...body } = command.command;
    orders[groupId] = {
      command_id: command.command_id,
      type: command.command.type,
      objective_id: command.objective_id,
      position: positionOf(body as CommandBody),
      radius: radiusOf(body as CommandBody),
      at_ms: command.created_at_ms,
      state: command.status === "accepted" ? "executing" : "pending",
    };
  }
  return orders;
};

const MOVEMENT: ReadonlySet<CommandType> = new Set(["move_group", "attack_group", "sweep_group"]);

/**
 * A current order is fresh while its group can still be carrying it out: the
 * group is not sitting idle two minutes after it, and a move, attack or sweep
 * is younger than the addon's own deadline for it.
 */
export const isFresh = (
  order: CurrentOrder,
  group: Pick<GroupState, "status">,
  nowMs: number,
): boolean => {
  const age = nowMs - order.at_ms;
  if (group.status === "idle" && age >= REISSUE_AFTER_MS) return false;
  return !(MOVEMENT.has(order.type) && age >= ORDER_STALE_MS);
};

/**
 * Whether the faction can take the objective now. Only an objective that says
 * `capturable: false` cannot; one that does not say is treated as takeable,
 * which is how every objective was treated before the field existed.
 */
export const canBeTaken = (objective: Pick<ObjectiveState, "capturable">): boolean =>
  objective.capturable !== false;

/** The campaign's capture area around a base (`m_iRadius` of its seizing component). */
export const CAPTURE_RADIUS_METERS = 50;

/**
 * Whether the order still has a point in the world as it is now: an attack on
 * an objective that is not held yet and can be taken, a sweep of one not held
 * yet, a defence or patrol of one that is held or fought over. An order that
 * names no objective, and a plain move, cannot be judged this way and pass.
 */
export const stillMakesSense = (order: CurrentOrder, world: World): boolean => {
  if (order.objective_id === null) return true;
  const objective = world.objectives.find((candidate) => candidate.id === order.objective_id);
  if (objective === undefined) return false;
  switch (order.type) {
    case "attack_group":
      return objective.status !== "friendly" && canBeTaken(objective);
    case "sweep_group":
      return objective.status !== "friendly";
    case "defend_group":
    case "patrol_group":
      return objective.status === "friendly" || objective.status === "contested";
    default:
      return true;
  }
};

/**
 * Whether a proposed order would change nothing: the same kind of order, for
 * the group that holds `order`, to the same place. Sending it would only make
 * the addon fail the running one as `superseded` and start again.
 */
export const sameEffect = (body: CommandBody, order: CurrentOrder): boolean => {
  if (groupIdOf(body) === null || body.type !== order.type) return false;
  const position = positionOf(body);
  if (position === null || order.position === null) return false;
  if (distance(position, order.position) > SAME_PLACE_METERS) return false;
  if (body.type === "patrol_group") return body.params.radius === order.radius;
  return true;
};
