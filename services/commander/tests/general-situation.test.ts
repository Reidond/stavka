import { describe, expect, it } from "vitest";

import { buildSituation, GENERAL_INSTRUCTIONS } from "../src/brain/general";
import { emptyTactical } from "../src/session/model";
import { group, objective } from "../eval/support/bodies";

const situation = (manpower: number) =>
  buildSituation({
    world: {
      mission: null,
      resources: {
        manpower,
        vehicle_pool: 0,
        reinforcement_cooldown_seconds: 0,
        max_active_units: 12,
      },
      groups: [group("g-a", [500, 20, 500])],
      objectives: [
        objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
        {
          ...objective("obj-near", "Near", [900, 20, 500], "contested"),
          capture_progress: 0.4567,
          capturable: true,
        },
        { ...objective("obj-far", "Far", [3000, 20, 500], "contested"), capturable: false },
      ],
      contacts: [],
    },
    tactical: emptyTactical,
    doctrine: "balanced",
    trigger: "alarm",
    pending: [],
    recent: [],
    contactRangeMeters: 600,
    reserveManpower: 12,
  });

describe("what the general is told", () => {
  it("states for each objective the capture timer and whether it can be taken now", () => {
    const told = situation(48).objectives.map((item) => ({
      id: item.id,
      status: item.status,
      capture_progress: item.capture_progress,
      can_take_now: "can_take_now" in item ? item.can_take_now : "not said",
    }));
    expect(told).toEqual([
      { id: "obj-hq", status: "friendly", capture_progress: 1, can_take_now: "not said" },
      { id: "obj-near", status: "contested", capture_progress: 0.46, can_take_now: true },
      { id: "obj-far", status: "contested", capture_progress: 0, can_take_now: false },
    ]);
  });

  it("states the reserve and whether a reinforcement would be accepted", () => {
    expect(situation(48).resources).toMatchObject({ reserve: 12, can_reinforce: true });
    expect(situation(18).resources).toMatchObject({ reserve: 12, can_reinforce: true });
    expect(situation(17).resources).toMatchObject({ reserve: 12, can_reinforce: false });
  });

  it("explains contested, a running capture, the reserve and a move that failed", () => {
    for (const phrase of [
      "It is not a capture",
      '"capture_progress" is above 0',
      "reads 0 and later resumes",
      "30 to 100 s",
      '"can_take_now": false',
      '"manpower_reserve"',
      '"destination_not_reached"',
    ]) {
      expect(GENERAL_INSTRUCTIONS).toContain(phrase);
    }
    // Short enough to stay a briefing: the whole text, in characters.
    expect(GENERAL_INSTRUCTIONS.length).toBeLessThan(3600);
  });
});
