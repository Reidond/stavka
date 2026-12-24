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
/**
 * An accepted attack or sweep whose squad has stood within
 * `STALL_RADIUS_METERS` of the objective it names this long, with no capture
 * running there all that time, has stalled: the squad is fighting for the
 * base and not taking it. The addon keeps such an order to its own 900 s deadline
 * (`StavkaGroups.Assign`); the Commander ends it here as `attack_stalled`, so
 * the rules and the general decide again (`PRODUCT.md` section 5.3).
 */
export const ATTACK_STALL_MS = 300_000;
export const STALL_RADIUS_METERS = 300;
/** The reason the Commander gives an attack it ended as stalled. */
export const ATTACK_STALLED = "attack_stalled";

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
    case "select_hq_task":
      return null;
  }
};

const radiusOf = (body: CommandBody): number | null =>
  body.type === "defend_group" || body.type === "patrol_group"
    ? (body.params.radius ?? null)
    : null;

/**
 * What the general, a sergeant and the debrief are told of who holds an
 * objective. The game reads `neutral` for a base out of the faction's radio
 * range, whoever holds it, and says with it that the base cannot be taken now
 * (`mods/Stavka/README.md`): its holder is not known. A `neutral` base that can
 * be taken has none.
 */
export const shownStatus = (
  objective: Pick<ObjectiveState, "status" | "capturable">,
): ObjectiveState["status"] | "unknown" =>
  objective.status === "neutral" && !canBeTaken(objective) ? "unknown" : objective.status;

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

/**
 * The objectives the faction holds: the `friendly` ones, and its own bases
 * with an enemy near. The addon writes `contested` over the owner's status
 * while an enemy of the owner is within the base's area, and says `capturable`
 * only on a base the faction does not hold, so a contested base without the
 * key is the faction's own. That reading needs an addon that reports the key,
 * which shows by any objective carrying it (an enemy headquarters always
 * does). With one that never does, a contested base may as well be the
 * enemy's with the faction's squads in it, and is not counted.
 */
export const heldObjectives = (
  objectives: ReadonlyArray<ObjectiveState>,
): ReadonlyArray<ObjectiveState> => {
  const reported = objectives.some((objective) => objective.capturable !== undefined);
  return objectives.filter(
    (objective) =>
      objective.status === "friendly" ||
      (reported && objective.status === "contested" && objective.capturable === undefined),
  );
};

/** The campaign's capture area around a base (`m_iRadius` of its seizing component). */
export const CAPTURE_RADIUS_METERS = 50;

/**
 * The engine reports 0 or 1 while no seizing timer runs (an enemy base at 0,
 * a held one at 1, also when `contested`); anything in between is a capture
 * under way, by either side.
 */
export const captureRunning = (objective: Pick<ObjectiveState, "capture_progress">): boolean =>
  objective.capture_progress > 0 && objective.capture_progress < 1;

/**
 * Whether the group is taking a base now: it stands within
 * `STALL_RADIUS_METERS` of one of `notHeld`, the objectives the faction does
 * not hold, where a capture runs. The addon gives such a base progress only
 * while the faction's own soldiers are taking it. One that does not say
 * `capturable` may as well be the faction's own, and is left out.
 */
export const isTaking = (
  group: Pick<GroupState, "position">,
  notHeld: ReadonlyArray<ObjectiveState>,
): boolean =>
  notHeld.some(
    (objective) =>
      objective.capturable !== undefined &&
      captureRunning(objective) &&
      distance(group.position, objective.position) <= STALL_RADIUS_METERS,
  );

/**
 * Whether an accepted attack or sweep is held up at its objective now: its
 * squad stands within `STALL_RADIUS_METERS` of the objective it names, which
 * is not held and where no capture runs. An order that names no objective, or
 * whose squad or objective is gone, is not; neither is one whose squad is
 * still on its way. Held up for `ATTACK_STALL_MS` without a break, it has
 * stalled.
 */
export const isHeldUp = (
  command: Pick<CommandRecord, "status" | "objective_id" | "group_id"> & {
    readonly command: { readonly type: CommandType };
  },
  world: World,
): boolean => {
  if (command.status !== "accepted") return false;
  if (command.command.type !== "attack_group" && command.command.type !== "sweep_group") {
    return false;
  }
  if (command.objective_id === null || command.group_id === null) return false;
  const objective = world.objectives.find((candidate) => candidate.id === command.objective_id);
  const group = world.groups.find((candidate) => candidate.id === command.group_id);
  if (objective === undefined || group === undefined) return false;
  if (objective.status === "friendly" || captureRunning(objective)) return false;
  return distance(group.position, objective.position) <= STALL_RADIUS_METERS;
};

/**
 * Whether the order still has a point in the world as it is now: an attack on
 * an objective that is not held yet and can be taken, a sweep of one not held
 * yet, a defence or patrol of one that is held or fought over. A `contested` one
 * that says `capturable` is another owner's, with the faction's squads in it:
 * the base they defended has fallen. An order that names no objective, and a
 * plain move, cannot be judged this way and pass.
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
      return (
        objective.status === "friendly" ||
        (objective.status === "contested" && objective.capturable === undefined)
      );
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
