import { describe, expect, it } from "vitest";

import { type RuleInput, ruleOrders } from "../src/brain/rules";
import { newGroupMemory } from "../src/session/model";
import { contact, group, objective } from "../eval/support/bodies";

const input = (overrides: Partial<RuleInput> = {}): RuleInput => ({
  world: {
    mission: null,
    resources: {
      manpower: 48,
      vehicle_pool: 0,
      reinforcement_cooldown_seconds: 0,
      max_active_units: 12,
    },
    groups: [
      group("g-a", [520, 20, 520]),
      group("g-b", [600, 20, 450]),
      group("g-c", [480, 20, 600]),
    ],
    objectives: [
      objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
      objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
      objective("obj-town", "Town", [2500, 20, 2500], "enemy"),
    ],
    contacts: [],
  },
  groups: {},
  doctrine: "balanced",
  nowMs: 1_000_000,
  pendingSpawns: 0,
  reserveManpower: 12,
  threatRangeMeters: 600,
  ...overrides,
});

const summary = (drafts: ReturnType<typeof ruleOrders>) =>
  drafts.map((draft) =>
    draft.body.type === "spawn_group"
      ? "spawn"
      : `${draft.body.type} ${"group_id" in draft.body.params ? draft.body.params.group_id : ""} ${draft.objective_id}`,
  );

describe("rule commander", () => {
  it("garrisons what is held, attacks what is not and reinforces", () => {
    expect(summary(ruleOrders(input()))).toEqual([
      "defend_group g-a obj-hq",
      "attack_group g-b obj-farm",
      "attack_group g-c obj-farm",
      "spawn",
    ]);
  });

  it("is deterministic", () => {
    expect(ruleOrders(input())).toEqual(ruleOrders(input()));
  });

  it("keeps more of the force at home under a defensive doctrine", () => {
    const defend = (doctrine: RuleInput["doctrine"]) =>
      ruleOrders(input({ doctrine })).filter((draft) => draft.body.type === "defend_group").length;
    expect(defend("defensive")).toBe(2);
    expect(defend("aggressive")).toBe(1);
  });

  it("sends the nearest group to a threatened objective first", () => {
    const base = input();
    const threatened = ruleOrders(
      input({
        world: {
          ...base.world,
          contacts: [contact("k-1", "g-b", [650, 20, 450])],
        },
      }),
    );
    expect(threatened[0]?.objective_id).toBe("obj-hq");
    expect(threatened.every((draft) => draft.intent.length > 0)).toBe(true);
  });

  it("does not repeat an order a group is already carrying out", () => {
    const assigned = input({
      groups: {
        "g-a": {
          ...newGroupMemory(),
          assignment: {
            command_type: "defend_group",
            objective_id: "obj-hq",
            position: [500, 20, 500],
            at_ms: 990_000,
            active: true,
          },
        },
      },
    });
    expect(summary(ruleOrders(assigned))).not.toContain("defend_group g-a obj-hq");
    // Idle for two minutes after the order: it is given again.
    expect(summary(ruleOrders({ ...assigned, nowMs: 990_000 + 120_000 }))).toContain(
      "defend_group g-a obj-hq",
    );
  });

  it("never commands a lost, dead or spawning group", () => {
    const base = input();
    const drafts = ruleOrders(
      input({
        world: {
          ...base.world,
          groups: [
            group("g-a", [520, 20, 520], { strength: { current: 0, max: 8 } }),
            group("g-b", [600, 20, 450], { status: "initializing" }),
            group("g-c", [480, 20, 600]),
          ],
        },
        groups: { "g-c": { ...newGroupMemory(), uncontrollable: true } },
      }),
    );
    expect(summary(drafts)).toEqual(["spawn"]);
  });

  it("reinforces only inside the reserve, the cap and the cooldown", () => {
    const base = input();
    const spawns = (
      resources: Partial<NonNullable<RuleInput["world"]["resources"]>>,
      pending = 0,
    ) =>
      ruleOrders(
        input({
          pendingSpawns: pending,
          world: { ...base.world, resources: { ...base.world.resources!, ...resources } },
        }),
      ).filter((draft) => draft.body.type === "spawn_group").length;
    expect(spawns({})).toBe(1);
    expect(spawns({ manpower: 17 })).toBe(0);
    expect(spawns({ manpower: 18 })).toBe(1);
    expect(spawns({ max_active_units: 3 })).toBe(0);
    expect(spawns({ max_active_units: 4 }, 1)).toBe(0);
    expect(spawns({ reinforcement_cooldown_seconds: 5 })).toBe(0);
  });
});
