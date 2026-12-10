import { describe, expect, it } from "vitest";

import { contact, group, mapBody, objective } from "../eval/support/bodies";
import { emptyWorld, type World } from "../src/session/model";
import { checkPosition, distance, indexMap, knownArea, nearest } from "../src/session/world";

describe("world geometry", () => {
  it("measures ground distance, ignoring height", () => {
    expect(distance([0, 0, 0], [300, 900, 400])).toBe(500);
  });

  it("finds the nearest of several positions", () => {
    const places = [
      { id: "far", position: [900, 0, 900] as const },
      { id: "near", position: [120, 0, 100] as const },
    ];
    expect(nearest([100, 0, 100], places)?.id).toBe("near");
    expect(nearest([100, 0, 100], [])).toBeUndefined();
  });

  it("knows which map positions a group can be sent to", () => {
    const map = indexMap(mapBody().briefing);
    expect(checkPosition(map, [1500, 20, 800], emptyWorld)).toBeNull();
    expect(checkPosition(map, [3750, 0, 3750], emptyWorld)).not.toBeNull();
    expect(checkPosition(map, [-10, 0, 100], emptyWorld)).not.toBeNull();
    expect(checkPosition(map, [100, 0, 9000], emptyWorld)).not.toBeNull();
  });

  it("bounds positions by what the snapshots report when there is no map", () => {
    const world: World = {
      ...emptyWorld,
      groups: [group("g-a", [520, 20, 2400])],
      objectives: [objective("obj-hq", "HQ", [500, 20, 500], "friendly")],
      contacts: [contact("k-1", "g-a", [3100, 20, 900])],
    };
    expect(knownArea(world)).toEqual({ minX: 500, maxX: 3100, minZ: 500, maxZ: 2400 });
    expect(knownArea(emptyWorld)).toBeNull();
    expect(checkPosition(null, [3600, 0, 2900], world)).toBeNull();
    expect(checkPosition(null, [3601, 0, 900], world)).toBe("position_outside_known_area");
    expect(checkPosition(null, [900, 0, 2901], world)).toBe("position_outside_known_area");
    expect(checkPosition(null, [-0.5, 0, 900], world)).toBe("position_outside_known_area");
    expect(checkPosition(null, [900, 0, 900], emptyWorld)).toBe("position_outside_known_area");
  });
});
