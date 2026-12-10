import { describe, expect, it } from "vitest";

import { bytes, span } from "../src/ui/format";
import {
  bridgeView,
  buildSource,
  defaultLogFilter,
  isActive,
  logQuery,
  parseSlug,
  parseWaitSeconds,
  runElapsedMs,
  runSummary,
} from "../src/ui/host-view";
import { buildList, checkRun, serverStatus } from "./harness";

describe("Host page: the Stavka bridge", () => {
  const bridge = {
    state: "connected" as const,
    mission_epoch: 1796926371,
    stopped_http_status: null,
    stopped_reason: null,
    last_line_at_ms: 1_796_923_300_000,
  };

  it("shows the state and the epoch the host reports", () => {
    expect(bridgeView({ ...serverStatus, bridge })).toEqual({
      tone: "green",
      label: "Connected",
      epoch: 1796926371,
      lastLineAtMs: 1_796_923_300_000,
      stopped: null,
    });
    expect(
      bridgeView({ ...serverStatus, bridge: { ...bridge, state: "connecting" } }),
    ).toMatchObject({ tone: "orange", label: "Connecting", epoch: 1796926371 });
    expect(
      bridgeView({
        ...serverStatus,
        bridge: { ...bridge, state: "unknown", mission_epoch: null, last_line_at_ms: null },
      }),
    ).toEqual({
      tone: "neutral",
      label: "Unknown",
      epoch: null,
      lastLineAtMs: null,
      stopped: null,
    });
    expect(bridgeView({ ...serverStatus, state: "stopped", bridge: null }).label).toBe(
      "Server not running",
    );
  });

  it("explains a stop by its HTTP status", () => {
    const stopped = (status: number | null, reason: string) =>
      bridgeView({
        ...serverStatus,
        bridge_connected: false,
        bridge: {
          ...bridge,
          state: "stopped",
          stopped_http_status: status,
          stopped_reason: reason,
        },
      });
    const refused = stopped(401, "Bridge stopped after HTTP 401; inspect server configuration.");
    expect(refused).toMatchObject({ tone: "red", label: "Stopped after HTTP 401" });
    expect(refused.stopped?.title).toBe("The Stavka bridge stopped after HTTP 401");
    expect(refused.stopped?.explanation).toContain("credentials");
    expect(refused.stopped?.explanation).toContain("until the server is restarted");
    expect(stopped(403, "x").stopped?.explanation).toContain("Access policy");
    expect(stopped(409, "x").stopped?.explanation).toContain("replayed mission epoch");
    expect(stopped(400, "x").stopped?.explanation).toContain("body the Commander refused");
    const other = stopped(null, "REST headers rejected.");
    expect(other.label).toBe("Stopped");
    expect(other.stopped?.explanation).toContain("REST headers rejected.");
  });

  it("does not call an older agent's marker a live connection", () => {
    expect(bridgeView(serverStatus).label).toBe("Connected at some point since the last start");
    expect(bridgeView({ ...serverStatus, bridge_connected: false })).toMatchObject({
      tone: "orange",
      label: "Not connected since the last start",
    });
    expect(bridgeView({ ...serverStatus, bridge_connected: null }).label).toBe("Unknown");
  });
});

describe("Host page: what it asks the host for", () => {
  it("reads the server's errors only, bounded, until the operator widens it", () => {
    expect(logQuery(defaultLogFilter)).toEqual({
      ok: true,
      query: { source: "server", level: "error", limit: 100 },
    });
  });

  it("keeps a log request inside the agent's bounds", () => {
    const wide = logQuery({
      ...defaultLogFilter,
      limit: 100_000,
      contains: `  ${"x".repeat(300)}`,
    });
    expect(wide).toEqual({
      ok: true,
      query: { source: "server", level: "error", limit: 500, contains: "x".repeat(128) },
    });
    expect(logQuery({ ...defaultLogFilter, limit: 0 })).toMatchObject({ query: { limit: 1 } });
  });

  it("does not ask for a check's log without a valid run id", () => {
    const check = { ...defaultLogFilter, source: "check" as const };
    expect(logQuery(check).ok).toBe(false);
    expect(logQuery({ ...check, runId: "../../etc" }).ok).toBe(false);
    expect(logQuery({ ...check, runId: " run-1 " })).toEqual({
      ok: true,
      query: { source: "check", level: "error", limit: 100, run_id: "run-1" },
    });
  });

  it("accepts only ids the agent can turn into a name", () => {
    expect(parseSlug(" 20261210-8d51e4f ")).toBe("20261210-8d51e4f");
    for (const bad of ["", "a b", "../x", "a..b", "-leading", "x".repeat(65), "a/b"]) {
      expect(parseSlug(bad), bad).toBeUndefined();
    }
  });

  it("says where a build came from only as far as its upload recorded", () => {
    const [recorded, bare] = buildList.builds;
    if (recorded === undefined || bare === undefined) throw new Error("two builds expected");
    expect(buildSource(recorded)).toBe("06cc0c1b7960, dirty");
    expect(buildSource({ ...recorded, dirty: false, label: "night build" })).toBe(
      "06cc0c1b7960 · night build",
    );
    expect(buildSource({ ...bare, label: "by hand" })).toBe("by hand");
    expect(buildSource(bare)).toBeNull();
  });

  it("accepts a bridge wait of 0 to 300 whole seconds", () => {
    expect(parseWaitSeconds("0")).toBe(0);
    expect(parseWaitSeconds("300")).toBe(300);
    for (const bad of ["", " ", "301", "-1", "1.5", "soon"]) {
      expect(parseWaitSeconds(bad), bad).toBeUndefined();
    }
  });
});

describe("Host page: what it says about a check run", () => {
  it("summarises a finished run by what failed", () => {
    expect(runSummary(checkRun)).toBe("1 diagnostic, 1 of 1 assertion failed");
    expect(runSummary({ ...checkRun, message: "the image has no check command" })).toBe(
      "the image has no check command",
    );
    expect(
      runSummary({
        ...checkRun,
        diagnostics: [],
        assertions: [
          { name: "a", passed: true, message: null },
          { name: "b", passed: true, message: null },
        ],
      }),
    ).toBe("2 assertions passed");
  });

  it("knows a run in progress from a finished one", () => {
    const queued = {
      ...checkRun,
      status: "queued" as const,
      started_at_ms: null,
      finished_at_ms: null,
      diagnostics: [],
      assertions: [],
    };
    expect(isActive(queued)).toBe(true);
    expect(runSummary(queued)).toBe("In progress");
    expect(runElapsedMs(queued, 5000)).toBeNull();
    const running = { ...queued, status: "running" as const, started_at_ms: 1000 };
    expect(runElapsedMs(running, 5000)).toBe(4000);
    expect(isActive(checkRun)).toBe(false);
    expect(runElapsedMs(checkRun, 0)).toBe(94_000);
  });

  it("formats uptime and disk sizes", () => {
    expect(span(42)).toBe("42 s");
    expect(span(725)).toBe("12 min 5 s");
    expect(span(5400)).toBe("1 h 30 min");
    expect(span(187_200)).toBe("2 d 4 h");
    expect(bytes(512)).toBe("512 B");
    expect(bytes(1536)).toBe("1.5 KB");
    expect(bytes(200 * 1024 ** 3)).toBe("200.0 GB");
  });
});
