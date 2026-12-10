import { describe, expect, it } from "vitest";

import {
  type CurrentOrder,
  ORDER_STALE_MS,
  REISSUE_AFTER_MS,
  SAME_PLACE_METERS,
} from "../src/brain/orders";
import { checkOrder, planOrders, type PlannerContext } from "../src/brain/planner";
import { type CommandBody, newGroupMemory, type OrderDraft } from "../src/session/model";
import { indexMap } from "../src/session/world";
import { contact, group, mapBody, objective } from "../eval/support/bodies";

const NOW = 1_000_000;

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
  reserveManpower: 0,
  current: {},
  nowMs: NOW,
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
  });

  describe("without a stored map", () => {
    // Everything the snapshots place lies between (500, 500) and (1500, 800).
    const base = context();
    const unmapped = context({
      map: null,
      world: {
        ...base.world,
        objectives: [
          objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
          objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
        ],
        contacts: [contact("k-1", "g-a", [900, 20, 650])],
      },
    });

    it("accepts positions inside and up to 500 m around what the snapshots report", () => {
      expect(checkOrder(unmapped, move("g-a", 1500, 800))).toBeNull();
      expect(checkOrder(unmapped, move("g-a", 900, 650))).toBeNull();
      // A flank or a patrol just beyond the outermost objective.
      expect(checkOrder(unmapped, move("g-a", 2000, 1300))).toBeNull();
      expect(checkOrder(unmapped, move("g-a", 0, 0))).toBeNull();
      // Not traversable on the test map, but without a map the ground is unknown.
      expect(checkOrder(context({ map: null }), move("g-a", 700, 700))).toBeNull();
    });

    it("rejects positions the snapshots give no reason to believe in", () => {
      expect(checkOrder(unmapped, move("g-a", 9000, 9000))).toBe("position_outside_known_area");
      expect(checkOrder(unmapped, move("g-a", 2001, 800))).toBe("position_outside_known_area");
      expect(checkOrder(unmapped, move("g-a", 1500, 1301))).toBe("position_outside_known_area");
      // West or south of the world origin is outside any map.
      expect(checkOrder(unmapped, move("g-a", -1, 500))).toBe("position_outside_known_area");
      expect(checkOrder(unmapped, move("g-a", 500, -1))).toBe("position_outside_known_area");
      // Still the protocol's own bound first.
      expect(checkOrder(unmapped, move("g-a", 2_000_000, 10))).toBe("invalid_command");
    });

    it("checks every command that carries a position, and the whole batch", () => {
      const far = [9000, 20, 9000] as const;
      const bodies: ReadonlyArray<CommandBody> = [
        { type: "spawn_group", params: { template: "infantry_squad", position: far } },
        { type: "attack_group", params: { group_id: "g-a", destination: far } },
        { type: "sweep_group", params: { group_id: "g-a", destination: far } },
        { type: "defend_group", params: { group_id: "g-a", position: far } },
        { type: "patrol_group", params: { group_id: "g-a", position: far, radius: 100 } },
        {
          type: "set_objective",
          params: { objective_id: "obj-new", action: "create", position: far },
        },
      ];
      for (const body of bodies) {
        expect(checkOrder(unmapped, body)).toBe("position_outside_known_area");
      }
      const planned = planOrders(unmapped, [
        draft(move("g-a", 9000, 9000)),
        draft(move("g-a", 1500, 800)),
      ]);
      expect(planned.map((order) => order.rejection)).toEqual([
        "position_outside_known_area",
        null,
      ]);
    });

    it("sends nothing anywhere when the snapshots report no position at all", () => {
      const empty = context({
        map: null,
        world: { ...base.world, groups: [], objectives: [], contacts: [] },
        groups: {},
      });
      expect(checkOrder(empty, spawn())).toBe("position_outside_known_area");
    });

    it("uses the map again as soon as one is stored", () => {
      expect(checkOrder(context(), move("g-a", 3700, 3700))).toBe("position_not_traversable");
      expect(checkOrder(context(), move("g-a", 1000, 1000))).toBeNull();
    });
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

  it("holds every decider's spawn to the manpower reserve", () => {
    const withManpower = (manpower: number, pendingSpawns = 0) => {
      const base = context({ reserveManpower: 12, pendingSpawns });
      return {
        ...base,
        world: {
          ...base.world,
          resources: { ...base.world.resources!, manpower, max_active_units: 12 },
        },
      };
    };
    // Six for the squad and twelve left over.
    expect(checkOrder(withManpower(18), spawn())).toBeNull();
    expect(checkOrder(withManpower(17), spawn())).toBe("manpower_reserve");
    // A spawn already on its way has not been paid for yet in the snapshot.
    expect(checkOrder(withManpower(23, 1), spawn())).toBe("manpower_reserve");
    expect(checkOrder(withManpower(24, 1), spawn())).toBeNull();
    const batch = planOrders(withManpower(24), [draft(spawn()), draft(spawn()), draft(spawn())]);
    expect(batch.map((order) => order.rejection)).toEqual([null, null, "manpower_reserve"]);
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

  describe("an order the group is already carrying out", () => {
    const attack = (x: number, z: number): CommandBody => ({
      type: "attack_group",
      params: { group_id: "g-a", destination: [x, 20, z] },
    });
    const holding = (overrides: Partial<CurrentOrder> = {}): CurrentOrder => ({
      command_id: "c7-1",
      type: "attack_group",
      objective_id: "obj-farm",
      position: [1500, 20, 800],
      radius: null,
      at_ms: NOW - 30_000,
      state: "executing",
      ...overrides,
    });
    const engaged = (current: CurrentOrder, status: "engaged" | "idle" = "engaged") => {
      const base = context();
      return context({
        current: { "g-a": current },
        world: { ...base.world, groups: [group("g-a", [900, 20, 600], { status })] },
      });
    };
    const plan = (planner: PlannerContext, body: CommandBody) =>
      planOrders(planner, [draft(body)])[0]?.rejection ?? null;

    it("is not sent again", () => {
      expect(plan(engaged(holding()), attack(1500, 800))).toBe("already_ordered");
      // Queued or sent and not answered yet counts the same.
      expect(plan(engaged(holding({ state: "pending" }), "idle"), attack(1500, 800))).toBe(
        "already_ordered",
      );
      // The same place within a few metres is the same order.
      expect(plan(engaged(holding()), attack(1500 + SAME_PLACE_METERS, 800))).toBe(
        "already_ordered",
      );
    });

    it("never stands in the way of a change of target or of kind", () => {
      expect(plan(engaged(holding()), attack(1500 + SAME_PLACE_METERS + 1, 800))).toBeNull();
      expect(plan(engaged(holding()), attack(2500, 2500))).toBeNull();
      expect(plan(engaged(holding()), move("g-a", 1500, 800))).toBeNull();
      expect(
        plan(engaged(holding()), {
          type: "defend_group",
          params: { group_id: "g-a", position: [1500, 20, 800] },
        }),
      ).toBeNull();
      const patrol = (radius: number): CommandBody => ({
        type: "patrol_group",
        params: { group_id: "g-a", position: [1500, 20, 800], radius },
      });
      const patrolling = holding({ type: "patrol_group", radius: 120 });
      expect(plan(engaged(patrolling), patrol(120))).toBe("already_ordered");
      expect(plan(engaged(patrolling), patrol(300))).toBeNull();
    });

    it("may be given again once it can no longer be under way", () => {
      const idleFor = (ageMs: number) => engaged(holding({ at_ms: NOW - ageMs }), "idle");
      expect(plan(idleFor(REISSUE_AFTER_MS - 1), attack(1500, 800))).toBe("already_ordered");
      expect(plan(idleFor(REISSUE_AFTER_MS), attack(1500, 800))).toBeNull();
      const old = engaged(holding({ at_ms: NOW - ORDER_STALE_MS }));
      expect(plan(old, attack(1500, 800))).toBeNull();
    });

    it("is another group's business only for that group", () => {
      const base = context();
      const other = context({
        current: { "g-b": holding() },
        world: {
          ...base.world,
          groups: [group("g-a", [900, 20, 600]), group("g-b", [900, 20, 600])],
        },
      });
      expect(plan(other, attack(1500, 800))).toBeNull();
    });
  });
});

describe("an attack on an objective that cannot be taken now", () => {
  const attack = (x: number, z: number): CommandBody => ({
    type: "attack_group",
    params: { group_id: "g-a", destination: [x, 20, z] },
  });
  const withTown = (capturable: boolean | undefined, status: "enemy" | "friendly" = "enemy") => {
    const base = context();
    return context({
      world: {
        ...base.world,
        objectives: [
          ...base.world.objectives,
          {
            ...objective("obj-town", "Town", [1500, 20, 1500], status),
            ...(capturable === undefined ? {} : { capturable }),
          },
        ],
      },
    });
  };
  const named = (body: CommandBody): OrderDraft => ({
    body,
    intent: "test",
    objective_id: "obj-town",
  });
  const rejections = (planner: PlannerContext, drafts: ReadonlyArray<OrderDraft>) =>
    planOrders(planner, drafts).map((planned) => planned.rejection);

  it("is rejected as objective_not_capturable, by name or by place", () => {
    expect(rejections(withTown(false), [named(attack(1500, 1500))])).toEqual([
      "objective_not_capturable",
    ]);
    // No objective named: the destination lies in the base's 50 m capture area.
    expect(rejections(withTown(false), [draft(attack(1530, 1500))])).toEqual([
      "objective_not_capturable",
    ]);
    expect(rejections(withTown(false), [draft(attack(1600, 1500))])).toEqual([null]);
  });

  it("passes when the objective can be taken, or does not say", () => {
    expect(rejections(withTown(true), [named(attack(1500, 1500))])).toEqual([null]);
    expect(rejections(withTown(undefined), [named(attack(1500, 1500))])).toEqual([null]);
  });

  it("leaves every other kind of order alone", () => {
    const sweep: CommandBody = {
      type: "sweep_group",
      params: { group_id: "g-a", destination: [1500, 20, 1500] },
    };
    expect(rejections(withTown(false), [named(sweep)])).toEqual([null]);
    expect(rejections(withTown(false), [named(move("g-a", 1500, 1500))])).toEqual([null]);
  });
});
