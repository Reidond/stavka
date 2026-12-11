import { CHECK_SCENARIO_NAMES, runScenario } from "@stavka/host-api";
import { describe, expect, it } from "vitest";

import { bytes, span } from "../src/ui/format";
import {
  bridgeView,
  buildSource,
  checkChoices,
  checkNote,
  defaultLogFilter,
  hostLayout,
  isActive,
  logQuery,
  parseSlug,
  parseWaitSeconds,
  runElapsedMs,
  runSummary,
  runTiming,
} from "../src/ui/host-view";
import { field } from "../src/ui/kit/form";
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

  it("offers every scenario of the contract's list with what it does and how long it takes", () => {
    expect(checkChoices.map((choice) => choice.value)).toEqual(CHECK_SCENARIO_NAMES);
    for (const choice of checkChoices) {
      expect(choice.description.length, choice.value).toBeGreaterThan(10);
      expect(choice.description, choice.value).not.toMatch(/[.\n]$/);
      expect(choice.aside, choice.value).toMatch(/^about \d/);
    }
    const chain = checkChoices.find((choice) => choice.value === "chain");
    expect(chain).toMatchObject({ label: "chain", aside: "about 3 min 10 s" });
    expect(checkNote("chain")).toBe(
      "Usually about 3 min 10 s; ended as a timeout after 8 min 0 s. The container has no network.",
    );
    expect(checkNote("seize")).toContain("ended as a timeout after 6 min 40 s");
    expect(checkNote("seize")).toContain("outbound network only and no published port");
    expect(checkNote("compile")).toContain(
      "Usually about 5 s; ended as a timeout after 2 min 30 s",
    );
  });

  it("names a run by its scenario, and by its kind for a host that reports none", () => {
    expect(runScenario(checkRun)).toBe("smoke");
    expect(runScenario({ ...checkRun, scenario: "seize" })).toBe("seize");
    const running = {
      ...checkRun,
      scenario: "chain",
      status: "running" as const,
      started_at_ms: 1000,
      finished_at_ms: null,
    };
    expect(runTiming(running, 61_000)).toBe("running 1 min 0 s, usually about 3 min 10 s");
    // A scenario this build of the app does not know is still shown.
    expect(runTiming({ ...running, scenario: "combat" }, 61_000)).toBe("running 1 min 0 s");
    expect(runTiming(checkRun, 0)).toBe("took 1 min 34 s");
    expect(runTiming({ ...running, started_at_ms: null }, 0)).toBe("not started");
  });

  it("keeps what the page positions absolutely inside its scrolling panes", () => {
    // Computed layout cannot be measured here (no browser in these tests);
    // this holds the classes the layout depends on. See `hostLayout`.
    const classes = (names: string) => names.split(" ");
    for (const [name, box] of Object.entries(hostLayout)) {
      expect(classes(box), name).toContain("relative");
      expect(classes(box), name).toContain("min-w-0");
    }
    // One column: the grid is the pane. Three columns: each column is.
    expect(classes(hostLayout.grid)).toEqual(
      expect.arrayContaining([
        "min-h-0",
        "flex-1",
        "overflow-auto",
        "xl:overflow-hidden",
        "xl:grid-rows-[minmax(0,1fr)]",
      ]),
    );
    expect(classes(hostLayout.column)).toEqual(
      expect.arrayContaining(["xl:min-h-0", "xl:overflow-auto"]),
    );
    expect(classes(hostLayout.logColumn)).toContain("xl:min-h-0");
    expect(classes(field)).toContain("relative");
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
