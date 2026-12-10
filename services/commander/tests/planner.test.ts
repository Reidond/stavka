import { describe, expect, it } from "vitest";

import { checkOrder, planOrders, type PlannerContext } from "../src/brain/planner";
import { type CommandBody, newGroupMemory, type OrderDraft } from "../src/session/model";
import { indexMap } from "../src/session/world";
import { group, mapBody, objective } from "../eval/support/bodies";

const context = (overrides: Partial<PlannerContext> = {}): PlannerContext => ({
  faction: "USSR",
  world: {
    mission: null,
    resources: {
      manpower: 12,
      vehicle_pool: 0,
      reinforcement_cooldown_seconds: 0,
      max_active_units: 3,
    },
    groups: [
      group("g-a", [500, 20, 500]),
      group("g-new", [500, 20, 500], { status: "initializing" }),
    ],
    objectives: [objective("obj-hq", "HQ", [500, 20, 500], "friendly")],
    contacts: [],
  },
  map: indexMap(mapBody().briefing),
  groups: { "g-a": newGroupMemory(), "g-new": newGroupMemory() },
  pendingSpawns: 0,
  ...overrides,
});

const move = (groupId: string, x: number, z: number): CommandBody => ({
  type: "move_group",
  params: { group_id: groupId, destination: [x, 20, z] },
});
const spawn = (
  params: Partial<{ template: string; faction: string; target_objective: string }> = {},
): CommandBody => ({
  type: "spawn_group",
  params: { template: "infantry_squad", position: [500, 20, 500], ...params },
});
const draft = (body: CommandBody): OrderDraft => ({ body, intent: "test", objective_id: null });

describe("planner", () => {
  it("accepts an order for a controllable group inside the map", () => {
    expect(checkOrder(context(), move("g-a", 1000, 1000))).toBeNull();
  });

  it("rejects groups that do not exist, are lost or are still spawning", () => {
    expect(checkOrder(context(), move("g-x", 1000, 1000))).toBe("unknown_group");
    expect(checkOrder(context(), move("g-new", 1000, 1000))).toBe("group_initializing");
    const lost = context({ groups: { "g-a": { ...newGroupMemory(), uncontrollable: true } } });
    expect(checkOrder(lost, move("g-a", 1000, 1000))).toBe("group_not_controllable");
  });

  it("rejects positions that are not finite, outside the map or not traversable", () => {
    expect(checkOrder(context(), move("g-a", Number.NaN, 10))).toBe("invalid_command");
    expect(checkOrder(context(), move("g-a", 2_000_000, 10))).toBe("invalid_command");
    expect(checkOrder(context(), move("g-a", -5, 10))).toBe("position_outside_map");
    expect(checkOrder(context(), move("g-a", 4001, 10))).toBe("position_outside_map");
    expect(checkOrder(context(), move("g-a", 3700, 3700))).toBe("position_not_traversable");
    // Without a map only the protocol's coordinate bounds apply.
    expect(checkOrder(context({ map: null }), move("g-a", 9000, 9000))).toBeNull();
  });

  it("lets a spawn through only inside the manpower reserve and the group cap", () => {
    expect(checkOrder(context(), spawn())).toBeNull();
    expect(checkOrder(context({ pendingSpawns: 1 }), spawn())).toBe("group_cap");
    const roomy = (manpower: number, cooldown = 0) => {
      const base = context();
      return {
        ...base,
        world: {
          ...base.world,
          resources: {
            manpower,
            vehicle_pool: 0,
            reinforcement_cooldown_seconds: cooldown,
            max_active_units: 12,
          },
        },
      };
    };
    expect(checkOrder(roomy(5), spawn())).toBe("manpower_reserve");
    expect(checkOrder({ ...roomy(11), pendingSpawns: 1 }, spawn())).toBe("manpower_reserve");
    expect(checkOrder(roomy(48, 20), spawn())).toBe("reinforcement_cooldown");
    expect(checkOrder(context(), spawn({ template: "tank_platoon" }))).toBe("template_not_allowed");
    expect(checkOrder(context(), spawn({ faction: "US" }))).toBe("faction_not_allowed");
    expect(checkOrder(context(), spawn({ target_objective: "obj-x" }))).toBe(
      "unknown_target_objective",
    );
  });

  it("only despawns groups this Commander spawned", () => {
    const body: CommandBody = { type: "despawn_group", params: { group_id: "g-a" } };
    expect(checkOrder(context(), body)).toBe("not_spawned_by_commander");
    const own = context({ groups: { "g-a": { ...newGroupMemory(), spawned: true } } });
    expect(checkOrder(own, body)).toBeNull();
  });

  it("checks objectives named by set_objective", () => {
    expect(
      checkOrder(context(), {
        type: "set_objective",
        params: { objective_id: "obj-hq", action: "create", position: [1, 0, 1] },
      }),
    ).toBe("objective_exists");
    expect(
      checkOrder(context(), {
        type: "set_objective",
        params: { objective_id: "obj-x", action: "remove" },
      }),
    ).toBe("unknown_objective");
  });

  it("plans a batch: one order per group, spawns counted, never more than 64", () => {
    const planned = planOrders(context(), [
      draft(move("g-a", 1000, 1000)),
      draft(move("g-a", 1200, 1200)),
      draft(spawn()),
      draft(spawn()),
    ]);
    expect(planned.map((order) => order.rejection)).toEqual([
      null,
      "duplicate_group_order",
      null,
      "group_cap",
    ]);
    const crowd = Array.from({ length: 70 }, (_, index) => group(`g-${index}`, [500, 20, 500]));
    const many = planOrders(
      context({ world: { ...context().world, groups: crowd }, groups: {} }),
      crowd.map((member) => draft(move(member.id, 1000, 1000))),
    );
    expect(many.filter((order) => order.rejection === null)).toHaveLength(64);
    expect(many.slice(64).every((order) => order.rejection === "too_many_orders")).toBe(true);
  });
});
