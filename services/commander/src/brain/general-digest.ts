import { canonicalJson } from "@stavka/inference-api";
import type { Doctrine } from "@stavka/protocol";

import type { Tactical, World } from "../session/model";
import { distance } from "../session/world";
import { captureRunning, type CurrentOrder } from "./orders";
import { SPAWN_COST } from "./planner";
import { squadToReplace } from "./replacement";
import { standsStillMs } from "./standstill";
import { DEFENDED_RADIUS_METERS, defendersOf, isWeak } from "./strength";

/**
 * What the general's timer compares between two looks. The general is called
 * on its interval only when this differs from what its last applied decision
 * was given (`PRODUCT.md` section 5.3); everything left out is noise that one
 * more model call would answer the same way.
 */
export interface DigestInput {
  readonly world: World;
  readonly tactical: Tactical;
  readonly doctrine: Doctrine;
  /** Every group's open order (`currentOrders`). */
  readonly current: Readonly<Record<string, CurrentOrder>>;
  readonly reserveManpower: number;
  readonly nowMs: number;
  /**
   * Counts what must be answered by a call whatever the world looks like: a
   * grant, a mode change, a reconnect, an order that failed or was rejected.
   */
  readonly recalls: number;
}

/**
 * Known enemy soldiers as a band: none, a few, about a squad, more. Under fire
 * contacts appear and expire every few seconds, one per soldier seen
 * (`PRODUCT.md` section 8); only a change of band is news for the general.
 */
const enemyBand = (count: number): string =>
  count === 0 ? "none" : count <= 4 ? "1-4" : count <= 11 ? "5-11" : "12+";

const byId = <A extends { readonly id: string }>(left: A, right: A): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * The facts a decision depends on, in a fixed order:
 *
 * - per objective: status (which carries ownership), whether it can be taken
 *   now, and whether a capture is running (not how far it is);
 * - per group: whether it can be ordered, whether it is at or below half
 *   strength, and its order state: `ordered <kind> <objective>`, `failed`
 *   (its last order ended in a failure or was dropped) or `idle`, and whether
 *   it stands still short of where that order sends it (`brain/standstill.ts`);
 *   a group that is gone is no longer in the list;
 * - of the contacts, which groups have one within 300 m, which objectives
 *   have known defenders (remembered, `brain/strength.ts`), and the band of
 *   known enemy soldiers in all (`enemyBand`); not their ids, where they are
 *   or how old;
 * - manpower as two thresholds: at or above the reserve, and whether a squad
 *   can be afforded and spawned now, also in the place of a spent one;
 * - doctrine, and the count of recalls.
 *
 * Positions, elapsed time, capture progress, contact ages, player count and
 * the general's own notes are not in it.
 */
export const situationFacts = (input: DigestInput) => {
  const { world, tactical } = input;
  const resources = world.resources;
  return {
    doctrine: input.doctrine,
    recalls: input.recalls,
    objectives: world.objectives
      .map((objective) => ({
        id: objective.id,
        status: objective.status,
        can_take_now: objective.capturable ?? null,
        capture_running: captureRunning(objective),
        defended: defendersOf(objective, world, tactical.defended) > 0,
      }))
      .sort(byId),
    groups: world.groups
      .map((group) => {
        const memory = tactical.groups[group.id];
        const order = input.current[group.id];
        return {
          id: group.id,
          controllable: memory?.uncontrollable !== true && group.status !== "initializing",
          weak: isWeak(group),
          in_contact: world.contacts.some(
            (contact) =>
              distance(contact.last_known_position, group.position) <= DEFENDED_RADIUS_METERS,
          ),
          order:
            order !== undefined
              ? `ordered ${order.type}${order.objective_id === null ? "" : ` ${order.objective_id}`}`
              : memory?.assignment != null && !memory.assignment.active
                ? "failed"
                : "idle",
          stands_still: standsStillMs(group, memory?.stood, order, input.nowMs) !== null,
        };
      })
      .sort(byId),
    known_enemies: enemyBand(
      world.contacts.reduce((sum, contact) => sum + Math.max(1, contact.estimated_count), 0),
    ),
    manpower:
      resources === null
        ? null
        : {
            at_reserve: resources.manpower >= input.reserveManpower,
            can_reinforce:
              resources.manpower - SPAWN_COST >= input.reserveManpower &&
              (world.groups.length < resources.max_active_units ||
                squadToReplace(input) !== undefined) &&
              resources.reinforcement_cooldown_seconds === 0,
          },
  };
};

/** The facts as one stable string: equal strings, nothing new to decide on. */
export const situationDigest = (input: DigestInput): string => canonicalJson(situationFacts(input));
