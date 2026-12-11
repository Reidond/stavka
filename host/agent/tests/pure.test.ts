import { CHECK_OUTER_GRACE_SECONDS, CHECK_SCENARIOS, scenarioOf } from "@stavka/host-api";
import { describe, expect, it } from "vitest";

import { sameSecret } from "../src/auth";
import { parseCommand, USAGE } from "../src/cli";
import { buildsToPrune, checkLimits, serverState } from "../src/host";
import {
  classify,
  demuxLogStream,
  lastPlayerCount,
  parseTimestamped,
  selectLines,
} from "../src/log-lines";
import { createBody } from "../src/podman-live";
import { buildIdTime } from "../src/store";
import { container } from "./fake-podman";

const frame = (stream: number, text: string): Uint8Array => {
  const payload = new TextEncoder().encode(text);
  const bytes = new Uint8Array(8 + payload.length);
  bytes[0] = stream;
  new DataView(bytes.buffer).setUint32(4, payload.length);
  bytes.set(payload, 8);
  return bytes;
};
const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

describe("builds", () => {
  it("keeps the newest N and whatever is protected", () => {
    const builds = ["b-5", "b-4", "b-3", "b-2", "b-1"];
    expect(buildsToPrune(builds, 2, new Set())).toEqual(["b-3", "b-2", "b-1"]);
    expect(buildsToPrune(builds, 2, new Set(["b-1", "b-3"]))).toEqual(["b-2"]);
    expect(buildsToPrune(builds, 0, new Set(["b-5"]))).toEqual(["b-4", "b-3", "b-2", "b-1"]);
    expect(buildsToPrune(builds, 5, new Set())).toEqual([]);
    expect(buildsToPrune(builds, 99, new Set())).toEqual([]);
    // A negative N is no N: only protected builds are kept.
    expect(buildsToPrune(builds, -3, new Set(["b-2"]))).toEqual(["b-5", "b-4", "b-3", "b-1"]);
    expect(buildsToPrune([], 2, new Set(["b-1"]))).toEqual([]);
  });

  it("reads the upload time from an id of mod:deploy's form only", () => {
    expect(buildIdTime("b-20261210T160509-52a9d4b0c1d2-dirty")).toBe(
      Date.UTC(2026, 11, 10, 16, 5, 9),
    );
    expect(buildIdTime("b-19700101T000000")).toBe(0);
    for (const other of ["20261210-8d51e4f", "b-1", "b-20261210-1", "xb-20261210T160509-a"]) {
      expect(buildIdTime(other), other).toBeNull();
    }
  });

  it("parses the build commands and gives them no arguments", () => {
    for (const name of ["builds", "prune-builds", "install-state"]) {
      expect(parseCommand([name])).toEqual({ name });
      expect(typeof parseCommand([name, "b-1"])).toBe("string");
    }
  });
});

describe("log parsing", () => {
  it("demultiplexes stdout and stderr frames into lines", () => {
    const data = concat(frame(1, "one\ntw"), frame(2, "o\r\n"), frame(1, "three"));
    expect(demuxLogStream(data)).toEqual(["one", "two", "three"]);
  });

  it("drops a trailing partial frame instead of failing", () => {
    const data = concat(frame(1, "whole\n"), frame(1, "partial").subarray(0, 10));
    expect(demuxLogStream(data)).toEqual(["whole"]);
    expect(demuxLogStream(new Uint8Array(3))).toEqual([]);
  });

  it("splits Podman's timestamp from the text", () => {
    expect(parseTimestamped("2026-12-10T17:00:00.123456789+02:00 SCRIPT (E): boom")).toEqual({
      atMs: Date.parse("2026-12-10T15:00:00.123Z"),
      text: "SCRIPT (E): boom",
    });
    expect(parseTimestamped("2026-12-10T15:00:00Z ")).toEqual({
      atMs: Date.parse("2026-12-10T15:00:00Z"),
      text: "",
    });
    expect(parseTimestamped("no timestamp")).toEqual({ atMs: null, text: "no timestamp" });
  });

  it("classifies engine lines", () => {
    expect(classify("SCRIPT    (E): Unknown type 'Foo'")).toBe("error");
    expect(classify("ENGINE (W): slow frame")).toBe("warning");
    expect(classify("[Stavka] Commander connected.")).toBe("info");
    expect(classify("Unhandled exception")).toBe("error");
  });

  it("returns errors only by default bounds, newest kept", () => {
    const raw = Array.from({ length: 10 }, (_, index) => ({
      atMs: 1000 + index,
      text: index % 2 === 0 ? `SCRIPT (E): e${index}` : `info ${index}`,
    }));
    const page = selectLines(raw, {
      level: "error",
      limit: 3,
      sinceMs: undefined,
      contains: undefined,
    });
    expect(page.lines.map((line) => line.text)).toEqual([
      "SCRIPT (E): e4",
      "SCRIPT (E): e6",
      "SCRIPT (E): e8",
    ]);
    expect(page.truncated).toBe(true);
    const all = selectLines(raw, { level: "all", limit: 100, sinceMs: 1008, contains: "INFO" });
    expect(all.lines.map((line) => line.text)).toEqual(["info 9"]);
    expect(all.truncated).toBe(false);
  });

  it("cuts long lines and reads the newest player count", () => {
    const page = selectLines([{ atMs: null, text: `ERROR ${"x".repeat(5000)}` }], {
      level: "error",
      limit: undefined,
      sinceMs: undefined,
      contains: undefined,
    });
    expect(page.lines[0]?.text.length).toBe(2000);
    expect(
      lastPlayerCount([
        { atMs: 1, text: "FPS: 60.0, Player: 2, AI: 12" },
        { atMs: 2, text: "FPS: 59.1, Player: 3, AI: 12" },
        { atMs: 3, text: "something else" },
      ]),
    ).toBe(3);
    expect(lastPlayerCount([{ atMs: 1, text: "nothing" }])).toBeNull();
  });
});

describe("server state", () => {
  it("maps Podman states", () => {
    expect(serverState(container("s", { state: "running" }))).toBe("running");
    expect(serverState(container("s", { state: "created" }))).toBe("stopped");
    expect(serverState(container("s", { state: "exited", exitCode: 143 }))).toBe("stopped");
    expect(serverState(container("s", { state: "exited", exitCode: 1 }))).toBe("failed");
    expect(serverState(container("s", { state: "stopping" }))).toBe("stopping");
    expect(serverState(container("s", { state: "dead" }))).toBe("failed");
  });
});

describe("machine bearer", () => {
  it("accepts only the exact secret, whatever the lengths", () => {
    const secret = "a".repeat(64);
    expect(sameSecret(secret, secret)).toBe(true);
    expect(sameSecret(`${secret}a`, secret)).toBe(false);
    expect(sameSecret("", secret)).toBe(false);
    expect(sameSecret(secret.slice(0, 63), secret)).toBe(false);
  });
});

describe("check limits", () => {
  it("gives each scenario its own limit and waits a grace period longer", () => {
    const limits = Object.fromEntries(
      CHECK_SCENARIOS.map((scenario) => [scenario.name, checkLimits(scenario, undefined)]),
    );
    expect(limits).toMatchObject({
      compile: { run: 150, wait: 180 },
      smoke: { run: 240, wait: 270 },
      chain: { run: 480, wait: 510 },
      seize: { run: 400, wait: 430 },
    });
    for (const scenario of CHECK_SCENARIOS) {
      const own = checkLimits(scenario, undefined);
      expect(own.wait - own.run, scenario.name).toBe(CHECK_OUTER_GRACE_SECONDS);
      expect(own.run, scenario.name).toBeGreaterThan(scenario.expected_seconds);
    }
  });

  it("lets STAVKA_CHECK_TIMEOUT_SECONDS replace the wait for every scenario", () => {
    for (const scenario of CHECK_SCENARIOS) {
      expect(checkLimits(scenario, 180), scenario.name).toEqual({ run: 150, wait: 180 });
    }
    expect(checkLimits(scenarioOf("chain"), 10)).toEqual({ run: 1, wait: 10 });
  });
});

describe("check container", () => {
  it("has no network, no privilege and only the given mounts", () => {
    const body = createBody({
      name: "reforger-test-r1",
      image: "localhost/stavka/reforger-server:test",
      command: ["check", "smoke"],
      env: {},
      labels: { "stavka.role": "check" },
      network: "none",
      binds: [{ source: "/home/op/stavka/agent/x", destination: "/result", readOnly: false }],
      volumes: [{ name: "reforger-game", destination: "/reforger", readOnly: true }],
    });
    expect(body.netns).toEqual({ nsmode: "none" });
    // A scenario whose engine needs its backend: outbound only, nothing published.
    const outbound = createBody({
      name: "reforger-test-r2",
      image: "localhost/stavka/reforger-server:test",
      command: ["check", "seize"],
      env: {},
      labels: {},
      network: "outbound",
      binds: [],
      volumes: [],
    });
    expect(outbound.netns).toEqual({ nsmode: "pasta" });
    expect(outbound.privileged).toBe(false);
    for (const key of ["portmappings", "publish_image_ports", "expose"]) {
      expect(Object.keys(outbound)).not.toContain(key);
    }
    expect(body.privileged).toBe(false);
    expect(body.mounts).toEqual([
      {
        type: "bind",
        source: "/home/op/stavka/agent/x",
        destination: "/result",
        options: ["rw", "Z"],
      },
    ]);
    expect(body.volumes).toEqual([{ name: "reforger-game", dest: "/reforger", options: ["ro"] }]);
    expect(Object.keys(body)).not.toContain("entrypoint");
  });
});

describe("command line", () => {
  it("parses the listed commands with the contract's schemas", () => {
    expect(parseCommand(["status"])).toEqual({ name: "status" });
    expect(parseCommand(["install", "b-1", "--wait", "30"])).toEqual({
      name: "install",
      request: { build: "b-1", wait_seconds: 30 },
    });
    expect(parseCommand(["check", "smoke"])).toEqual({
      name: "check",
      request: { kind: "smoke", scenario: "smoke" },
    });
    expect(parseCommand(["check", "compile", "--build", "b-1"])).toEqual({
      name: "check",
      request: { kind: "compile", scenario: "compile", build: "b-1" },
    });
    // Every scenario of the list, with the kind an older reader understands.
    for (const scenario of CHECK_SCENARIOS) {
      expect(parseCommand(["check", scenario.name]), scenario.name).toEqual({
        name: "check",
        request: { kind: scenario.kind, scenario: scenario.name },
      });
      expect(USAGE).toContain(scenario.name);
    }
    expect(parseCommand(["scenarios"])).toEqual({ name: "scenarios" });
    expect(parseCommand(["check-result", "r-1-abc"])).toEqual({
      name: "check-result",
      runId: "r-1-abc",
    });
    expect(
      parseCommand([
        "logs",
        "--level",
        "all",
        "--limit",
        "20",
        "--since-ms",
        "5",
        "--contains",
        "x",
      ]),
    ).toEqual({ name: "logs", request: { level: "all", limit: 20, since_ms: 5, contains: "x" } });
    expect(parseCommand(["logs"])).toEqual({ name: "logs", request: {} });
  });

  it("refuses everything else", () => {
    for (const argv of [
      [],
      ["sh"],
      ["exec", "ls"],
      ["status", "extra"],
      ["install"],
      ["install", "../x"],
      ["install", "b", "--wait", "999"],
      ["install", "b", "--force", "1"],
      ["check", "shell"],
      ["check", "smoke", "--build"],
      ["check", "smoke", "--build", "../x"],
      ["check", "smoke", "--timeout", "9000"],
      ["check"],
      ["scenarios", "extra"],
      ["check-result", "a/b"],
      ["logs", "--limit", "501"],
      ["logs", "--tail", "5"],
      ["logs", "stray"],
    ]) {
      expect(typeof parseCommand(argv), argv.join(" ")).toBe("string");
    }
  });
});
