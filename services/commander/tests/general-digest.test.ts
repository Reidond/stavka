import { describe, expect, it } from "vitest";

import { contact, group, objective } from "../eval/support/bodies";
import { type DigestInput, situationDigest, situationFacts } from "../src/brain/general-digest";
import type { CurrentOrder } from "../src/brain/orders";
import { emptyTactical, newGroupMemory, type World } from "../src/session/model";

/**
 * The situation of the live session of 2026-12-10, 22:50 EET: two bases held,
 * the rest out of radio range, two squads staged, no contact.
 */
const world: World = {
  mission: {
    id: "conflict-arland",
    epoch: 7,
    name: "Conflict",
    map: "Arland",
    time_elapsed_seconds: 900,
    player_count: { friendly: 0, enemy: 0 },
  },
  resources: {
    manpower: 30,
    vehicle_pool: 0,
    reinforcement_cooldown_seconds: 0,
    max_active_units: 12,
  },
  groups: [
    group("g-220", [1150, 10, 3270], { status: "defending" }),
    group("g-222", [950, 10, 2900]),
  ],
  objectives: [
    objective("base-HQWest", "HQ West", [1158, 10, 3282], "friendly"),
    objective("base-Airport", "Airport Base", [947, 10, 2896], "friendly"),
    { ...objective("base-Farm", "Farm", [2209, 10, 2909], "enemy"), capturable: false },
  ],
  contacts: [],
};

const defend: CurrentOrder = {
  command_id: "c7-3",
  type: "defend_group",
  objective_id: "base-HQWest",
  position: [1158, 10, 3282],
  radius: 100,
  at_ms: 1_000,
  state: "executing",
};

const base: DigestInput = {
  world,
  tactical: { ...emptyTactical, groups: { "g-220": newGroupMemory(), "g-222": newGroupMemory() } },
  doctrine: "balanced",
  current: { "g-220": defend },
  reserveManpower: 12,
  recalls: 0,
};

const digest = (patch: Partial<DigestInput> = {}) => situationDigest({ ...base, ...patch });
const withWorld = (patch: Partial<World>) => digest({ world: { ...world, ...patch } });
const objectiveWith = (id: string, patch: Partial<World["objectives"][number]>) =>
  withWorld({
    objectives: world.objectives.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  });
const groupWith = (id: string, patch: Partial<World["groups"][number]>) =>
  withWorld({
    groups: world.groups.map((item) => (item.id === id ? { ...item, ...patch } : item)),
  });

describe("the digest of the general's situation: what does not change it", () => {
  const same = digest();

  it("is the same for the same situation", () => {
    expect(digest()).toBe(same);
  });

  it("ignores the clock, the player count and the trigger", () => {
    expect(
      withWorld({
        mission: {
          ...world.mission!,
          time_elapsed_seconds: 1500,
          player_count: { friendly: 2, enemy: 1 },
        },
      }),
    ).toBe(same);
  });

  it("ignores where a squad stands and a status that names the same order", () => {
    expect(groupWith("g-222", { position: [900, 11, 2950] })).toBe(same);
    expect(groupWith("g-220", { status: "patrolling" })).toBe(same);
  });

  it("ignores a casualty that leaves a squad above half strength", () => {
    expect(groupWith("g-222", { strength: { current: 5, max: 8 } })).toBe(same);
  });

  it("ignores every tick of a capture that is running", () => {
    const early = objectiveWith("base-Farm", { status: "contested", capture_progress: 0.2 });
    const late = objectiveWith("base-Farm", { status: "contested", capture_progress: 0.85 });
    expect(late).toBe(early);
  });

  it("ignores a contact that moves, ages or goes stale", () => {
    const seen = withWorld({ contacts: [contact("e-1", "g-222", [1000, 10, 2800])] });
    const moved = withWorld({
      contacts: [
        contact("e-1", "g-220", [1040, 10, 2760], { age_seconds: 40, confidence: "stale" }),
      ],
    });
    expect(moved).toBe(seen);
  });

  it("ignores manpower that moves without crossing the reserve or the price of a squad", () => {
    const resources = world.resources!;
    expect(withWorld({ resources: { ...resources, manpower: 31 } })).toBe(same);
    expect(withWorld({ resources: { ...resources, manpower: 18 } })).toBe(same);
  });

  it("ignores the order of the lists, an order's receipt and the general's own notes", () => {
    expect(
      withWorld({
        groups: [...world.groups].reverse(),
        objectives: [...world.objectives].reverse(),
      }),
    ).toBe(same);
    expect(digest({ current: { "g-220": { ...defend, state: "pending" } } })).toBe(same);
    expect(digest({ tactical: { ...base.tactical, notes: ["Hold until a base opens."] } })).toBe(
      same,
    );
  });
});

describe("the digest of the general's situation: what changes it", () => {
  const same = digest();

  it("an objective's status, which carries its ownership", () => {
    expect(objectiveWith("base-Airport", { status: "contested" })).not.toBe(same);
    expect(objectiveWith("base-Farm", { status: "friendly", capture_progress: 1 })).not.toBe(same);
  });

  it("an objective that can now be taken, or no longer can", () => {
    expect(objectiveWith("base-Farm", { capturable: true })).not.toBe(same);
    const { capturable: _, ...unsaid } = world.objectives[2]!;
    expect(
      withWorld({ objectives: [world.objectives[0]!, world.objectives[1]!, unsaid] }),
    ).not.toBe(same);
  });

  it("a capture that starts, and one that ends", () => {
    const running = objectiveWith("base-Airport", { capture_progress: 0.9 });
    expect(running).not.toBe(same);
    expect(objectiveWith("base-Airport", { capture_progress: 1 })).toBe(same);
  });

  it("a squad that appears, and one that is gone", () => {
    expect(withWorld({ groups: [...world.groups, group("g-230", [1158, 10, 3282])] })).not.toBe(
      same,
    );
    expect(withWorld({ groups: [world.groups[0]!] })).not.toBe(same);
  });

  it("a squad's order state: idle, ordered, another order, failed", () => {
    const idle = digest({ current: {} });
    const ordered = same;
    const other = digest({
      current: { "g-220": { ...defend, type: "attack_group", objective_id: "base-Farm" } },
    });
    const failed = digest({
      current: {},
      tactical: {
        ...base.tactical,
        groups: {
          ...base.tactical.groups,
          "g-220": {
            ...newGroupMemory(),
            assignment: {
              command_type: "defend_group",
              objective_id: "base-HQWest",
              position: [1158, 10, 3282],
              at_ms: 1_000,
              active: false,
            },
          },
        },
      },
    });
    expect(new Set([idle, ordered, other, failed]).size).toBe(4);
  });

  it("a squad that can no longer be ordered, and one cut to half strength", () => {
    expect(groupWith("g-222", { status: "initializing" })).not.toBe(same);
    expect(
      digest({
        tactical: {
          ...base.tactical,
          groups: {
            ...base.tactical.groups,
            "g-222": { ...newGroupMemory(), uncontrollable: true },
          },
        },
      }),
    ).not.toBe(same);
    expect(groupWith("g-222", { strength: { current: 4, max: 8 } })).not.toBe(same);
  });

  it("a contact that appears, and as many more as change the band of known enemies", () => {
    const one = withWorld({ contacts: [contact("e-1", "g-222", [1000, 10, 2800])] });
    const two = withWorld({
      contacts: [
        contact("e-1", "g-222", [1000, 10, 2800]),
        contact("e-2", "g-222", [1010, 10, 2800]),
      ],
    });
    const five = withWorld({
      contacts: [1, 2, 3, 4, 5].map((n) => contact(`e-${n}`, "g-222", [1000 + n * 10, 10, 2800])),
    });
    expect(one).not.toBe(same);
    // Under fire contacts come and go every few seconds, one per soldier
    // seen: one more in the same band is not news for the general.
    expect(two).toBe(one);
    expect(five).not.toBe(one);
  });

  it("manpower that crosses the reserve, or the price of a squad above it", () => {
    const resources = world.resources!;
    // Reserve 12, a squad costs 6: 18 can still pay for one, 17 cannot.
    expect(withWorld({ resources: { ...resources, manpower: 17 } })).not.toBe(same);
    const justAbove = withWorld({ resources: { ...resources, manpower: 12 } });
    expect(withWorld({ resources: { ...resources, manpower: 11 } })).not.toBe(justAbove);
  });

  it("a reinforcement that the group cap or the cooldown now allows or forbids", () => {
    const resources = world.resources!;
    expect(withWorld({ resources: { ...resources, max_active_units: 2 } })).not.toBe(same);
    expect(withWorld({ resources: { ...resources, reinforcement_cooldown_seconds: 20 } })).not.toBe(
      same,
    );
  });

  it("the doctrine, and anything counted as a recall", () => {
    expect(digest({ doctrine: "aggressive" })).not.toBe(same);
    expect(digest({ recalls: 1 })).not.toBe(same);
  });
});

describe("the facts behind the digest", () => {
  it("are the short list a decision depends on", () => {
    expect(situationFacts(base)).toEqual({
      doctrine: "balanced",
      recalls: 0,
      objectives: [
        {
          id: "base-Airport",
          status: "friendly",
          can_take_now: null,
          capture_running: false,
          defended: false,
        },
        {
          id: "base-Farm",
          status: "enemy",
          can_take_now: false,
          capture_running: false,
          defended: false,
        },
        {
          id: "base-HQWest",
          status: "friendly",
          can_take_now: null,
          capture_running: false,
          defended: false,
        },
      ],
      groups: [
        {
          id: "g-220",
          controllable: true,
          weak: false,
          in_contact: false,
          order: "ordered defend_group base-HQWest",
        },
        { id: "g-222", controllable: true, weak: false, in_contact: false, order: "idle" },
      ],
      known_enemies: "none",
      manpower: { at_reserve: true, can_reinforce: true },
    });
  });
});
