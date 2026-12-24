import { type GroupState, MAX_COMMANDS_PER_REPLY } from "@stavka/protocol";

import { groupIdOf, type OrderDraft, type Tactical, type World } from "../session/model";
import { type CurrentOrder, heldObjectives } from "./orders";
import { checkOrder, type PlannerContext } from "./planner";
import { RETIRE_AGAIN_MS, retirement, spentSquad, THREAT_RANGE_METERS } from "./rules";
import { onItsWay } from "./standstill";

export interface ReplacementInput {
  readonly world: World;
  readonly tactical: Pick<Tactical, "groups" | "retired_at_ms">;
  /** The order each group holds now, by group id. */
  readonly current: Readonly<Record<string, CurrentOrder>>;
  readonly nowMs: number;
}

/**
 * The squad that goes when the general raises one with the cap reached: the
 * spent squad the rules would retire (`spentSquad`), but never one that
 * attacks or is on its way somewhere (`onItsWay`), and none of `named`, the
 * squads the general's own answer gives an order. None at all for
 * `RETIRE_AGAIN_MS` after the game refused to remove one: the general is called
 * about every order that failed, so another offered at its next look would be a
 * paid call within the minute, for as long as players stay near its squads. The
 * rules try the next squad at once, which costs nothing.
 */
export const squadToReplace = (
  { world, tactical, current, nowMs }: ReplacementInput,
  named: ReadonlySet<string> = new Set(),
): GroupState | undefined =>
  world.resources === null ||
  world.groups.length !== world.resources.max_active_units ||
  Object.values(tactical.groups).some(
    ({ despawn_refused_at_ms: atMs }) => atMs !== undefined && nowMs - atMs < RETIRE_AGAIN_MS,
  )
    ? undefined
    : spentSquad(
        {
          world,
          groups: tactical.groups,
          current,
          nowMs,
          threatRangeMeters: THREAT_RANGE_METERS,
          retiredAtMs: tactical.retired_at_ms,
        },
        heldObjectives(world.objectives),
        (group) =>
          !named.has(group.id) &&
          group.status !== "engaged" &&
          (current[group.id]?.type ?? "defend_group") === "defend_group" &&
          !onItsWay(group, tactical.groups[group.id]?.stood, current[group.id], nowMs),
      );

/**
 * The general's orders with the retirement that makes room for its first
 * reinforcement put before it. One at most, and only when that reinforcement
 * is then accepted (with another on its way it is not: that one takes the
 * place) and one reply can carry both.
 */
export const withRoom = (
  context: PlannerContext,
  tactical: ReplacementInput["tactical"],
  drafts: ReadonlyArray<OrderDraft>,
): ReadonlyArray<OrderDraft> => {
  const at = drafts.findIndex(
    ({ body }) => body.type === "spawn_group" && checkOrder(context, body, 0, 1) === null,
  );
  if (at < 0 || at + 2 > MAX_COMMANDS_PER_REPLY) return drafts;
  const named = new Set(drafts.flatMap(({ body }) => groupIdOf(body) ?? []));
  const squad = squadToReplace({ ...context, tactical }, named);
  return squad === undefined
    ? drafts
    : [...drafts.slice(0, at), retirement(squad), ...drafts.slice(at)];
};
