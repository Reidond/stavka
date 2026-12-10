import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  CheckRun,
  DoctorReport,
  HostAgentAuth,
  HostApi,
  InstallAddonRequest,
  LogPage,
  LogQuery,
  type ServerStatus,
  ServerStatus as ServerStatusSchema,
  Slug,
  StartCheckRequest,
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
      "checks.getCheck GET /v1/checks/:run_id",
      "checks.listChecks GET /v1/checks",
      "checks.startCheck POST /v1/checks",
      "observe.doctor GET /v1/doctor",
      "observe.logs GET /v1/logs",
      "server.installAddon POST /v1/server/addon",
      "server.restart POST /v1/server/restart",
      "server.start POST /v1/server/start",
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
