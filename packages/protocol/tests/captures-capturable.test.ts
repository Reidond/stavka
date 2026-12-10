import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  type ObjectiveState,
  type TickRequest,
} from "../src";

/**
 * The bodies the addon posted on game 1.9.0.47 in the `seize` scenario of
 * `host/reforger/check.sh` once the scripted endpoint asked for `capturable`
 * (`config_updates.report_capturable`) in every reply. Read in place from
 * `host/captures`. The commander's side was West in this game process: its
 * headquarters is `base-HQWest` and the one base in radio range Airport Base.
 */
const directory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures/arma-1.9.0.47-capturable",
);

interface IndexEntry {
  readonly file: string;
  readonly path: string;
  readonly body_bytes: number;
  readonly sha256: string;
}

const index = JSON.parse(
  readFileSync(resolve(directory, "index.json"), "utf8"),
) as ReadonlyArray<IndexEntry>;
const bytesOf = (entry: IndexEntry): Uint8Array =>
  new Uint8Array(readFileSync(resolve(directory, entry.file)));

const ticks: ReadonlyArray<TickRequest> = index
  .filter((entry) => entry.path === "/api/tick")
  .map((entry) => Effect.runSync(decodeTickRequest(bytesOf(entry))));

const objectivesOf = (tick: TickRequest): ReadonlyArray<ObjectiveState> =>
  tick.type === "full" ? tick.snapshot.objectives : tick.changes.objectives_upserted;
const TARGET = "base-AirportNorth";
const targetAt = (tick: TickRequest): ObjectiveState | undefined =>
  objectivesOf(tick).find((objective) => objective.id === TARGET);

describe("engine capture with capturable objectives, Arma Reforger 1.9.0.47", () => {
  it("decodes every body as recorded, byte for byte", () => {
    expect(index).toHaveLength(36);
    for (const entry of index) {
      const bytes = bytesOf(entry);
      expect(bytes.byteLength).toBe(entry.body_bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(entry.sha256);
    }
    const [connect, map] = index;
    expect(
      connect !== undefined && Effect.runSync(decodeConnectRequest(bytesOf(connect))),
    ).toBeTruthy();
    expect(map !== undefined && Effect.runSync(decodeMapRequest(bytesOf(map)))).toBeTruthy();
    expect(ticks.map((tick) => tick.tick_id)).toEqual(ticks.map((_, position) => position));
  });

  it("sends no capturable before the first reply asked for it, and on every tick after", () => {
    const [first, ...later] = ticks;
    expect(first !== undefined && objectivesOf(first).some((item) => "capturable" in item)).toBe(
      false,
    );
    expect(later.every((tick) => objectivesOf(tick).some((item) => "capturable" in item))).toBe(
      true,
    );
  });

  it("says which bases can be taken: the one in radio range, never a headquarters", () => {
    const second = ticks[1];
    expect(
      second === undefined
        ? []
        : objectivesOf(second).map((item) => [item.id, item.status, item.capturable]),
    ).toEqual([
      ["base-HQWest", "friendly", undefined],
      ["base-HQEast", "enemy", false],
      ["base-Farm", "enemy", false],
      ["base-AirportNorth", "enemy", true],
      ["base-MilitarySouth", "enemy", false],
      ["base-MossHill", "enemy", false],
      ["base-BeauregardBase", "enemy", false],
      ["base-ArlevilleBase", "enemy", false],
    ]);
  });

  it("keeps the target capturable while it is contested and taken, then stops saying so", () => {
    const told = ticks.map((tick) => {
      const target = targetAt(tick);
      return `${target?.status}:${target?.capturable}`;
    });
    // Contested from tick 3, with the commander's own squads in the area.
    expect(told.slice(1, 3)).toEqual(["enemy:true", "enemy:true"]);
    expect(told.slice(3, 27).every((value) => value === "contested:true")).toBe(true);
    // The owner changed: nothing to take any more, so the key is gone.
    expect(told.slice(27)).toEqual([
      "contested:undefined",
      "contested:undefined",
      ...told.slice(29).map(() => "friendly:undefined"),
    ]);
    expect(told.slice(29).length).toBeGreaterThan(0);
  });

  it("reports contested with progress 0 before the capture runs, then a rising timer", () => {
    const progress = ticks.map((tick) => targetAt(tick)?.capture_progress ?? -1);
    // Squads stand in the base from tick 3; the engine's timer starts at tick 13.
    expect(progress.slice(3, 13).every((value) => value === 0)).toBe(true);
    const running = progress.slice(13, 27);
    expect(running.every((value) => value > 0 && value < 1)).toBe(true);
    expect([...running].sort((left, right) => left - right)).toEqual(running);
    expect(progress.slice(27).every((value) => value === 1)).toBe(true);
  });

  it("leaves the bases out of radio range untakeable after the first base fell", () => {
    const last = ticks.at(-1);
    expect(
      last === undefined
        ? []
        : objectivesOf(last)
            .filter((item) => item.capturable !== undefined)
            .map((item) => item.capturable),
    ).toEqual([false, false, false, false, false, false]);
  });

  it("carries one accepted and one completed receipt for each spawn", () => {
    const receipts = ticks.flatMap((tick) => tick.command_results);
    for (const id of ["seize-spawn-a", "seize-spawn-b"]) {
      expect(
        receipts.filter((receipt) => receipt.command_id === id).map((receipt) => receipt.status),
      ).toEqual(["accepted", "completed"]);
    }
  });
});
