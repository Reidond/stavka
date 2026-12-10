import { canonicalJson } from "@stavka/inference-api";
import type { Doctrine } from "@stavka/protocol";

import type { Tactical, World } from "../session/model";
import type { CurrentOrder } from "./orders";
import { SPAWN_COST } from "./planner";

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
  /**
   * Counts what must be answered by a call whatever the world looks like: a
   * grant, a mode change, a reconnect, an order that failed or was rejected.
   */
  readonly recalls: number;
}

/** At or below this share of its full strength a squad is no longer the squad the general ordered. */
const WEAK_SHARE = 0.5;

const byId = <A extends { readonly id: string }>(left: A, right: A): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * The facts a decision depends on, in a fixed order:
 *
 * - per objective: status (which carries ownership), whether it can be taken
 *   now, and whether a capture is running (not how far it is);
 * - per group: whether it can be ordered, whether it is at or below half
 *   strength, and its order state: `ordered <kind> <objective>`, `failed`
 *   (its last order ended in a failure or was dropped) or `idle`; a group
 *   that is gone is no longer in the list;
 * - which contacts are known (their ids), not where they are or how old;
 * - manpower as two thresholds: at or above the reserve, and whether a squad
 *   can be afforded and spawned now;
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
        // The engine reports 0 or 1 while no capture timer runs (an enemy
        // base at 0, a held one at 1, also when `contested`); anything in
        // between is a capture under way, by either side.
        capture_running: objective.capture_progress > 0 && objective.capture_progress < 1,
      }))
      .sort(byId),
    groups: world.groups
      .map((group) => {
        const memory = tactical.groups[group.id];
        const order = input.current[group.id];
        return {
          id: group.id,
          controllable: memory?.uncontrollable !== true && group.status !== "initializing",
          weak:
            group.strength.max > 0 && group.strength.current <= group.strength.max * WEAK_SHARE,
          order:
            order !== undefined
              ? `ordered ${order.type}${order.objective_id === null ? "" : ` ${order.objective_id}`}`
              : memory?.assignment != null && !memory.assignment.active
                ? "failed"
                : "idle",
        };
      })
      .sort(byId),
    contacts: world.contacts.map((contact) => contact.id).sort(),
    manpower:
      resources === null
        ? null
        : {
            at_reserve: resources.manpower >= input.reserveManpower,
            can_reinforce:
              resources.manpower - SPAWN_COST >= input.reserveManpower &&
              world.groups.length < resources.max_active_units &&
              resources.reinforcement_cooldown_seconds === 0,
          },
  };
};

/** The facts as one stable string: equal strings, nothing new to decide on. */
export const situationDigest = (input: DigestInput): string =>
  canonicalJson(situationFacts(input));
