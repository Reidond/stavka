import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  bridgeStopCause,
  bridgeStopMessage,
  Build,
  BuildList,
  CHECK_OUTER_GRACE_SECONDS,
  CHECK_SCENARIO_NAMES,
  CHECK_SCENARIOS,
  CheckRun,
  checkScenario,
  expectedDuration,
  DoctorReport,
  HostAgentAuth,
  HostApi,
  InstallAddonRequest,
  InstallProgress,
  InstallState,
  LogPage,
  LogQuery,
  LONGEST_CHECK_SECONDS,
  runScenario,
  type ServerStatus,
  ServerStatus as ServerStatusSchema,
  Slug,
  StartCheckRequest,
  startCheckRequest,
} from "../src";

const strict = { onExcessProperty: "error" } as const;
const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as never, strict)(value));

const server: ServerStatus = {
  state: "running",
  container: "reforger-server",
  image: "localhost/stavka/reforger-server:1.9.0.52",
  game_version: "1.9.0.52",
  addon_build: "b-20261210-1",
  started_at_ms: 1_788_645_000_000,
  uptime_seconds: 160,
  player_count: 0,
  bridge_connected: true,
  checked_at_ms: 1_788_645_160_000,
};

describe("host agent contract", () => {
  it("exposes exactly the listed operations", () => {
    const endpoints = Object.values(HostApi.groups).flatMap((group) =>
      Object.entries(group.endpoints).map(
        ([name, endpoint]) => `${group.identifier}.${name} ${endpoint.method} ${endpoint.path}`,
      ),
    );
    expect(endpoints.sort()).toEqual([
      "builds.listBuilds GET /v1/builds",
      "checks.getCheck GET /v1/checks/:run_id",
      "checks.listChecks GET /v1/checks",
      "checks.startCheck POST /v1/checks",
      "observe.doctor GET /v1/doctor",
      "observe.logs GET /v1/logs",
      "server.installAddon POST /v1/server/addon",
      "server.installState GET /v1/server/addon",
      "server.restart POST /v1/server/restart",
      "server.start POST /v1/server/start",
      "server.startInstall POST /v1/server/addon/start",
      "server.status GET /v1/server",
      "server.stop POST /v1/server/stop",
    ]);
  });

  it("puts the bearer middleware on every endpoint", () => {
    for (const group of Object.values(HostApi.groups)) {
      for (const endpoint of Object.values(group.endpoints)) {
        expect([...endpoint.middlewares]).toContain(HostAgentAuth);
      }
    }
  });

  it("accepts a status with unknown values as null and rejects omitted ones", () => {
    expect(accepts(ServerStatusSchema, server)).toBe(true);
    expect(
      accepts(ServerStatusSchema, {
        ...server,
        state: "missing",
        image: null,
        game_version: null,
        addon_build: null,
        started_at_ms: null,
        uptime_seconds: null,
        player_count: null,
        bridge_connected: null,
      }),
    ).toBe(true);
    const { player_count: _omitted, ...withoutPlayers } = server;
    expect(accepts(ServerStatusSchema, withoutPlayers)).toBe(false);
    expect(accepts(ServerStatusSchema, { ...server, state: "paused" })).toBe(false);
  });

  it("adds the bridge's state to a status without breaking older callers", () => {
    const bridge = {
      state: "stopped",
      mission_epoch: 1796926371,
      stopped_http_status: 401,
      stopped_reason: "Bridge stopped after HTTP 401; inspect server configuration.",
      last_line_at_ms: 1_788_645_100_000,
    };
    // An agent older than the field omits it; a server that is not running has none.
    expect(accepts(ServerStatusSchema, server)).toBe(true);
    expect(accepts(ServerStatusSchema, { ...server, bridge: null })).toBe(true);
    expect(accepts(ServerStatusSchema, { ...server, bridge_connected: false, bridge })).toBe(true);
    for (const state of ["connecting", "connected", "unknown"]) {
      expect(
        accepts(ServerStatusSchema, {
          ...server,
          bridge: { ...bridge, state, stopped_http_status: null, stopped_reason: null },
        }),
        state,
      ).toBe(true);
    }
    expect(accepts(ServerStatusSchema, { ...server, bridge: { ...bridge, state: "up" } })).toBe(
      false,
    );
    const { mission_epoch: _omitted, ...withoutEpoch } = bridge;
    expect(accepts(ServerStatusSchema, { ...server, bridge: withoutEpoch })).toBe(false);
    // A caller built before the field ignores it, as every decoder of this contract does.
    const decoded = Schema.decodeUnknownSync(ServerStatusSchema)({
      ...server,
      bridge,
      a_later_field: 1,
    });
    expect(decoded.bridge_connected).toBe(true);
  });

  it("names the usual cause of each bridge stop", () => {
    expect(bridgeStopCause(401)).toContain("credentials");
    expect(bridgeStopCause(403)).toContain("Access policy");
    expect(bridgeStopCause(409)).toContain("replayed mission epoch");
    expect(bridgeStopCause(400)).toContain("body the Commander refused");
    expect(bridgeStopCause(404)).toContain("client error");
    const stopped = {
      state: "stopped" as const,
      mission_epoch: 3,
      stopped_http_status: 409,
      stopped_reason: "Bridge stopped after HTTP 409; inspect server configuration.",
      last_line_at_ms: null,
    };
    expect(bridgeStopMessage(stopped)).toMatch(/^The bridge stopped after HTTP 409\. Usual cause/);
    expect(
      bridgeStopMessage({
        ...stopped,
        stopped_http_status: null,
        stopped_reason: "REST headers rejected.",
      }),
    ).toBe("The bridge stopped: REST headers rejected.");
  });

  it("keeps identifiers safe to use as file and container names", () => {
    for (const good of ["b-20261210-1", "0a1b2c3d", "run_7.smoke"]) {
      expect(accepts(Slug, good)).toBe(true);
    }
    for (const bad of ["", "../etc", "a/b", "a b", "-rf", "a..b", "a;b", "$(x)", "x".repeat(65)]) {
      expect(accepts(Slug, bad)).toBe(false);
    }
  });

  it("bounds the install wait and the check kinds", () => {
    expect(accepts(InstallAddonRequest, { build: "b1" })).toBe(true);
    expect(accepts(InstallAddonRequest, { build: "b1", wait_seconds: 300 })).toBe(true);
    expect(accepts(InstallAddonRequest, { build: "b1", wait_seconds: 301 })).toBe(false);
    expect(accepts(InstallAddonRequest, { build: "b1", command: "sh" })).toBe(false);
    expect(accepts(StartCheckRequest, { kind: "smoke" })).toBe(true);
    expect(accepts(StartCheckRequest, { kind: "compile", build: "b1" })).toBe(true);
    expect(accepts(StartCheckRequest, { kind: "shell" })).toBe(false);
  });

  it("offers every scenario of the one list, each with a limit that fits it", () => {
    expect(CHECK_SCENARIO_NAMES).toEqual(CHECK_SCENARIOS.map((scenario) => scenario.name));
    expect(new Set(CHECK_SCENARIO_NAMES).size).toBe(CHECK_SCENARIOS.length);
    for (const scenario of CHECK_SCENARIOS) {
      const request = startCheckRequest(scenario.name);
      expect(accepts(StartCheckRequest, request), scenario.name).toBe(true);
      // An agent from before scenarios reads `kind` alone and must find one it knows.
      expect(request.kind).toBe(scenario.name === "compile" ? "compile" : "smoke");
      expect(accepts(Slug, scenario.name), scenario.name).toBe(true);
      expect(scenario.summary.length, scenario.name).toBeLessThanOrEqual(90);
      expect(scenario.summary, scenario.name).not.toContain("\n");
      // Room for a slow run: the limit is at least the usual duration plus
      // 120 s and plus 20 %.
      expect(scenario.timeout_seconds, scenario.name).toBeGreaterThanOrEqual(
        Math.max(scenario.expected_seconds + 120, scenario.expected_seconds * 1.2),
      );
      expect(checkScenario(scenario.name)).toBe(scenario);
    }
    expect(checkScenario("shell")).toBeUndefined();
    expect(accepts(StartCheckRequest, { kind: "smoke", scenario: "shell" })).toBe(false);
    expect(startCheckRequest("chain", "b1")).toEqual({
      kind: "smoke",
      scenario: "chain",
      build: "b1",
    });
    expect(LONGEST_CHECK_SECONDS).toBe(800 + CHECK_OUTER_GRACE_SECONDS);
    expect([5, 85, 120, 190].map(expectedDuration)).toEqual([
      "about 5 s",
      "about 1 min 25 s",
      "about 2 min",
      "about 3 min 10 s",
    ]);
  });

  it("names only scenarios the image's check command takes", () => {
    // The image's `check` is the implementation; this list is what is offered.
    const script = readFileSync(
      fileURLToPath(new URL("../../../host/reforger/check.sh", import.meta.url)),
      "utf8",
    );
    const accepted = /case "\$scenario" in ([a-z|]+)\) ;;/.exec(script)?.[1]?.split("|") ?? [];
    expect(accepted.length).toBeGreaterThan(0);
    for (const name of CHECK_SCENARIO_NAMES) expect(accepted, name).toContain(name);
  });

  it("describes a build with what its upload recorded, or null", () => {
    const build = {
      build: "b-20261210T173044-06cc0c1b7960",
      created_at_ms: 1_796_923_844_000,
      size_bytes: 104_000,
      installed: true,
      commit: "06cc0c1b7960",
      label: null,
      dirty: false,
    };
    expect(accepts(Build, build)).toBe(true);
    expect(accepts(Build, { ...build, commit: null, dirty: null })).toBe(true);
    expect(accepts(Build, { ...build, build: "../x" })).toBe(false);
    expect(accepts(Build, { ...build, size_bytes: -1 })).toBe(false);
    const { installed: _omitted, ...withoutMark } = build;
    expect(accepts(Build, withoutMark)).toBe(false);
    expect(accepts(BuildList, { builds: [build], truncated: false, keep: 5 })).toBe(true);
    expect(accepts(BuildList, { builds: [], truncated: false, keep: 0 })).toBe(true);
    expect(accepts(BuildList, { builds: [] })).toBe(false);
  });

  it("carries an install from running to one of three ends", () => {
    const running = {
      build: "b-1",
      status: "running",
      wait_seconds: 90,
      started_at_ms: 1_788_645_000_000,
      finished_at_ms: null,
      waited_ms: null,
      message: null,
    };
    expect(accepts(InstallState, running)).toBe(true);
    for (const status of ["connected", "installed", "failed"]) {
      expect(
        accepts(InstallState, {
          ...running,
          status,
          finished_at_ms: 1_788_645_030_000,
          waited_ms: 30_000,
          message: status === "failed" ? "Podman refused to restart the server" : null,
        }),
      ).toBe(true);
    }
    expect(accepts(InstallState, { ...running, status: "queued" })).toBe(false);
    expect(accepts(InstallProgress, { install: null })).toBe(true);
    expect(accepts(InstallProgress, { install: running })).toBe(true);
    expect(accepts(InstallProgress, {})).toBe(false);
  });

  it("carries a check result with diagnostics, assertions and timings", () => {
    const run = {
      run_id: "r-1788645000-ab12",
      kind: "smoke",
      status: "failed",
      build: null,
      created_at_ms: 1_788_645_000_000,
      started_at_ms: 1_788_645_001_000,
      finished_at_ms: 1_788_645_090_000,
      message: null,
      source_hash: "9f2c",
      game_version: "1.9.0.52",
      diagnostics: [
        { file: "Scripts/Game/Stavka/StavkaWire.c", line: 41, message: "Unknown type 'Foo'" },
      ],
      assertions: [{ name: "connect body", passed: false, message: "missing mission_epoch" }],
      timings: [{ step: "compile", ms: 28_000 }],
    };
    expect(accepts(CheckRun, run)).toBe(true);
    expect(accepts(CheckRun, { ...run, status: "skipped" })).toBe(false);
    expect(accepts(CheckRun, { ...run, status: "queued", finished_at_ms: null })).toBe(true);
    // A run recorded before scenarios had names has none: its scenario is its kind.
    expect(runScenario(run as CheckRun)).toBe("smoke");
    const chain = { ...run, scenario: "chain", timeout_seconds: 480 };
    expect(accepts(CheckRun, chain)).toBe(true);
    expect(runScenario(chain as CheckRun)).toBe("chain");
    // A scenario newer than this copy of the list is still a readable run.
    expect(accepts(CheckRun, { ...run, scenario: "not-listed-yet" })).toBe(true);
  });

  it("decodes the log query from strings and bounds it", () => {
    const query = Schema.Struct(LogQuery);
    const decode = Schema.decodeUnknownExit(query, strict);
    expect(accepts(query, {})).toBe(true);
    const full = decode({ source: "check", level: "all", limit: "500", run_id: "r1" });
    expect(Exit.isSuccess(full) && full.value.limit).toBe(500);
    expect(accepts(query, { limit: "501" })).toBe(false);
    expect(accepts(query, { limit: "0" })).toBe(false);
    expect(accepts(query, { limit: "1.5" })).toBe(false);
    expect(accepts(query, { level: "debug" })).toBe(false);
    expect(accepts(query, { source: "host" })).toBe(false);
    expect(accepts(query, { run_id: "../x" })).toBe(false);
    expect(
      accepts(LogPage, {
        source: "server",
        level: "error",
        lines: [{ at_ms: null, level: "error", text: "SCRIPT (E): boom" }],
        truncated: false,
      }),
    ).toBe(true);
  });

  it("describes the host in a doctor report", () => {
    const report = {
      ok: false,
      checked_at_ms: 1_788_645_160_000,
      agent_version: "0.1.0",
      podman_version: "5.6.2",
      game_version: null,
      disk: { path: "/data", free_bytes: 1_900_000_000_000, total_bytes: 2_000_000_000_000 },
      containers: [
        {
          name: "reforger-test-r1",
          image: "localhost/stavka/reforger-server:dev",
          state: "exited",
          created_at_ms: 1_788_000_000_000,
          stale: true,
        },
      ],
      locks: [{ name: "mod-check", holder: "r1", held_since_ms: 1_788_000_000_000 }],
      findings: [{ name: "stale-containers", status: "failed", message: "1 stale container" }],
    };
    expect(accepts(DoctorReport, report)).toBe(true);
    expect(accepts(DoctorReport, { ...report, disk: null, podman_version: null })).toBe(true);
    expect(accepts(DoctorReport, { ...report, findings: [{ name: "x", status: "bad" }] })).toBe(
      false,
    );
  });
});
