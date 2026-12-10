import { describe, expect, it } from "vitest";

import { mapBody } from "../eval/support/bodies";
import { checkPosition, distance, indexMap, nearest } from "../src/session/world";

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
    expect(checkPosition(map, [1500, 20, 800])).toBeNull();
    expect(checkPosition(map, [3750, 0, 3750])).not.toBeNull();
    expect(checkPosition(map, [-10, 0, 100])).not.toBeNull();
    expect(checkPosition(map, [100, 0, 9000])).not.toBeNull();
    // Without a map nothing is refused: the addon grounds and validates.
    expect(checkPosition(null, [3750, 0, 3750])).toBeNull();
  });
});
