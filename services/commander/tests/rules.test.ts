import type { GroupState, Vector3 } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import {
  type CurrentOrder,
  ORDER_STALE_MS,
  REISSUE_AFTER_MS,
  UNANCHORED_ORDER_KEEP_MS,
} from "../src/brain/orders";
import { type RuleInput, ruleOrders, SPAWN_CLEAR_METERS } from "../src/brain/rules";
import { newGroupMemory } from "../src/session/model";
import { contact, group, objective } from "../eval/support/bodies";

const NOW = 1_000_000;
const HQ: Vector3 = [500, 20, 500];
const FARM: Vector3 = [1500, 20, 800];
const TOWN: Vector3 = [2500, 20, 2500];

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
      objective("obj-hq", "HQ", HQ, "friendly"),
      objective("obj-farm", "Farm", FARM, "neutral"),
      objective("obj-town", "Town", TOWN, "enemy"),
    ],
    contacts: [],
  },
  groups: {},
  current: {},
  doctrine: "balanced",
  nowMs: NOW,
  pendingSpawns: 0,
  reserveManpower: 12,
  threatRangeMeters: 600,
  ...overrides,
});

const order = (
  type: CurrentOrder["type"],
  objectiveId: string | null,
  position: Vector3,
  overrides: Partial<CurrentOrder> = {},
): CurrentOrder => ({
  command_id: `c-${type}-${objectiveId}`,
  type,
  objective_id: objectiveId,
  position,
  radius: type === "defend_group" ? 50 : null,
  at_ms: NOW - 30_000,
  state: "executing",
  ...overrides,
});

const withWorld = (
  groups: ReadonlyArray<GroupState>,
  overrides: Partial<RuleInput> = {},
  world: Partial<RuleInput["world"]> = {},
): RuleInput => {
  const base = input();
  return input({ ...overrides, world: { ...base.world, groups, ...world } });
};

const summary = (drafts: ReturnType<typeof ruleOrders>) =>
  drafts.map((draft) =>
    draft.body.type === "spawn_group"
      ? "spawn"
      : `${draft.body.type} ${"group_id" in draft.body.params ? draft.body.params.group_id : ""} ${draft.objective_id}`,
  );

describe("rule commander", () => {
  it("garrisons what is held and attacks what is not", () => {
    expect(summary(ruleOrders(input()))).toEqual([
      "defend_group g-a obj-hq",
      "attack_group g-b obj-farm",
      "attack_group g-c obj-farm",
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

  it("never commands a lost, dead or spawning group", () => {
    const drafts = ruleOrders(
      withWorld(
        [
          group("g-a", [520, 20, 520], { strength: { current: 0, max: 8 } }),
          group("g-b", [600, 20, 450], { status: "initializing" }),
          group("g-c", [480, 20, 600]),
        ],
        { groups: { "g-c": { ...newGroupMemory(), uncontrollable: true } } },
      ),
    );
    expect(summary(drafts)).toEqual([]);
  });
});

describe("stable assignments", () => {
  const defending = group("g-a", [520, 20, 520], { status: "defending" });
  const attackingB = group("g-b", [900, 20, 600], { status: "engaged" });
  const attackingC = group("g-c", [1000, 20, 700], { status: "engaged" });
  const settled = {
    "g-a": order("defend_group", "obj-hq", HQ),
    "g-b": order("attack_group", "obj-farm", FARM),
    "g-c": order("attack_group", "obj-farm", FARM),
  };

  it("gives no order while every group is carrying one out that still has a point", () => {
    const drafts = ruleOrders(withWorld([defending, attackingB, attackingC], { current: settled }));
    // Every squad has work, so the one thing left to do is reinforce.
    expect(summary(drafts)).toEqual(["spawn"]);
  });

  it("keeps an order that is queued or sent and has no receipt yet", () => {
    const drafts = ruleOrders(
      withWorld(
        [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450]), group("g-c", [480, 20, 600])],
        {
          current: {
            "g-a": order("defend_group", "obj-hq", HQ, { state: "pending", at_ms: NOW - 5_000 }),
            "g-b": order("attack_group", "obj-farm", FARM, {
              state: "pending",
              at_ms: NOW - 5_000,
            }),
            "g-c": order("attack_group", "obj-farm", FARM, {
              state: "pending",
              at_ms: NOW - 5_000,
            }),
          },
        },
      ),
    );
    expect(summary(drafts)).toEqual([]);
  });

  it("does not trade two groups' roles on one objective when the nearer one changes", () => {
    // Both squads are on their way to a contested base: g-a defends it, g-b
    // attacks it. g-b has overtaken g-a. On main the nearer squad became the
    // defender and the other the attacker, every cycle.
    const base = input();
    const contested = [
      objective("obj-hq", "HQ", HQ, "friendly"),
      objective("obj-airport", "Airport", [900, 20, 100], "contested"),
    ];
    const drafts = ruleOrders(
      input({
        world: {
          ...base.world,
          objectives: contested,
          groups: [
            group("g-a", [700, 20, 300], { status: "defending" }),
            group("g-b", [760, 20, 240], { status: "engaged" }),
          ],
        },
        current: {
          "g-a": order("defend_group", "obj-airport", [900, 20, 100]),
          "g-b": order("attack_group", "obj-airport", [900, 20, 100]),
        },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual([]);
  });

  it("gives a new order when the attacked objective is taken", () => {
    const base = input();
    const drafts = ruleOrders(
      input({
        current: settled,
        world: {
          ...base.world,
          groups: [defending, attackingB, attackingC],
          objectives: [
            objective("obj-hq", "HQ", HQ, "friendly"),
            objective("obj-farm", "Farm", FARM, "friendly"),
            objective("obj-town", "Town", TOWN, "enemy"),
          ],
        },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual([
      "attack_group g-b obj-town",
      "attack_group g-c obj-town",
    ]);
  });

  it("gives a new order when the defended objective is lost", () => {
    const base = input();
    const drafts = ruleOrders(
      input({
        current: { "g-a": order("defend_group", "obj-farm", FARM) },
        world: {
          ...base.world,
          groups: [group("g-a", [1480, 20, 790], { status: "defending" })],
          objectives: [
            objective("obj-hq", "HQ", HQ, "friendly"),
            objective("obj-farm", "Farm", FARM, "enemy"),
          ],
        },
      }),
    );
    expect(summary(drafts)).toContain("attack_group g-a obj-farm");
  });

  it("takes back a group that sits idle two minutes after its order", () => {
    const idle = group("g-b", [900, 20, 600], { status: "idle" });
    const at = (ageMs: number) =>
      summary(
        ruleOrders(
          withWorld([defending, idle, attackingC], {
            current: {
              ...settled,
              "g-b": order("attack_group", "obj-farm", FARM, { at_ms: NOW - ageMs }),
            },
          }),
        ),
      );
    expect(at(REISSUE_AFTER_MS - 1)).not.toContain("attack_group g-b obj-farm");
    expect(at(REISSUE_AFTER_MS)).toContain("attack_group g-b obj-farm");
  });

  it("takes back a group whose attack outlived the addon's own deadline", () => {
    const at = (ageMs: number) =>
      summary(
        ruleOrders(
          withWorld([defending, attackingB, attackingC], {
            current: {
              ...settled,
              "g-b": order("attack_group", "obj-farm", FARM, { at_ms: NOW - ageMs }),
            },
          }),
        ),
      );
    expect(at(ORDER_STALE_MS - 1)).not.toContain("attack_group g-b obj-farm");
    expect(at(ORDER_STALE_MS)).toContain("attack_group g-b obj-farm");
  });

  it("never times a defence out", () => {
    const drafts = ruleOrders(
      withWorld([defending, attackingB, attackingC], {
        current: { ...settled, "g-a": order("defend_group", "obj-hq", HQ, { at_ms: 0 }) },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual([]);
  });

  it("leaves an order that names no objective alone for five minutes", () => {
    const flanking = group("g-b", [900, 20, 600], { status: "moving" });
    const at = (ageMs: number) =>
      summary(
        ruleOrders(
          withWorld([defending, flanking, attackingC], {
            current: {
              ...settled,
              "g-b": order("move_group", null, [950, 20, 700], { at_ms: NOW - ageMs }),
            },
          }),
        ),
      ).filter((line) => line !== "spawn");
    expect(at(UNANCHORED_ORDER_KEEP_MS - 1)).toEqual([]);
    expect(at(UNANCHORED_ORDER_KEEP_MS)).toEqual(["attack_group g-b obj-farm"]);
  });

  it("does not repeat an order that has just ended", () => {
    // g-b's attack completed a minute after it was given; the Farm is not held yet.
    const arrived = group("g-b", [1495, 20, 800], { status: "idle" });
    const at = (ageMs: number) =>
      summary(
        ruleOrders(
          withWorld([defending, arrived, attackingC], {
            current: { "g-a": settled["g-a"], "g-c": settled["g-c"] },
            groups: {
              "g-b": {
                ...newGroupMemory(),
                assignment: {
                  command_type: "attack_group",
                  objective_id: "obj-farm",
                  position: FARM,
                  at_ms: NOW - ageMs,
                  active: true,
                },
              },
            },
          }),
        ),
      );
    expect(at(60_000)).not.toContain("attack_group g-b obj-farm");
    expect(at(REISSUE_AFTER_MS)).toContain("attack_group g-b obj-farm");
  });

  it("gives an order that failed again at once", () => {
    const failed = group("g-b", [900, 20, 600], { status: "idle" });
    const drafts = ruleOrders(
      withWorld([defending, failed, attackingC], {
        current: { "g-a": settled["g-a"], "g-c": settled["g-c"] },
        groups: {
          "g-b": {
            ...newGroupMemory(),
            assignment: {
              command_type: "attack_group",
              objective_id: "obj-farm",
              position: FARM,
              at_ms: NOW - 20_000,
              active: false,
            },
          },
        },
      }),
    );
    expect(summary(drafts)).toContain("attack_group g-b obj-farm");
  });

  it("gives the newest defenders back when the garrison is above the doctrine's share", () => {
    // Two groups left, both defending: the share of two is one.
    const second = group("g-b", [530, 20, 480], { status: "defending" });
    const drafts = ruleOrders(
      withWorld([defending, second], {
        current: {
          "g-a": order("defend_group", "obj-hq", HQ, { at_ms: NOW - 600_000 }),
          "g-b": order("defend_group", "obj-hq", HQ, { at_ms: NOW - 300_000 }),
        },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual([
      "attack_group g-b obj-farm",
    ]);
  });

  it("calls the nearest attacker home when a held objective is threatened with nobody on it", () => {
    const base = input();
    const drafts = ruleOrders(
      input({
        current: {
          "g-b": order("attack_group", "obj-farm", FARM),
          "g-c": order("attack_group", "obj-farm", FARM),
        },
        world: {
          ...base.world,
          groups: [attackingB, attackingC],
          contacts: [contact("k-1", "g-b", [650, 20, 450])],
        },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual(["defend_group g-b obj-hq"]);
  });

  it("calls nobody home while the threatened objective has a defender", () => {
    const base = input();
    const drafts = ruleOrders(
      input({
        current: settled,
        world: {
          ...base.world,
          groups: [defending, attackingB, attackingC],
          contacts: [contact("k-1", "g-a", [650, 20, 450])],
        },
      }),
    );
    expect(summary(drafts).filter((line) => line !== "spawn")).toEqual([]);
  });
});

describe("reinforcement", () => {
  const busy = [
    group("g-a", [520, 20, 520], { status: "defending" }),
    group("g-b", [600, 20, 450], { status: "engaged" }),
    group("g-c", [480, 20, 600], { status: "engaged" }),
  ];
  const spawns = (overrides: Partial<RuleInput> = {}, world: Partial<RuleInput["world"]> = {}) =>
    ruleOrders(withWorld(busy, overrides, world)).filter(
      (draft) => draft.body.type === "spawn_group",
    );
  const resources = (patch: Partial<NonNullable<RuleInput["world"]["resources"]>>) => ({
    resources: { ...input().world.resources!, ...patch },
  });

  it("spawns one squad at the held objective when every squad there has work", () => {
    const [draft] = spawns();
    expect(draft).toMatchObject({
      body: { type: "spawn_group", params: { position: HQ, target_objective: "obj-hq" } },
      objective_id: "obj-hq",
    });
    expect(spawns()).toHaveLength(1);
  });

  it("stays inside the reserve, the cap and the cooldown", () => {
    expect(spawns({}, resources({ manpower: 17 }))).toHaveLength(0);
    expect(spawns({}, resources({ manpower: 18 }))).toHaveLength(1);
    expect(spawns({}, resources({ max_active_units: 3 }))).toHaveLength(0);
    expect(spawns({}, resources({ max_active_units: 4 }))).toHaveLength(1);
    expect(spawns({}, resources({ reinforcement_cooldown_seconds: 5 }))).toHaveLength(0);
  });

  it("orders one reinforcement at a time", () => {
    expect(spawns({ pendingSpawns: 1 })).toHaveLength(0);
  });

  it("does not spawn while a squad stands idle where the new one would appear", () => {
    const idleAt = (distanceMeters: number) =>
      ruleOrders(
        withWorld([...busy, group("g-new", [500 + distanceMeters, 20, 500], { status: "idle" })]),
      ).filter((draft) => draft.body.type === "spawn_group");
    expect(idleAt(SPAWN_CLEAR_METERS)).toHaveLength(0);
    expect(idleAt(SPAWN_CLEAR_METERS + 1)).toHaveLength(1);
  });

  it("does not spawn while a squad is still forming", () => {
    const drafts = ruleOrders(
      withWorld([...busy, group("g-new", [500, 20, 500], { status: "initializing" })]),
    );
    expect(drafts.filter((draft) => draft.body.type === "spawn_group")).toHaveLength(0);
  });

  it("is not held up by an idle squad a player has taken", () => {
    const drafts = ruleOrders(
      withWorld([...busy, group("g-lost", [510, 20, 500], { status: "idle" })], {
        groups: { "g-lost": { ...newGroupMemory(), uncontrollable: true } },
      }),
    );
    expect(drafts.filter((draft) => draft.body.type === "spawn_group")).toHaveLength(1);
  });
});

describe("objectives that can be taken now", () => {
  const FAR: Vector3 = [3500, 20, 3500];
  const world = (farm: boolean | undefined, town: boolean | undefined) => ({
    objectives: [
      objective("obj-hq", "HQ", HQ, "friendly"),
      { ...objective("obj-farm", "Farm", FARM, "neutral"), ...capturable(farm) },
      { ...objective("obj-town", "Town", TOWN, "enemy"), ...capturable(town) },
    ],
  });
  const capturable = (value: boolean | undefined) =>
    value === undefined ? {} : { capturable: value };
  const groups = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450]), group("g-c", FAR)];

  it("attacks only what can be taken now, the nearest first", () => {
    // The farm is nearer to everyone but out of radio range: all go for the town.
    expect(summary(ruleOrders(withWorld(groups, {}, world(false, true))))).toEqual([
      "defend_group g-a obj-hq",
      "attack_group g-b obj-town",
      "attack_group g-c obj-town",
    ]);
    expect(summary(ruleOrders(withWorld(groups, {}, world(true, true))))).toEqual([
      "defend_group g-a obj-hq",
      "attack_group g-b obj-farm",
      "attack_group g-c obj-town",
    ]);
  });

  it("holds what it has when nothing can be taken yet", () => {
    expect(summary(ruleOrders(withWorld(groups, {}, world(false, false))))).toEqual([
      "defend_group g-a obj-hq",
      "defend_group g-b obj-hq",
      "defend_group g-c obj-hq",
    ]);
  });

  it("behaves as before when the addon does not say", () => {
    expect(summary(ruleOrders(withWorld(groups, {}, world(undefined, undefined))))).toEqual(
      summary(ruleOrders(withWorld(groups))),
    );
  });

  it("takes a group off an attack on an objective that cannot be taken", () => {
    const current = { "g-b": order("attack_group", "obj-farm", FARM) };
    expect(summary(ruleOrders(withWorld(groups, { current }, world(true, true))))).not.toContain(
      "attack_group g-b obj-town",
    );
    expect(summary(ruleOrders(withWorld(groups, { current }, world(false, true))))).toContain(
      "attack_group g-b obj-town",
    );
  });

  it("does not post a defender on another owner's base its own squads contest", () => {
    const contested = (value: boolean | undefined) => ({
      objectives: [
        objective("obj-hq", "HQ", HQ, "friendly"),
        { ...objective("obj-farm", "Farm", FARM, "contested"), ...capturable(value) },
      ],
    });
    const one = [group("g-a", [520, 20, 520]), group("g-b", [1490, 20, 800])];
    // Said to be takeable: a target. Said not to be: nothing to do there.
    expect(summary(ruleOrders(withWorld(one, {}, contested(true))))).toEqual([
      "defend_group g-a obj-hq",
      "attack_group g-b obj-farm",
    ]);
    expect(summary(ruleOrders(withWorld(one, {}, contested(false))))).toEqual([
      "defend_group g-a obj-hq",
      "defend_group g-b obj-hq",
    ]);
    // Not said (an older addon, or a base the faction holds): defended, as before.
    expect(summary(ruleOrders(withWorld(one, {}, contested(undefined))))).toContain(
      "defend_group g-b obj-farm",
    );
  });
});
