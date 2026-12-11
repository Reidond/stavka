import type { GroupState, KnownEnemy, ObjectiveState, Vector3 } from "@stavka/protocol";

import type { Tactical, World } from "../session/model";
import { distance } from "../session/world";

/**
 * How the Commander reads strength under fire (`PRODUCT.md` section 5.3).
 * The addon reports one contact per enemy soldier a squad perceives
 * (`estimated_count` 1, section 8), so known enemy strength is a count of
 * contacts; an enemy nobody has seen is not in it.
 */

/** At or below this share of its full strength a squad is not sent into an assault. */
export const WEAK_SHARE = 0.5;
/**
 * Known enemies this close to an objective defend it; this close to a held
 * objective they threaten it; this close to a squad it is in contact.
 */
export const DEFENDED_RADIUS_METERS = 300;
/** What is known of an objective's defenders is forgotten after this long without one in sight. */
export const DEFENDERS_MEMORY_MS = 600_000;

export const isWeak = (group: Pick<GroupState, "strength">): boolean =>
  group.strength.max > 0 && group.strength.current <= group.strength.max * WEAK_SHARE;

/** Enemy soldiers among the contacts within `radius` of `position`. */
export const enemiesNear = (
  contacts: ReadonlyArray<KnownEnemy>,
  position: Vector3,
  radius: number,
): number =>
  contacts.reduce(
    (sum, contact) =>
      distance(contact.last_known_position, position) <= radius
        ? sum + Math.max(1, contact.estimated_count)
        : sum,
    0,
  );

export type Defended = NonNullable<Tactical["defended"]>;

/**
 * What is remembered of each objective the faction does not hold: the most
 * enemies seen at once within `DEFENDED_RADIUS_METERS` of it, and when one was
 * last in sight. Contacts expire once nobody sees them, so a squad that
 * withdraws would otherwise find every defended base empty again. The count
 * is the largest seen, not the living: a contact killed leaves the list, and
 * the base is not weaker for it until nobody has seen a defender there for
 * `DEFENDERS_MEMORY_MS`. A held objective has no entry.
 */
export const rememberDefenders = (
  previous: Defended | undefined,
  world: World,
  nowMs: number,
): Defended => {
  const next: Record<string, Defended[string]> = {};
  for (const objective of world.objectives) {
    if (objective.status === "friendly") continue;
    const seen = enemiesNear(world.contacts, objective.position, DEFENDED_RADIUS_METERS);
    const known = previous?.[objective.id];
    const fresh = known !== undefined && nowMs - known.at_ms < DEFENDERS_MEMORY_MS;
    if (seen > 0) {
      next[objective.id] = { count: Math.max(seen, fresh ? known.count : 0), at_ms: nowMs };
    } else if (fresh) {
      next[objective.id] = known;
    }
  }
  return next;
};

/** The defenders the rules and the general count for an objective: remembered, or in sight now. */
export const defendersOf = (
  objective: Pick<ObjectiveState, "id" | "position" | "status">,
  world: World,
  defended: Defended | undefined,
): number => {
  if (objective.status === "friendly") return 0;
  return Math.max(
    defended?.[objective.id]?.count ?? 0,
    enemiesNear(world.contacts, objective.position, DEFENDED_RADIUS_METERS),
  );
};

/**
 * An attack that stalled (`brain/orders.ts` `ATTACK_STALL_MS`) is evidence of
 * defenders nobody counted: the squads that stood at the objective could not
 * outnumber them in its capture area. The objective is remembered as held by
 * at least as many as those squads were, so the rules mass more before they
 * try again.
 */
export const raiseDefenders = (
  defended: Defended | undefined,
  objectiveId: string,
  atLeast: number,
  nowMs: number,
): Defended => ({
  ...defended,
  [objectiveId]: {
    count: Math.max(defended?.[objectiveId]?.count ?? 0, Math.round(atLeast)),
    at_ms: nowMs,
  },
});
