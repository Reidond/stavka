import { describe, expect, it } from "vitest";

import { bytes, span } from "../src/ui/format";
import {
  buildSource,
  defaultLogFilter,
  isActive,
  logQuery,
  parseSlug,
  parseWaitSeconds,
  runElapsedMs,
  runSummary,
} from "../src/ui/host-view";
import { buildList, checkRun } from "./harness";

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
