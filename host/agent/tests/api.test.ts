import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeHttpServer } from "@effect/platform-node";
import { Context, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { authLayer } from "../src/auth";
import { AgentConfig, type AgentSettings, CONNECTED_MARKER } from "../src/config";
import { HostLive } from "../src/host";
import { HostApiLive } from "../src/http";
import { StoreLive } from "../src/store";
import { container, type FakePodman, fakeLayer, makeFake } from "./fake-podman";

const BEARER = "test-bearer-0123456789abcdef0123456789abcdef";
const IMAGE = "localhost/stavka/reforger-server:test";

let directory: string;
let fake: FakePodman;
let dispose: () => Promise<void>;
let handler: (request: Request) => Promise<Response>;

const boot = (patch: Partial<AgentSettings> = {}) => {
  const settings: AgentSettings = {
    podmanSocket: "/nonexistent.sock",
    serverContainer: "reforger-server",
    agentContainer: "stavka-host-agent",
    reforgerImage: IMAGE,
    gameVolume: "reforger-game",
    dataDir: directory,
    hostDataDir: directory,
    checkTimeoutSeconds: 1,
    stopTimeoutSeconds: 1,
    pollIntervalMs: 5,
    ...patch,
  };
  const config = Layer.succeed(AgentConfig, settings);
  const host = HostLive.pipe(
    Layer.provide([fakeLayer(fake), StoreLive]),
    Layer.provide(config),
    Layer.provide(NodeHttpServer.layerHttpServices),
  );
  const app = HostApiLive.pipe(
    Layer.provide(authLayer(Redacted.make(BEARER))),
    Layer.provide(host),
    Layer.provide(NodeHttpServer.layerHttpServices),
  );
  const web = HttpRouter.toWebHandler(app, { disableLogger: true });
  handler = (request) => web.handler(request, Context.empty() as never);
  dispose = web.dispose;
};

const call = async (
  method: string,
  path: string,
  options: { readonly body?: unknown; readonly bearer?: string | null } = {},
) => {
  const headers: Record<string, string> = {};
  const bearer = options.bearer === undefined ? BEARER : options.bearer;
  if (bearer !== null) headers["authorization"] = `Bearer ${bearer}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const response = await handler(
    new Request(`http://agent${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
  );
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : (JSON.parse(text) as any) };
};

const waitForRun = async (runId: string) => {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const { body } = await call("GET", `/v1/checks/${runId}`);
    if (body.status !== "queued" && body.status !== "running") return body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("run did not finish");
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "stavka-agent-"));
  fake = makeFake();
  boot();
});

afterEach(async () => {
  await dispose();
  rmSync(directory, { recursive: true, force: true });
});

describe("authentication", () => {
  it("refuses a missing or wrong bearer on every route before doing anything", async () => {
    const routes: ReadonlyArray<readonly [string, string]> = [
      ["GET", "/v1/server"],
      ["POST", "/v1/server/start"],
      ["POST", "/v1/server/stop"],
      ["POST", "/v1/server/restart"],
      ["POST", "/v1/server/addon"],
      ["POST", "/v1/checks"],
      ["GET", "/v1/checks"],
      ["GET", "/v1/checks/r-1"],
      ["GET", "/v1/logs"],
      ["GET", "/v1/doctor"],
    ];
    for (const [method, path] of routes) {
      for (const bearer of [null, "", "wrong", BEARER.slice(0, -1), `${BEARER}x`]) {
        const response = await call(method, path, { bearer });
        expect(response.status, `${method} ${path} ${String(bearer)}`).toBe(401);
        expect(response.body.code).toBe("UNAUTHORIZED");
        expect(JSON.stringify(response.body)).not.toContain(BEARER);
      }
    }
    expect(fake.calls).toEqual([]);
  });

  it("serves only the contract's routes", async () => {
    for (const [method, path] of [
      ["POST", "/v1/exec"],
      ["POST", "/v1/shell"],
      ["GET", "/v1/containers"],
      ["DELETE", "/v1/server"],
      ["POST", "/v1/server/reforger-server/start"],
      ["GET", "/"],
    ] as const) {
      expect((await call(method, path)).status, `${method} ${path}`).toBe(404);
    }
    expect(fake.calls).toEqual([]);
  });
});

describe("server", () => {
  it("reports a missing server without failing", async () => {
    const { status, body } = await call("GET", "/v1/server");
    expect(status).toBe(200);
    expect(body).toMatchObject({
      state: "missing",
      container: "reforger-server",
      game_version: null,
      addon_build: null,
      player_count: null,
      bridge_connected: null,
    });
  });

  it("reports version, uptime, players and the bridge marker of a running server", async () => {
    const startedAtMs = Date.now() - 65_000;
    fake.containers.set(
      "reforger-server",
      container("reforger-server", { startedAtMs, labels: { "stavka.game-version": "1.9.0.52" } }),
    );
    fake.logs.set("reforger-server", [
      { atMs: startedAtMs - 5000, text: `${CONNECTED_MARKER} (previous start)` },
      { atMs: startedAtMs + 1000, text: "DEFAULT : FPS: 60.0, Player: 4, AI: 12" },
    ]);
    const first = (await call("GET", "/v1/server")).body;
    expect(first).toMatchObject({
      state: "running",
      game_version: "1.9.0.52",
      player_count: 4,
      bridge_connected: false,
      started_at_ms: startedAtMs,
    });
    expect(first.uptime_seconds).toBeGreaterThanOrEqual(65);
    fake.logs.get("reforger-server")?.push({ atMs: startedAtMs + 2000, text: CONNECTED_MARKER });
    expect((await call("GET", "/v1/server")).body.bridge_connected).toBe(true);
  });

  it("starts, stops and restarts only the configured container", async () => {
    for (const action of ["start", "stop", "restart"]) {
      const missing = await call("POST", `/v1/server/${action}`);
      expect(missing.status).toBe(409);
      expect(missing.body.code).toBe("SERVER_MISSING");
    }
    fake.containers.set(
      "reforger-server",
      container("reforger-server", { state: "exited", exitCode: 0 }),
    );
    fake.containers.set("someone-elses", container("someone-elses"));
    expect((await call("POST", "/v1/server/start")).body.state).toBe("running");
    // Starting a running server is a success and does not call Podman again.
    fake.calls.length = 0;
    expect((await call("POST", "/v1/server/start")).status).toBe(200);
    expect(fake.calls.filter((entry) => entry.startsWith("start"))).toEqual([]);
    expect((await call("POST", "/v1/server/stop")).body.state).toBe("stopped");
    expect((await call("POST", "/v1/server/restart")).body.state).toBe("running");
    const acted = fake.calls.filter((entry) => /^(start|stop|restart|remove|create) /.test(entry));
    expect(new Set(acted.map((entry) => entry.split(" ")[1]))).toEqual(
      new Set(["reforger-server"]),
    );
    expect(fake.containers.get("someone-elses")?.state).toBe("running");
  });

  it("answers 409 BUSY while the server lock is held and releases it afterwards", async () => {
    fake.containers.set("reforger-server", container("reforger-server"));
    mkdirSync(join(directory, "agent/locks"), { recursive: true });
    const lock = join(directory, "agent/locks/server.lock");
    writeFileSync(
      lock,
      JSON.stringify({
        holder: "install b-1",
        held_since_ms: 1,
        expires_at_ms: Date.now() + 60_000,
      }),
    );
    const busy = await call("POST", "/v1/server/restart");
    expect(busy.status).toBe(409);
    expect(busy.body).toMatchObject({ code: "BUSY" });
    // An expired lock belongs to a holder that is gone.
    writeFileSync(lock, JSON.stringify({ holder: "old", held_since_ms: 1, expires_at_ms: 2 }));
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
  });

  it("answers 503 when Podman cannot be reached", async () => {
    fake.down = true;
    const { status, body } = await call("GET", "/v1/server");
    expect(status).toBe(503);
    expect(body.code).toBe("PODMAN_UNAVAILABLE");
    expect(body.message).not.toContain("ENOENT");
  });

  it("installs a build from the builds directory, restarts and waits for the bridge", async () => {
    fake.containers.set("reforger-server", container("reforger-server"));
    const unknown = await call("POST", "/v1/server/addon", { body: { build: "nope" } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("BUILD_NOT_FOUND");
    for (const body of [
      { build: "../etc" },
      { build: "a/b" },
      { build: "b-1", wait_seconds: 999 },
      {},
    ]) {
      expect((await call("POST", "/v1/server/addon", { body })).status).toBe(400);
    }

    mkdirSync(join(directory, "builds/b-1/Scripts"), { recursive: true });
    writeFileSync(join(directory, "builds/b-1/addon.gproj"), "one");
    mkdirSync(join(directory, "addons/Stavka"), { recursive: true });
    writeFileSync(join(directory, "addons/Stavka/stale.txt"), "old");
    fake.onRestart = (name) => {
      setTimeout(() => {
        fake.logs.set(name, [{ atMs: Date.now() + 1000, text: CONNECTED_MARKER }]);
      }, 20);
    };
    const { status, body } = await call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 5 },
    });
    expect(status).toBe(200);
    expect(body).toMatchObject({ build: "b-1", status: "connected" });
    expect(body.server).toMatchObject({ addon_build: "b-1", bridge_connected: true });
    expect(readFileSync(join(directory, "addons/Stavka/addon.gproj"), "utf8")).toBe("one");
    expect(() => readFileSync(join(directory, "addons/Stavka/stale.txt"))).toThrow();
    expect(fake.calls).toContain("restart reforger-server");

    fake.onRestart = () => {};
    fake.logs.clear();
    const quiet = await call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 0 },
    });
    expect(quiet.body.status).toBe("installed");

    // A server that exits straight after the restart (no profile yet) is not waited for.
    fake.onRestart = (name) => {
      fake.containers.set(name, container(name, { state: "exited", exitCode: 0 }));
    };
    const refused = await call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 300 },
    });
    expect(refused.body.status).toBe("installed");
    expect(refused.body.server.state).toBe("stopped");
    expect(refused.body.waited_ms).toBeLessThan(2000);
  });
});

describe("checks", () => {
  it("is blocked, not passed, when the image is missing", async () => {
    const started = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    expect(started.status).toBe(202);
    const run = await waitForRun(started.body.run_id);
    expect(run.status).toBe("blocked");
    expect(run.message).toContain(IMAGE);
    expect(fake.created).toEqual([]);
  });

  it("runs a throwaway container, returns its result by id and removes it", async () => {
    fake.images.add(IMAGE);
    fake.onCheck = (spec) => {
      const result = spec.binds.find((bind) => bind.destination === "/result");
      writeFileSync(
        join(result?.source ?? "", "result.json"),
        JSON.stringify({
          status: "failed",
          source_hash: "9f2c",
          game_version: "1.9.0.52",
          diagnostics: [{ file: "Scripts/Game/Stavka/StavkaWire.c", line: 41, message: "bad" }],
          assertions: [{ name: "connect", passed: true }],
          timings: [{ step: "compile", ms: 28000.4 }],
          extra: "ignored",
        }),
      );
      fake.logs.set(spec.name, [{ atMs: 5, text: "SCRIPT (E): bad" }]);
      return 1;
    };
    const started = await call("POST", "/v1/checks", { body: { kind: "compile" } });
    const runId: string = started.body.run_id;
    expect(runId).toMatch(/^r-\d+-[0-9a-f]{6}$/);
    const run = await waitForRun(runId);
    expect(run).toMatchObject({
      run_id: runId,
      kind: "compile",
      status: "failed",
      source_hash: "9f2c",
      game_version: "1.9.0.52",
      diagnostics: [{ file: "Scripts/Game/Stavka/StavkaWire.c", line: 41, message: "bad" }],
      assertions: [{ name: "connect", passed: true, message: null }],
      timings: [{ step: "compile", ms: 28000 }],
    });
    expect(run.finished_at_ms).toBeGreaterThanOrEqual(run.started_at_ms);

    const spec = fake.created[0];
    expect(spec?.name).toBe(`reforger-test-${runId}`);
    expect(spec?.image).toBe(IMAGE);
    expect(spec?.command).toEqual(["check", "compile"]);
    expect(spec?.binds.map((bind) => [bind.destination, bind.readOnly])).toEqual([
      ["/result", false],
      ["/addons/Stavka", true],
    ]);
    expect(spec?.binds[1]?.source).toBe(join(directory, "sources"));
    expect(fake.containers.has(`reforger-test-${runId}`)).toBe(false);

    const list = await call("GET", "/v1/checks");
    expect(list.body.runs.map((entry: { run_id: string }) => entry.run_id)).toEqual([runId]);
    const logs = await call("GET", `/v1/logs?source=check&run_id=${runId}`);
    expect(logs.body.lines).toEqual([{ at_ms: 5, level: "error", text: "SCRIPT (E): bad" }]);
    // The slot is free again.
    expect((await call("POST", "/v1/checks", { body: { kind: "smoke" } })).status).toBe(202);
  });

  it("times out, removes the container and allows one run at a time", async () => {
    fake.images.add(IMAGE);
    fake.onCheck = () => null;
    const started = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    const second = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("BUSY");
    const run = await waitForRun(started.body.run_id);
    expect(run.status).toBe("timeout");
    expect(fake.containers.size).toBe(0);
  });

  it("is blocked when the container writes no result or an unreadable one", async () => {
    fake.images.add(IMAGE);
    fake.onCheck = () => 64;
    const none = await waitForRun(
      (await call("POST", "/v1/checks", { body: { kind: "smoke" } })).body.run_id,
    );
    expect(none).toMatchObject({ status: "blocked" });
    expect(none.message).toContain("64");
    fake.onCheck = (spec) => {
      writeFileSync(join(spec.binds[0]?.source ?? "", "result.json"), '{"status":"great"}');
      return 0;
    };
    const bad = await waitForRun(
      (await call("POST", "/v1/checks", { body: { kind: "smoke" } })).body.run_id,
    );
    expect(bad.status).toBe("blocked");
  });

  it("validates the request and the run id", async () => {
    expect((await call("POST", "/v1/checks", { body: { kind: "shell" } })).status).toBe(400);
    // Unknown keys are dropped by the contract's decoder and reach nothing.
    fake.images.add(IMAGE);
    const extra = await call("POST", "/v1/checks", {
      body: { kind: "smoke", image: "evil", command: ["sh"], name: "x" },
    });
    await waitForRun(extra.body.run_id);
    expect(fake.created.map((spec) => [spec.image, spec.command])).toEqual([
      [IMAGE, ["check", "smoke"]],
    ]);
    const missingBuild = await call("POST", "/v1/checks", {
      body: { kind: "smoke", build: "b-9" },
    });
    expect(missingBuild.status).toBe(404);
    expect(missingBuild.body.code).toBe("BUILD_NOT_FOUND");
    const unknown = await call("GET", "/v1/checks/r-0-000000");
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("RUN_NOT_FOUND");
    expect((await call("GET", "/v1/checks/..%2F..%2Fstate")).status).toBe(400);
  });
});

describe("logs", () => {
  beforeEach(() => {
    fake.containers.set("reforger-server", container("reforger-server"));
    fake.logs.set(
      "reforger-server",
      Array.from({ length: 700 }, (_, index) => ({
        atMs: 1000 + index,
        text: index % 2 === 0 ? `SCRIPT (E): e${index}` : `ENGINE (W): w${index}`,
      })),
    );
  });

  it("returns errors only and 100 lines by default", async () => {
    const { status, body } = await call("GET", "/v1/logs");
    expect(status).toBe(200);
    expect(body).toMatchObject({ source: "server", level: "error", truncated: true });
    expect(body.lines).toHaveLength(100);
    expect(body.lines.every((line: { level: string }) => line.level === "error")).toBe(true);
    expect(body.lines.at(-1).text).toBe("SCRIPT (E): e698");
  });

  it("filters and never exceeds the bound", async () => {
    const page = await call("GET", "/v1/logs?level=warning&limit=500&contains=W%29");
    expect(page.body.lines).toHaveLength(350);
    expect(page.body.truncated).toBe(false);
    expect((await call("GET", "/v1/logs?level=all&limit=500")).body.lines).toHaveLength(500);
    for (const query of ["limit=501", "limit=0", "level=debug", "source=host", "run_id=..%2Fx"]) {
      expect((await call("GET", `/v1/logs?${query}`)).status, query).toBe(400);
    }
    expect((await call("GET", "/v1/logs?source=check")).status).toBe(400);
    expect((await call("GET", "/v1/logs?source=check&run_id=r-0-000000")).status).toBe(404);
    expect((await call("GET", "/v1/logs?source=agent")).body.lines).toEqual([]);
  });
});

describe("doctor", () => {
  it("reports a healthy host", async () => {
    fake.images.add(IMAGE);
    fake.containers.set(
      "reforger-server",
      container("reforger-server", { labels: { "stavka.game-version": "1.9.0.52" } }),
    );
    fake.containers.set("unrelated", container("unrelated"));
    fake.containers.set("reforger-test-r-1-aaaaaa", container("reforger-test-r-1-aaaaaa"));
    const { status, body } = await call("GET", "/v1/doctor");
    expect(status).toBe(200);
    expect(body).toMatchObject({ ok: true, podman_version: "6.2.1", game_version: "1.9.0.52" });
    expect(body.disk.free_bytes).toBeGreaterThan(0);
    expect(
      body.containers.map((entry: { name: string; stale: boolean }) => [entry.name, entry.stale]),
    ).toEqual([
      ["reforger-server", false],
      ["reforger-test-r-1-aaaaaa", true],
    ]);
    const finding = (name: string) =>
      body.findings.find((entry: { name: string }) => entry.name === name).status;
    expect(finding("stale-containers")).toBe("warning");
    expect(finding("podman")).toBe("ok");
  });

  it("answers 200 with ok false when Podman is down", async () => {
    fake.down = true;
    const { status, body } = await call("GET", "/v1/doctor");
    expect(status).toBe(200);
    expect(body.ok).toBe(false);
    expect(body.podman_version).toBeNull();
  });
});
