import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  GAME_CONTENT_TYPE,
  type GameBodyError,
  type ObjectiveState,
  type TickRequest,
} from "../src";

/**
 * The bodies the addon posted on game 1.9.0.47 while two squads it had spawned
 * took a Conflict base: the `seize` scenario of `host/reforger/check.sh`, on
 * `Worlds/StavkaConflict_Arland.ent`, answered by the scripted endpoint in
 * `host/reforger/capture.py`. Read in place from `host/captures`.
 */
const directory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures/arma-1.9.0.47-seize",
);

interface IndexEntry {
  readonly sequence: number;
  readonly file: string;
  readonly method: string;
  readonly path: string;
  readonly content_type: string;
  readonly body_bytes: number;
  readonly sha256: string;
}

const index = JSON.parse(
  readFileSync(resolve(directory, "index.json"), "utf8"),
) as ReadonlyArray<IndexEntry>;
const bytesOf = (entry: IndexEntry): Uint8Array =>
  new Uint8Array(readFileSync(resolve(directory, entry.file)));

const outcome = <A>(effect: Effect.Effect<A, GameBodyError>): A | string =>
  Result.match(Effect.runSync(Effect.result(effect)), {
    onFailure: (error) =>
      `${error._tag}${"issue" in error ? `: ${error.issue}` : "reason" in error ? `: ${error.reason}` : ""}`,
    onSuccess: (value) => value,
  });

const decoders = {
  "/api/connect": decodeConnectRequest,
  "/api/map": decodeMapRequest,
  "/api/tick": decodeTickRequest,
} as const;

const ticks: ReadonlyArray<TickRequest> = index
  .filter((entry) => entry.path === "/api/tick")
  .map((entry) => Effect.runSync(decodeTickRequest(bytesOf(entry))));

const TARGET = "base-MossHill";

/** The target base as each tick reports it; every tick carries every objective. */
const targetAt = (tick: TickRequest): ObjectiveState | undefined =>
  (tick.type === "full" ? tick.snapshot.objectives : tick.changes.objectives_upserted).find(
    (objective) => objective.id === TARGET,
  );

describe("engine capture of AI squads taking a Conflict base, Arma Reforger 1.9.0.47", () => {
  it("is the recorded sequence, byte for byte: connect, map, then ticks from 0", () => {
    expect(index.map((entry) => entry.sequence)).toEqual(index.map((_, position) => position));
    expect(index.slice(0, 2).map((entry) => entry.path)).toEqual(["/api/connect", "/api/map"]);
    expect(index.slice(2).every((entry) => entry.path === "/api/tick")).toBe(true);
    expect(ticks.map((tick) => tick.tick_id)).toEqual(ticks.map((_, position) => position));
    const files = readdirSync(directory)
      .filter((name) => name !== "index.json")
      .sort();
    expect(files).toEqual(index.map((entry) => entry.file));
    for (const entry of index) {
      const bytes = bytesOf(entry);
      expect(bytes.byteLength, entry.file).toBe(entry.body_bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), entry.file).toBe(entry.sha256);
      expect(entry.method, entry.file).toBe("POST");
      expect(entry.content_type, entry.file).toBe(GAME_CONTENT_TYPE);
    }
  });

  it.each(index.map((entry) => [entry.file, entry] as const))("decodes %s", (_file, entry) => {
    const decode = decoders[entry.path as keyof typeof decoders];
    const decoded = outcome<{ readonly session_id: string }>(decode(bytesOf(entry)));
    expect(typeof decoded === "string" ? decoded : "decoded").toBe("decoded");
    expect(decoded).toMatchObject({ session_id: "check-capture", mission_epoch: 1 });
  });

  it("holds no credential: bodies carry none and the index lists header names only", () => {
    const text = readdirSync(directory)
      .map((name) => readFileSync(resolve(directory, name), "utf8"))
      .join("\n");
    expect(text).not.toMatch(/bearer\s|check-only-placeholder/i);
    for (const entry of index) expect(Object.keys(entry)).not.toContain("headers");
  });

  it("reports the base as the enemy's, then contested with rising progress, then friendly", () => {
    const states = ticks.map((tick) => targetAt(tick));
    // Every tick carries the base.
    expect(states.every((state) => state !== undefined)).toBe(true);
    const statuses = states.map((state) => state!.status);
    const progress = states.map((state) => state!.capture_progress);
    expect(statuses[0]).toBe("enemy");
    expect(progress[0]).toBe(0);
    // Progress 1 is the engine's change of owner; `friendly` follows once the
    // engine's own enemy-presence flag for the base, kept for the old owner,
    // has been evaluated again: here one tick later.
    const held = progress.indexOf(1);
    const taken = statuses.indexOf("friendly");
    expect(held).toBeGreaterThan(0);
    expect(taken - held).toBeGreaterThanOrEqual(0);
    expect(taken - held).toBeLessThanOrEqual(2);
    expect(new Set(statuses.slice(taken))).toEqual(new Set(["friendly"]));
    expect(new Set(progress.slice(held))).toEqual(new Set([1]));
    // Before that it is never friendly: enemy, then contested while the squads stand in it.
    expect(new Set(statuses.slice(0, taken))).toEqual(new Set(["enemy", "contested"]));
    // The engine's seizing timer shows as progress strictly between 0 and 1, never falling.
    const running = progress.slice(0, held).filter((value) => value > 0);
    expect(running.length).toBeGreaterThan(2);
    expect(running.every((value) => value <= 0.99)).toBe(true);
    expect(running).toEqual([...running].sort((left, right) => left - right));
    // Progress runs only while the base is contested by the commander's squads.
    states.slice(0, held).forEach((state) => {
      if (state!.capture_progress > 0) expect(state!.status).toBe("contested");
    });
  });

  it("changes no other base and removes none", () => {
    const first = ticks[0]!;
    const last = ticks.at(-1)!;
    expect(first.type).toBe("full");
    if (first.type !== "full") return;
    const before = new Map(first.snapshot.objectives.map((item) => [item.id, item.status]));
    expect(before.size).toBe(8);
    const after = new Map(
      (last.type === "full" ? last.snapshot.objectives : last.changes.objectives_upserted).map(
        (item) => [item.id, item.status],
      ),
    );
    expect([...after.keys()].sort()).toEqual([...before.keys()].sort());
    for (const [id, status] of before) {
      if (id !== TARGET) expect(after.get(id), id).toBe(status);
    }
    // One base held at the start (the headquarters), two at the end.
    expect([...before.values()].filter((status) => status === "friendly")).toHaveLength(1);
    expect([...after.values()].filter((status) => status === "friendly")).toHaveLength(2);
    for (const tick of ticks) {
      if (tick.type === "delta") expect(tick.changes.objectives_removed).toEqual([]);
    }
  });

  it("completes both attack orders in the tick that reports the base friendly, and fails none", () => {
    const taken = ticks.findIndex((tick) => targetAt(tick)?.status === "friendly");
    const receipts = ticks.flatMap((tick) =>
      tick.command_results.map((receipt) => ({ ...receipt, tick_id: tick.tick_id })),
    );
    expect(receipts.filter((receipt) => receipt.status === "failed")).toEqual([]);
    for (const name of ["a", "b"]) {
      const mine = receipts.filter((receipt) => receipt.command_id === `seize-attack-${name}`);
      expect(mine.map((receipt) => receipt.status)).toEqual(["accepted", "completed"]);
      expect(mine[1]!.tick_id).toBe(taken);
      expect(mine[0]!.tick_id).toBeLessThan(taken);
      expect(
        receipts.filter((receipt) => receipt.command_id === `seize-spawn-${name}`),
      ).toMatchObject([
        { status: "accepted", reason: `g-seize-spawn-${name}` },
        { status: "completed", reason: `g-seize-spawn-${name}` },
      ]);
    }
  });

  it("reports both squads idle and at full strength in the tick the base is friendly", () => {
    const taken = ticks.find((tick) => targetAt(tick)?.status === "friendly")!;
    const groups =
      taken.type === "full" ? taken.snapshot.friendly_groups : taken.changes.groups_upserted;
    expect(
      groups.map((group) => ({ id: group.id, status: group.status, strength: group.strength })),
    ).toEqual([
      { id: "g-seize-spawn-a", status: "idle", strength: { current: 6, max: 6 } },
      { id: "g-seize-spawn-b", status: "idle", strength: { current: 6, max: 6 } },
    ]);
  });
});
