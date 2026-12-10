import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect, Result } from "effect";
import { describe, expect, it } from "vitest";

import {
  computeMapContentHash,
  decodeConnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  GAME_CONTENT_TYPE,
  type GameBodyError,
  KNOWN_FAILURE_REASONS,
  type TickRequest,
} from "../src";

/**
 * The 43 bodies the shipped addon posted on game 1.9.0.47, read in place from
 * `host/captures` and decoded with the real body codecs: the bytes as they
 * were written, in the order `index.json` gives, with nothing added.
 */
const directory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures/arma-1.9.0.47",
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

describe("engine captures from Arma Reforger 1.9.0.47", () => {
  it("is the recorded sequence: connect, map, then 41 ticks", () => {
    expect(index.map((entry) => entry.sequence)).toEqual(index.map((_, position) => position));
    expect(index.map((entry) => entry.path)).toEqual([
      "/api/connect",
      "/api/map",
      ...Array.from({ length: 41 }, () => "/api/tick"),
    ]);
    const files = readdirSync(directory)
      .filter((name) => name !== "index.json")
      .sort();
    expect(files).toEqual(index.map((entry) => entry.file));
  });

  it("reads the bytes the index describes", () => {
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
    expect(decode).toBeDefined();
    const decoded = outcome<{ readonly session_id: string }>(decode(bytesOf(entry)));
    expect(typeof decoded === "string" ? decoded : "decoded").toBe("decoded");
    expect(decoded).toMatchObject({
      protocol_version: 1,
      session_id: "check-capture",
      faction: "OPFOR",
      mission_epoch: 1,
    });
  });

  it("carries the terrain hash the engine computed, over a grid with cells left out", () => {
    const { briefing } = Effect.runSync(decodeMapRequest(bytesOf(index[1]!)));
    expect(briefing.content_hash).toBe(computeMapContentHash(briefing));
    expect(briefing).toMatchObject({ grid_width: 16, grid_height: 16, key_features: [] });
    // `StavkaTerrain.Upload` skips cells with no surface: the last row is absent.
    expect(briefing.terrain_grid).toHaveLength(240);
    expect(briefing.terrain_grid.some((cell) => cell.grid[1] === 15)).toBe(false);
  });

  it("numbers ticks from 0 without gaps and bases every delta on the tick before it", () => {
    expect(ticks.map((tick) => tick.tick_id)).toEqual(ticks.map((_, position) => position));
    for (const tick of ticks) {
      if (tick.type === "delta") expect(tick.since_tick).toBe(tick.tick_id - 1);
    }
    expect(ticks.filter((tick) => tick.type === "full").map((tick) => tick.tick_id)).toEqual([
      0, 12, 13, 24, 36,
    ]);
  });

  it("repeats a created objective in objectives_upserted on every later delta", () => {
    const deltas = ticks.filter((tick) => tick.type === "delta");
    const first = deltas.findIndex((tick) => tick.changes.objectives_upserted.length > 0);
    expect(first).toBeGreaterThan(0);
    const [created] = deltas[first]!.changes.objectives_upserted;
    for (const tick of deltas.slice(first)) {
      expect(tick.changes.objectives_upserted, `tick ${tick.tick_id}`).toEqual([created]);
      expect(tick.changes.objectives_removed).toEqual([]);
    }
  });

  it("reports receipts with the three statuses and only known failure reasons", () => {
    const receipts = ticks.flatMap((tick) => tick.command_results);
    expect(new Set(receipts.map((receipt) => receipt.status))).toEqual(
      new Set(["accepted", "completed", "failed"]),
    );
    for (const receipt of receipts) {
      if (receipt.status === "failed") expect(KNOWN_FAILURE_REASONS).toContain(receipt.reason);
    }
    // A spawn receipt names the new group in `reason`, as `g-<command_id>`.
    expect(receipts.filter((receipt) => receipt.command_id === "capture-spawn")).toEqual([
      { command_id: "capture-spawn", status: "accepted", reason: "g-capture-spawn" },
      { command_id: "capture-spawn", status: "completed", reason: "g-capture-spawn" },
    ]);
  });

  it("still rejects a captured body that was damaged on the way", () => {
    const text = new TextDecoder().decode(bytesOf(index[3]!));
    const damaged: ReadonlyArray<readonly [string, string]> = [
      ["InvalidMessage", text.replace(`"mission_epoch":1,`, "")],
      ["InvalidMessage", text.replace(`"since_tick":0`, `"since_tick":1`)],
      ["InvalidMessage", text.replace(`"sergeant_reports":[]`, `"sergeant_reports":[{}]`)],
      ["InvalidMessage", text.replace(`"status":"accepted"`, `"status":"ignored"`)],
      ["InvalidMessage", text.replace(`"type":"delta"`, `"type":"delta","extra":1`)],
      ["InvalidMessage", text.replace(`2059.000`, `1e7`)],
      ["MalformedBody", text.slice(0, -1)],
      ["MalformedBody", text.replace(`2059.000`, `NaN`)],
    ];
    for (const [tag, body] of damaged) {
      expect(body).not.toBe(text);
      expect(String(outcome(decodeTickRequest(body))).split(":")[0]).toBe(tag);
    }
  });
});

/**
 * The same scripted run on the addon's Conflict world
 * (`Worlds/StavkaConflict_Arland.ent`): the campaign's bases are objectives
 * from the first tick. Read in place from `host/captures`, as above.
 */
const conflictDirectory = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../host/captures/arma-1.9.0.47-conflict",
);
const conflictIndex = JSON.parse(
  readFileSync(resolve(conflictDirectory, "index.json"), "utf8"),
) as ReadonlyArray<IndexEntry>;
const conflictBytes = (entry: IndexEntry): Uint8Array =>
  new Uint8Array(readFileSync(resolve(conflictDirectory, entry.file)));
const conflictTicks: ReadonlyArray<TickRequest> = conflictIndex
  .filter((entry) => entry.path === "/api/tick")
  .map((entry) => Effect.runSync(decodeTickRequest(conflictBytes(entry))));

describe("engine capture of Conflict on Arland, Arma Reforger 1.9.0.47", () => {
  it("is the recorded sequence, byte for byte: connect, map, then 41 ticks", () => {
    expect(conflictIndex.map((entry) => entry.path)).toEqual([
      "/api/connect",
      "/api/map",
      ...Array.from({ length: 41 }, () => "/api/tick"),
    ]);
    const files = readdirSync(conflictDirectory)
      .filter((name) => name !== "index.json")
      .sort();
    expect(files).toEqual(conflictIndex.map((entry) => entry.file));
    for (const entry of conflictIndex) {
      const bytes = conflictBytes(entry);
      expect(bytes.byteLength, entry.file).toBe(entry.body_bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), entry.file).toBe(entry.sha256);
      expect(entry.content_type, entry.file).toBe(GAME_CONTENT_TYPE);
    }
  });

  it.each(conflictIndex.map((entry) => [entry.file, entry] as const))(
    "decodes %s",
    (_file, entry) => {
      const decode = decoders[entry.path as keyof typeof decoders];
      const decoded = outcome<{ readonly session_id: string }>(decode(conflictBytes(entry)));
      expect(typeof decoded === "string" ? decoded : "decoded").toBe("decoded");
      expect(decoded).toMatchObject({ session_id: "check-capture", mission_epoch: 1 });
    },
  );

  it("holds no credential: bodies carry none and the index lists header names only", () => {
    const text = readdirSync(conflictDirectory)
      .map((name) => readFileSync(resolve(conflictDirectory, name), "utf8"))
      .join("\n");
    expect(text).not.toMatch(/bearer\s|check-only-placeholder/i);
    for (const entry of conflictIndex) expect(Object.keys(entry)).not.toContain("headers");
  });

  it("reports the campaign's eight bases as objectives, with owners, from the first tick", () => {
    const [first] = conflictTicks;
    expect(first?.type).toBe("full");
    if (first?.type !== "full") return;
    const { objectives } = first.snapshot;
    expect(objectives.map((objective) => objective.id).sort()).toEqual([
      "base-AirportNorth",
      "base-ArlevilleBase",
      "base-BeauregardBase",
      "base-Farm",
      "base-HQEast",
      "base-HQWest",
      "base-MilitarySouth",
      "base-MossHill",
    ]);
    // The side the commander plays holds its headquarters; every other base has another owner.
    expect(objectives.filter((objective) => objective.status === "friendly")).toEqual([
      {
        id: "base-HQWest",
        name: "Main Operating Base USSR",
        position: [1157.665, 1.156, 3282.457],
        status: "friendly",
        capture_progress: 1,
      },
    ]);
    expect(objectives.filter((objective) => objective.status === "enemy")).toHaveLength(7);
    // Names are the map's own, translated by the server, never a `#AR-` string-table key.
    for (const objective of objectives) {
      expect(objective.name, objective.id).toMatch(/^[A-Z][A-Za-z ]+$/);
      expect(objective.id, objective.id).toMatch(/^base-[A-Za-z0-9_-]+$/);
    }
  });

  it("keeps the eight bases in every full snapshot and removes none", () => {
    const fulls = conflictTicks.filter((tick) => tick.type === "full");
    expect(fulls.map((tick) => tick.tick_id)).toEqual([0, 12, 13, 24, 36]);
    for (const tick of fulls) {
      expect(
        tick.snapshot.objectives.filter((objective) => objective.id.startsWith("base-")),
        `tick ${tick.tick_id}`,
      ).toHaveLength(8);
    }
    for (const tick of conflictTicks) {
      if (tick.type === "delta") expect(tick.changes.objectives_removed).toEqual([]);
    }
  });

  it("returns the receipts of the same script as on the Game Master world", () => {
    const receipts = conflictTicks.flatMap((tick) => tick.command_results);
    expect(receipts.filter((receipt) => receipt.command_id === "capture-spawn")).toEqual([
      { command_id: "capture-spawn", status: "accepted", reason: "g-capture-spawn" },
      { command_id: "capture-spawn", status: "completed", reason: "g-capture-spawn" },
    ]);
    for (const receipt of receipts) {
      if (receipt.status === "failed") expect(KNOWN_FAILURE_REASONS).toContain(receipt.reason);
    }
  });
});
