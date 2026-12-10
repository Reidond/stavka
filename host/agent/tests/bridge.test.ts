import { describe, expect, it } from "vitest";

import { applyBridgeLine, type BridgeScan, continueScan, UNKNOWN_BRIDGE } from "../src/bridge";
import { lastPlayerCount } from "../src/log-lines";
import type { RawLogLine } from "../src/podman";

/** Lines as the 1.9.0.47 server on the host writes them, Podman's timestamp split off. */
const ENABLED = "  SCRIPT       : [Stavka] Authority bridge enabled; protocol 1.";
const EPOCH = "  SCRIPT       : [Stavka] Mission epoch 1796926371.";
const CONNECTED = "SCRIPT       : [Stavka] Commander connected.";
const TERRAIN = "SCRIPT       : [Stavka] Native terrain accepted.";
const FIRST = "SCRIPT       : [Stavka] First snapshot acknowledged.";
const ACK = "SCRIPT       : [Stavka] Snapshot acknowledged: tick=60";
const ORDERS = "SCRIPT       : [Stavka] Commander orders received: 2";
const ORDER =
  "SCRIPT       : [Stavka] Order c1796927291-63: defend_group group=g-c1796927291-61 at=1158,3282.";
const RETRY = "SCRIPT    (W): [Stavka] Request failed; retry in 4 seconds.";
const REJECTED =
  "SCRIPT    (W): [Stavka] Request rejected: path=/api/connect tick=0 chars=412 status=401";
const stopped = (code: number) =>
  `SCRIPT    (E): [Stavka] Bridge stopped after HTTP ${code}; inspect server configuration.`;
const STATS =
  "  DEFAULT      : FPS: 60.0, frame time (avg: 16.7 ms, min: 16.2 ms, max: 17.8 ms, mean: 16.7 ms, median: 16.5 ms), Mem: 207974 kB, Player: 0, AI: 54, AIChar: 42, Veh: 0 (3), Proj (S: 0, M: 0, G: 0 | 0), Streaming(Dynam: 658, Static: 2000)";

const at = (texts: ReadonlyArray<string>, start = 1000): Array<RawLogLine> =>
  texts.map((text, index) => ({ atMs: start + index, text }));
const fold = (texts: ReadonlyArray<string>) => at(texts).reduce(applyBridgeLine, UNKNOWN_BRIDGE);

describe("bridge state from the server log", () => {
  it("is unknown until the addon says something", () => {
    expect(fold([STATS, "ENGINE       : Game successfully created."])).toEqual(UNKNOWN_BRIDGE);
  });

  it("is connecting from the start of the bridge, with the mission epoch", () => {
    expect(fold([ENABLED, EPOCH])).toEqual({
      state: "connecting",
      mission_epoch: 1796926371,
      stopped_http_status: null,
      stopped_reason: null,
      last_line_at_ms: 1001,
    });
    // A request that failed and will be retried is still connecting.
    expect(fold([ENABLED, EPOCH, RETRY]).state).toBe("connecting");
  });

  it("is connected once the Commander accepted it, and stays so while it answers", () => {
    const bridge = fold([ENABLED, EPOCH, CONNECTED, TERRAIN, FIRST, ORDER, ORDERS, STATS, ACK]);
    expect(bridge).toMatchObject({
      state: "connected",
      mission_epoch: 1796926371,
      stopped_http_status: null,
      // The acknowledgement, not the order or the statistics line.
      last_line_at_ms: 1008,
    });
    expect(fold([ENABLED, EPOCH, CONNECTED, RETRY]).state).toBe("connected");
  });

  it("is stopped with the HTTP status once the addon gives up", () => {
    for (const code of [400, 401, 403, 409]) {
      expect(fold([ENABLED, EPOCH, CONNECTED, FIRST, REJECTED, stopped(code)])).toEqual({
        state: "stopped",
        mission_epoch: 1796926371,
        stopped_http_status: code,
        stopped_reason: `Bridge stopped after HTTP ${code}; inspect server configuration.`,
        last_line_at_ms: 1005,
      });
    }
    // Stopped before it ever connected.
    expect(fold([ENABLED, EPOCH, REJECTED, stopped(401)])).toMatchObject({
      state: "stopped",
      stopped_http_status: 401,
    });
  });

  it("is stopped without a status for the addon's other stops", () => {
    for (const reason of [
      "Terrain extraction failed; bridge stopped. Check world bounds and resolution.",
      "Empty protocol envelope; bridge stopped before POST. Tick 12",
      "Protocol envelope exceeds native REST limit; bridge stopped.",
      "REST headers rejected.",
      "Profile refused: origin is not acceptable; bridge disabled.",
    ]) {
      expect(fold([ENABLED, EPOCH, `SCRIPT    (E): [Stavka] ${reason}`]), reason).toMatchObject({
        state: "stopped",
        stopped_http_status: null,
        stopped_reason: reason,
      });
    }
  });

  it("starts over when the mission restarts in the same process", () => {
    const bridge = fold([
      ENABLED,
      EPOCH,
      stopped(409),
      ENABLED,
      "  SCRIPT       : [Stavka] Mission epoch 1796926494.",
    ]);
    expect(bridge).toEqual({
      state: "connecting",
      mission_epoch: 1796926494,
      stopped_http_status: null,
      stopped_reason: null,
      last_line_at_ms: 1004,
    });
  });

  it("reads the addon's lines only where the server writes them", () => {
    const spoofed = [
      "NETWORK      : chat: [Stavka] Commander connected.",
      "SCRIPT       : player said [Stavka] Bridge stopped after HTTP 401",
    ];
    expect(fold(spoofed)).toEqual(UNKNOWN_BRIDGE);
    expect(fold([ENABLED, EPOCH, CONNECTED, ...spoofed]).state).toBe("connected");
  });
});

describe("continuing a scan", () => {
  const STARTED = 500;

  it("applies only what was written since the last read", () => {
    const first = continueScan(null, STARTED, at([ENABLED, EPOCH, CONNECTED]), 100);
    expect(first).toMatchObject({ started_at_ms: STARTED, scanned_to_ms: 1002 });
    expect(first.bridge.state).toBe("connected");
    // The same window again, as a second status read a moment later sees it.
    expect(continueScan(first, STARTED, at([ENABLED, EPOCH, CONNECTED]), 100)).toEqual(first);
    // The start lines have left the window; the stop is new.
    const later = continueScan(first, STARTED, at([STATS, stopped(401)], 2000), 100);
    expect(later.bridge).toMatchObject({
      state: "stopped",
      mission_epoch: 1796926371,
      stopped_http_status: 401,
    });
    expect(later.scanned_to_ms).toBe(2001);
    // Nothing new: the stop stands.
    expect(continueScan(later, STARTED, at([STATS], 2002), 100).bridge.state).toBe("stopped");
  });

  it("starts from nothing for another server process", () => {
    const old: BridgeScan = {
      started_at_ms: STARTED,
      scanned_to_ms: 9000,
      bridge: { ...UNKNOWN_BRIDGE, state: "stopped", stopped_http_status: 409, mission_epoch: 7 },
    };
    const restarted = continueScan(old, 10_000, at([STATS], 10_100), 100);
    expect(restarted).toEqual({
      started_at_ms: 10_000,
      scanned_to_ms: 10_100,
      bridge: UNKNOWN_BRIDGE,
    });
  });

  it("does not keep a state across lines it missed", () => {
    const first = continueScan(null, STARTED, at([ENABLED, EPOCH, CONNECTED]), 100);
    // A full window that starts after the last line read: something was missed.
    const silent = continueScan(first, STARTED, at([STATS, STATS, STATS], 5000), 3);
    expect(silent.bridge).toEqual({ ...UNKNOWN_BRIDGE, mission_epoch: 1796926371 });
    // What the window does show still counts.
    const answered = continueScan(first, STARTED, at([STATS, ACK, STATS], 5000), 3);
    expect(answered.bridge).toMatchObject({ state: "connected", mission_epoch: 1796926371 });
    // A window that is not full missed nothing.
    expect(continueScan(first, STARTED, at([STATS, STATS], 5000), 3).bridge.state).toBe(
      "connected",
    );
  });
});

describe("player count", () => {
  it("reads the statistics line of 1.9.0.47", () => {
    expect(lastPlayerCount(at([STATS]))).toBe(0);
    expect(lastPlayerCount(at([STATS, STATS.replace("Player: 0", "Player: 12"), ORDER]))).toBe(12);
  });

  it("is null without a statistics line, whatever else mentions players", () => {
    expect(lastPlayerCount([])).toBeNull();
    expect(
      lastPlayerCount(
        at([
          ENABLED,
          "SCRIPT       : Player: 3 joined",
          "NETWORK      : Players connected: 2 / 64",
          "DEFAULT      : chat FPS: 60.0, Player: 9",
        ]),
      ),
    ).toBeNull();
  });
});
