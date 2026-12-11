import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeHttpServer } from "@effect/platform-node";
import {
  CHECK_OUTER_GRACE_SECONDS,
  CHECK_SCENARIOS,
  type CheckScenarioName,
  scenarioOf,
} from "@stavka/host-api";
import { Context, Duration, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { authLayer } from "../src/auth";
import { AgentConfig, type AgentSettings, CONNECTED_MARKER } from "../src/config";
import { HostLive } from "../src/host";
import { HostApiLive } from "../src/http";
import { container, type FakePodman, fakeLayer, makeFake } from "./fake-podman";
import {
  announcingStore,
  type ControlledClock,
  makeClock,
  makeSignals,
  type Signals,
  sleepSignal,
} from "./support";

const BEARER = "test-bearer-0123456789abcdef0123456789abcdef";
const IMAGE = "localhost/stavka/reforger-server:test";
/** The agent's time when a test begins; it moves only when the test advances it. */
const START_MS = 1_800_000_000_000;
/** How often an install reads the server's status while it waits for the bridge. */
const POLL_MS = 5;

let directory: string;
let fake: FakePodman;
let signals: Signals;
let clock: ControlledClock;
let dispose: () => Promise<void>;
let handler: (request: Request) => Promise<Response>;

/**
 * The agent on a clock the test controls: its polls, its wait for the bridge
 * and its check limits run on Effect's `TestClock`, and what it finishes in
 * the background is awaited through `signals`. Nothing here sleeps.
 */
const boot = (patch: Partial<AgentSettings> = {}) => {
  const settings: AgentSettings = {
    podmanSocket: "/nonexistent.sock",
    serverContainer: "reforger-server",
    agentContainer: "stavka-host-agent",
    reforgerImage: IMAGE,
    gameVolume: "reforger-game",
    dataDir: directory,
    hostDataDir: directory,
    checkTimeoutSeconds: undefined,
    stopTimeoutSeconds: 1,
    pollIntervalMs: POLL_MS,
    keepBuilds: 2,
    ...patch,
  };
  const config = Layer.succeed(AgentConfig, settings);
  const host = HostLive.pipe(
    Layer.provide([fakeLayer(fake), announcingStore(signals)]),
    Layer.provide(config),
    Layer.provide(NodeHttpServer.layerHttpServices),
  );
  const app = HostApiLive.pipe(
    Layer.provide(authLayer(Redacted.make(BEARER))),
    Layer.provide(host),
    Layer.provide(NodeHttpServer.layerHttpServices),
    // Merged, not only provided: the request fibers and the fibers they
    // detach must run on this clock too.
    Layer.provideMerge(clock.layer),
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

/** The run once the agent has recorded its end. */
const finishedRun = async (runId: string) => {
  await signals.after(0, `finished:${runId}`);
  return (await call("GET", `/v1/checks/${runId}`)).body;
};

/** How long the agent waits for a scenario's container, in seconds. */
const waitSeconds = (scenario: CheckScenarioName): number =>
  scenarioOf(scenario).timeout_seconds + CHECK_OUTER_GRACE_SECONDS;

/**
 * Start a check whose container never exits and return once the agent is
 * waiting for it, so that advancing the clock is what ends the run.
 */
const startHangingCheck = async (body: Record<string, unknown>, scenario: CheckScenarioName) => {
  fake.onCheck = () => null;
  const mark = signals.mark();
  const started = await call("POST", "/v1/checks", { body });
  expect(started.status).toBe(202);
  await signals.after(mark, sleepSignal(Duration.seconds(waitSeconds(scenario))));
  return started.body.run_id as string;
};

/**
 * An install begun after `mark` has restarted the server, read its status once
 * and now waits a poll interval before it reads again.
 */
const firstPoll = (mark: number) => signals.after(mark, sleepSignal(Duration.millis(POLL_MS)));
/** Let that interval pass: the install reads the status again. */
const nextPoll = () => clock.advance(Duration.millis(POLL_MS));

/** The install record once an install begun after `mark` has ended and freed the server lock. */
const endedInstall = async (mark: number) => {
  await signals.after(mark, "released:server");
  return (await call("GET", "/v1/server/addon")).body.install;
};

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "stavka-agent-"));
  signals = makeSignals();
  clock = await makeClock(signals, START_MS);
  fake = makeFake();
  fake.now = clock.now;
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
      ["POST", "/v1/server/addon/start"],
      ["GET", "/v1/server/addon"],
      ["GET", "/v1/builds"],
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
      ["DELETE", "/v1/builds"],
      ["DELETE", "/v1/builds/b-1"],
      ["POST", "/v1/builds"],
      ["GET", "/v1/builds/b-1"],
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
      bridge: null,
    });
  });

  it("reports version, uptime, players and the bridge marker of a running server", async () => {
    const startedAtMs = clock.now() - 65_000;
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
      // The marker of the previous start is not this process's.
      bridge: { state: "unknown", mission_epoch: null, last_line_at_ms: null },
      started_at_ms: startedAtMs,
    });
    expect(first.uptime_seconds).toBeGreaterThanOrEqual(65);
    const log = fake.logs.get("reforger-server") ?? [];
    log.push(
      { atMs: startedAtMs + 2000, text: "SCRIPT       : [Stavka] Mission epoch 41." },
      { atMs: startedAtMs + 2001, text: `SCRIPT       : ${CONNECTED_MARKER}` },
    );
    expect((await call("GET", "/v1/server")).body).toMatchObject({
      bridge_connected: true,
      bridge: { state: "connected", mission_epoch: 41, last_line_at_ms: startedAtMs + 2001 },
    });
  });

  it("stops reporting a bridge as connected once it stopped, and keeps that across reads", async () => {
    const startedAtMs = clock.now() - 3_600_000;
    fake.containers.set("reforger-server", container("reforger-server", { startedAtMs }));
    const log: Array<{ atMs: number; text: string }> = [
      { atMs: startedAtMs + 1000, text: "SCRIPT       : [Stavka] Mission epoch 41." },
      { atMs: startedAtMs + 1001, text: `SCRIPT       : ${CONNECTED_MARKER}` },
    ];
    fake.logs.set("reforger-server", log);
    expect((await call("GET", "/v1/server")).body.bridge.state).toBe("connected");
    log.push({
      atMs: startedAtMs + 5000,
      text: "SCRIPT    (E): [Stavka] Bridge stopped after HTTP 409; inspect server configuration.",
    });
    const stopped = (await call("GET", "/v1/server")).body;
    expect(stopped).toMatchObject({
      state: "running",
      bridge_connected: false,
      bridge: {
        state: "stopped",
        mission_epoch: 41,
        stopped_http_status: 409,
        stopped_reason: "Bridge stopped after HTTP 409; inspect server configuration.",
        last_line_at_ms: startedAtMs + 5000,
      },
    });
    // The bridge lines leave the part of the log a read returns; the state does not.
    const statistics = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        atMs: startedAtMs + 6000 + index,
        text: "DEFAULT      : FPS: 60.0, frame time (avg: 16.7 ms), Mem: 1 kB, Player: 2, AI: 0",
      }));
    for (const written of [3000, 7000, 11_000]) {
      fake.logs.set("reforger-server", statistics(written));
      expect((await call("GET", "/v1/server")).body, String(written)).toMatchObject({
        player_count: 2,
        bridge: { state: "stopped", mission_epoch: 41, stopped_http_status: 409 },
      });
    }
    // More than one read's worth was written since the last read: lines were
    // missed, so what the bridge did meanwhile is not known. Its epoch is.
    fake.logs.set("reforger-server", statistics(20_000));
    expect((await call("GET", "/v1/server")).body.bridge).toMatchObject({
      state: "unknown",
      mission_epoch: 41,
    });
    // A restart is another process: nothing is known about its bridge yet.
    fake.logs.set("reforger-server", []);
    expect((await call("POST", "/v1/server/restart")).body).toMatchObject({
      bridge_connected: false,
      bridge: { state: "unknown", mission_epoch: null, stopped_http_status: null },
    });
  });

  it("reports no player count when the log has no statistics line", async () => {
    fake.containers.set("reforger-server", container("reforger-server"));
    fake.logs.set("reforger-server", [
      { atMs: clock.now(), text: "SCRIPT       : Player: 3 joined" },
    ]);
    expect((await call("GET", "/v1/server")).body.player_count).toBeNull();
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
        expires_at_ms: clock.now() + 60_000,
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
    // The bridge connects while the install waits: after its first read of the
    // status, before its second.
    const mark = signals.mark();
    const pending = call("POST", "/v1/server/addon", { body: { build: "b-1", wait_seconds: 5 } });
    await firstPoll(mark);
    fake.logs.set("reforger-server", [{ atMs: clock.now() + 1000, text: CONNECTED_MARKER }]);
    await nextPoll();
    const { status, body } = await pending;
    expect(status).toBe(200);
    expect(body).toMatchObject({ build: "b-1", status: "connected", waited_ms: POLL_MS });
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
    expect(refused.body.waited_ms).toBe(0);
  });

  it("ends the wait at once, with the reason, when the bridge stops", async () => {
    fake.containers.set("reforger-server", container("reforger-server"));
    mkdirSync(join(directory, "builds/b-1"), { recursive: true });
    writeFileSync(join(directory, "builds/b-1/addon.gproj"), "one");
    // A restarted server begins a new log; its bridge gives up while the
    // install waits, between the install's first and second read of the status.
    fake.onRestart = (name) => {
      fake.logs.delete(name);
    };
    const bridgeStops = () => {
      const now = clock.now();
      fake.logs.set("reforger-server", [
        { atMs: now + 1000, text: "SCRIPT       : [Stavka] Mission epoch 7." },
        {
          atMs: now + 1001,
          text: "SCRIPT    (E): [Stavka] Bridge stopped after HTTP 401; inspect server configuration.",
        },
      ]);
    };
    const waiting = signals.mark();
    const pending = call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 300 },
    });
    await firstPoll(waiting);
    bridgeStops();
    await nextPoll();
    const { status, body } = await pending;
    expect(status).toBe(200);
    expect(body.status).toBe("installed");
    // One poll interval of the 300 s it was willing to wait.
    expect(body.waited_ms).toBe(POLL_MS);
    expect(body.message).toContain("HTTP 401");
    expect(body.message).toContain("credentials");
    expect(body.server.bridge).toMatchObject({
      state: "stopped",
      mission_epoch: 7,
      stopped_http_status: 401,
    });
    // The record the app polls says the same.
    const recorded = (await call("GET", "/v1/server/addon")).body.install;
    expect(recorded).toMatchObject({ build: "b-1", status: "installed" });
    expect(recorded.message).toContain("HTTP 401");

    // The polled install ends the same way, long before its wait is over.
    const polling = signals.mark();
    const started = await call("POST", "/v1/server/addon/start", {
      body: { build: "b-1", wait_seconds: 300 },
    });
    expect(started.status).toBe(202);
    await firstPoll(polling);
    expect((await call("GET", "/v1/server/addon")).body.install.status).toBe("running");
    bridgeStops();
    await nextPoll();
    const polled = await endedInstall(polling);
    expect(polled).toMatchObject({ status: "installed", waited_ms: POLL_MS });
    expect(polled.message).toContain("HTTP 401");
  });
});

/** A build directory as `pnpm mod:deploy` leaves it, with or without its upload record. */
const addBuild = (build: string, meta?: Record<string, unknown>, content = "addon") => {
  mkdirSync(join(directory, "builds", build, "scripts/Game"), { recursive: true });
  writeFileSync(join(directory, "builds", build, "addon.gproj"), content);
  writeFileSync(join(directory, "builds", build, "scripts/Game/Stavka.c"), "class Stavka {}");
  if (meta !== undefined) {
    mkdirSync(join(directory, "builds/.meta"), { recursive: true });
    writeFileSync(join(directory, "builds/.meta", `${build}.json`), JSON.stringify(meta));
  }
};

const buildIds = async (): Promise<Array<string>> =>
  (await call("GET", "/v1/builds")).body.builds.map((entry: { build: string }) => entry.build);

describe("builds", () => {
  it("answers an empty list when nothing was uploaded", async () => {
    const { status, body } = await call("GET", "/v1/builds");
    expect(status).toBe(200);
    expect(body).toEqual({ builds: [], truncated: false, keep: 2 });
    expect(fake.calls).toEqual([]);
  });

  it("lists builds newest first with size, source and the installed mark", async () => {
    addBuild("b-20250101T171953-06cc0c1b7960");
    addBuild("b-20250101T173044-06cc0c1b7960-dirty", {
      commit: "06cc0c1b7960aa11bb22cc33dd44ee55ff667788",
      dirty: true,
      label: "  night build ",
      uploaded_at_ms: Date.UTC(2025, 5, 1),
    });
    addBuild("manual", { uploaded_at_ms: 5 });
    addBuild("odd-record", undefined);
    writeFileSync(join(directory, "builds/.meta/odd-record.json"), "{not json");
    // Neither a build: a stray file, and a name the contract would refuse.
    writeFileSync(join(directory, "builds/notes.txt"), "x");
    mkdirSync(join(directory, "builds/has space"));
    mkdirSync(join(directory, "agent"), { recursive: true });
    writeFileSync(
      join(directory, "agent/state.json"),
      JSON.stringify({ addon_build: "b-20250101T171953-06cc0c1b7960" }),
    );

    const { body } = await call("GET", "/v1/builds");
    expect(body.keep).toBe(2);
    expect(body.truncated).toBe(false);
    const [byMtime, newest, byId, oldest] = body.builds;
    expect(body.builds).toHaveLength(4);
    // `odd-record` has no usable record and no time in its id: its directory's time, now.
    expect(byMtime).toMatchObject({ build: "odd-record", commit: null, label: null, dirty: null });
    expect(newest).toEqual({
      build: "b-20250101T173044-06cc0c1b7960-dirty",
      created_at_ms: Date.UTC(2025, 5, 1),
      size_bytes: "addon".length + "class Stavka {}".length,
      installed: false,
      commit: "06cc0c1b7960aa11bb22cc33dd44ee55ff667788",
      label: "night build",
      dirty: true,
    });
    expect(byId).toMatchObject({
      build: "b-20250101T171953-06cc0c1b7960",
      created_at_ms: Date.UTC(2025, 0, 1, 17, 19, 53),
      installed: true,
      commit: null,
      dirty: null,
    });
    expect(oldest).toMatchObject({ build: "manual", created_at_ms: 5 });
  });

  it("returns at most 50 builds and says when there are more", async () => {
    for (let index = 0; index < 53; index += 1) {
      addBuild(`n-${String(index).padStart(2, "0")}`, { uploaded_at_ms: 1000 + index });
    }
    const { body } = await call("GET", "/v1/builds");
    expect(body.builds).toHaveLength(50);
    expect(body.truncated).toBe(true);
    expect(body.builds[0].build).toBe("n-52");
    expect(body.builds.at(-1).build).toBe("n-03");
  });

  it("keeps the installed build and the newest N at an install and removes the rest", async () => {
    fake.containers.set("reforger-server", container("reforger-server"));
    for (const [index, build] of ["b-1", "b-2", "b-3", "b-4", "b-5"].entries()) {
      addBuild(build, { uploaded_at_ms: 1000 + index });
    }
    // The oldest is installed: it survives although it is outside the newest two.
    const first = await call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 0 },
    });
    expect(first.status).toBe(200);
    expect(await buildIds()).toEqual(["b-5", "b-4", "b-1"]);
    expect(() => readFileSync(join(directory, "builds/.meta/b-2.json"))).toThrow();
    expect(readFileSync(join(directory, "builds/.meta/b-1.json"), "utf8")).toContain("1000");
    // Installing another build releases the old one to the rule.
    await call("POST", "/v1/server/addon", { body: { build: "b-4", wait_seconds: 0 } });
    expect(await buildIds()).toEqual(["b-5", "b-4"]);
    const listed = (await call("GET", "/v1/builds")).body.builds;
    expect(listed.map((entry: { installed: boolean }) => entry.installed)).toEqual([false, true]);
    // The installed addon is a copy: pruning builds never touches it.
    expect(readFileSync(join(directory, "addons/Stavka/addon.gproj"), "utf8")).toBe("addon");
  });

  it("keeps a build a check is running on, and prunes nothing with a large N", async () => {
    await dispose();
    boot({ keepBuilds: 0 });
    fake.containers.set("reforger-server", container("reforger-server"));
    fake.images.add(IMAGE);
    for (const [index, build] of ["b-1", "b-2", "b-3"].entries()) {
      addBuild(build, { uploaded_at_ms: 1000 + index });
    }
    const runId = await startHangingCheck({ kind: "smoke", build: "b-2" }, "smoke");
    await call("POST", "/v1/server/addon", { body: { build: "b-1", wait_seconds: 0 } });
    expect(await buildIds()).toEqual(["b-2", "b-1"]);
    await clock.advance(Duration.seconds(waitSeconds("smoke")));
    expect((await finishedRun(runId)).status).toBe("timeout");

    await dispose();
    boot({ keepBuilds: 50 });
    addBuild("b-9", { uploaded_at_ms: 1 });
    await call("POST", "/v1/server/addon", { body: { build: "b-1", wait_seconds: 0 } });
    expect(await buildIds()).toEqual(["b-2", "b-1", "b-9"]);
  });

  it("neither prunes nor records when the install is refused for a missing server", async () => {
    for (const [index, build] of ["b-1", "b-2", "b-3", "b-4"].entries()) {
      addBuild(build, { uploaded_at_ms: 1000 + index });
    }
    const refused = await call("POST", "/v1/server/addon", { body: { build: "b-1" } });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("SERVER_MISSING");
    // Nothing was installed, so nothing was pruned and nothing recorded.
    expect(await buildIds()).toEqual(["b-4", "b-3", "b-2", "b-1"]);
    expect((await call("GET", "/v1/server/addon")).body).toEqual({ install: null });
  });
});

describe("install without waiting", () => {
  beforeEach(() => {
    fake.containers.set("reforger-server", container("reforger-server"));
    addBuild("b-1");
  });

  it("answers at once with a running install and ends connected", async () => {
    expect((await call("GET", "/v1/server/addon")).body).toEqual({ install: null });
    const mark = signals.mark();
    const started = await call("POST", "/v1/server/addon/start", {
      body: { build: "b-1", wait_seconds: 5 },
    });
    // Answered while the install goes on: no time has passed for the agent,
    // and the install cannot end before the test lets its poll interval pass.
    expect(clock.now()).toBe(START_MS);
    expect(started.status).toBe(202);
    expect(started.body).toMatchObject({
      build: "b-1",
      status: "running",
      wait_seconds: 5,
      finished_at_ms: null,
      waited_ms: null,
      message: null,
    });
    // The server lock is the install's until it ends.
    const second = await call("POST", "/v1/server/addon/start", { body: { build: "b-1" } });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("BUSY");
    expect((await call("POST", "/v1/server/restart")).status).toBe(409);
    expect((await call("GET", "/v1/server/addon")).body.install.status).toBe("running");

    // Two reads of the status without the marker, then the bridge connects.
    await firstPoll(mark);
    const secondPoll = signals.mark();
    await nextPoll();
    await firstPoll(secondPoll);
    expect((await call("GET", "/v1/server/addon")).body.install.status).toBe("running");
    fake.logs.set("reforger-server", [{ atMs: clock.now() + 1000, text: CONNECTED_MARKER }]);
    await nextPoll();
    const ended = await endedInstall(mark);
    expect(ended).toMatchObject({
      build: "b-1",
      status: "connected",
      message: null,
      started_at_ms: START_MS,
      finished_at_ms: START_MS + 2 * POLL_MS,
      waited_ms: 2 * POLL_MS,
    });
    expect((await call("GET", "/v1/server")).body.addon_build).toBe("b-1");
    expect(readFileSync(join(directory, "addons/Stavka/addon.gproj"), "utf8")).toBe("addon");
    // The lock is free again.
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
  });

  it("ends installed when the marker does not appear, and uses the default wait", async () => {
    const first = signals.mark();
    const started = await call("POST", "/v1/server/addon/start", {
      body: { build: "b-1", wait_seconds: 0 },
    });
    expect(started.status).toBe(202);
    expect(await endedInstall(first)).toMatchObject({ status: "installed", wait_seconds: 0 });
    fake.onRestart = (name) => {
      fake.containers.set(name, container(name, { state: "exited", exitCode: 0 }));
    };
    const second = signals.mark();
    const defaulted = await call("POST", "/v1/server/addon/start", { body: { build: "b-1" } });
    expect(defaulted.status).toBe(202);
    expect(defaulted.body.wait_seconds).toBe(90);
    expect(await endedInstall(second)).toMatchObject({ status: "installed", waited_ms: 0 });
  });

  it("records the end of an install before it frees the server lock", async () => {
    // The order a caller can rely on, and the reason these tests wait for the
    // lock's release and not for the record: between the two the agent still
    // prunes builds, and a request sent then is answered 409 BUSY.
    const mark = signals.mark();
    await call("POST", "/v1/server/addon/start", { body: { build: "b-1", wait_seconds: 0 } });
    await signals.after(mark, "released:server");
    expect(signals.seen("install:installed")).toBe(1);
    expect(signals.seen("released:server")).toBe(1);
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
  });

  it("refuses what the waiting install refuses, and leaves the lock free", async () => {
    const unknown = await call("POST", "/v1/server/addon/start", { body: { build: "nope" } });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("BUILD_NOT_FOUND");
    for (const body of [{ build: "../etc" }, { build: "b-1", wait_seconds: 301 }, {}]) {
      expect((await call("POST", "/v1/server/addon/start", { body })).status).toBe(400);
    }
    fake.containers.clear();
    const missing = await call("POST", "/v1/server/addon/start", { body: { build: "b-1" } });
    expect(missing.status).toBe(409);
    expect(missing.body.code).toBe("SERVER_MISSING");
    expect((await call("GET", "/v1/server/addon")).body).toEqual({ install: null });
    fake.containers.set("reforger-server", container("reforger-server"));
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
  });

  it("records a failed install with a reason that shows no internals", async () => {
    const first = signals.mark();
    const started = await call("POST", "/v1/server/addon/start", {
      body: { build: "b-1", wait_seconds: 0 },
    });
    expect(started.status).toBe(202);
    await endedInstall(first);
    fake.onRestart = () => {
      fake.down = true;
    };
    const second = signals.mark();
    const again = await call("POST", "/v1/server/addon/start", {
      body: { build: "b-1", wait_seconds: 5 },
    });
    expect(again.status).toBe(202);
    const failed = await endedInstall(second);
    expect(failed).toMatchObject({
      build: "b-1",
      status: "failed",
      message: "the agent cannot reach the Podman API socket",
    });
    expect(JSON.stringify(failed)).not.toContain("ENOENT");
    fake.down = false;
    fake.onRestart = () => {};
    // The failed install has freed the lock.
    expect((await call("POST", "/v1/server/restart")).status).toBe(200);
  });

  it("records the waiting install too, and reports one cut short as failed", async () => {
    const waited = await call("POST", "/v1/server/addon", {
      body: { build: "b-1", wait_seconds: 0 },
    });
    expect(waited.body.status).toBe("installed");
    expect((await call("GET", "/v1/server/addon")).body.install).toMatchObject({
      build: "b-1",
      status: "installed",
      waited_ms: waited.body.waited_ms,
    });
    // An agent that stopped in the middle left `running` behind and no lock.
    writeFileSync(
      join(directory, "agent/install.json"),
      JSON.stringify({
        build: "b-1",
        status: "running",
        wait_seconds: 90,
        started_at_ms: 1,
        finished_at_ms: null,
        waited_ms: null,
        message: null,
      }),
    );
    const cut = (await call("GET", "/v1/server/addon")).body.install;
    expect(cut.status).toBe("failed");
    expect(cut.message).toContain("interrupted");
    // An unreadable record is no record.
    writeFileSync(join(directory, "agent/install.json"), "{");
    expect((await call("GET", "/v1/server/addon")).body).toEqual({ install: null });
  });
});

describe("checks", () => {
  it("is blocked, not passed, when the image is missing", async () => {
    const started = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    expect(started.status).toBe(202);
    const run = await finishedRun(started.body.run_id);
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
    const run = await finishedRun(runId);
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
    expect(spec?.command).toEqual(["check", "compile", "--timeout", "150"]);
    expect(spec?.network).toBe("none");
    // A request without `scenario`, as an app from before scenarios sends it.
    expect(run).toMatchObject({ scenario: "compile", timeout_seconds: 150 });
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
    const next = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    expect(next.status).toBe(202);
    await finishedRun(next.body.run_id);
  });

  it("times out, removes the container and allows one run at a time", async () => {
    fake.images.add(IMAGE);
    const runId = await startHangingCheck({ kind: "smoke" }, "smoke");
    const second = await call("POST", "/v1/checks", { body: { kind: "smoke" } });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe("BUSY");
    // One second short of the limit the run is still going.
    await clock.advance(Duration.seconds(waitSeconds("smoke") - 1));
    expect((await call("GET", `/v1/checks/${runId}`)).body.status).toBe("running");
    expect(fake.containers.size).toBe(1);
    await clock.advance(Duration.seconds(1));
    const run = await finishedRun(runId);
    expect(run.status).toBe("timeout");
    expect(run.message).toContain(`smoke gave no result within ${waitSeconds("smoke")} s`);
    expect(run.finished_at_ms - run.started_at_ms).toBe(waitSeconds("smoke") * 1000);
    expect(fake.containers.size).toBe(0);
    // The slot is free again.
    fake.onCheck = () => 64;
    const next = await call("POST", "/v1/checks", { body: { kind: "compile" } });
    expect(next.status).toBe(202);
    await finishedRun(next.body.run_id);
  });

  it("runs every scenario of the list with its own command, network and limit", async () => {
    fake.images.add(IMAGE);
    for (const scenario of CHECK_SCENARIOS) {
      fake.onCheck = (spec) => {
        writeFileSync(join(spec.binds[0]?.source ?? "", "result.json"), '{"status":"passed"}');
        return 0;
      };
      const started = await call("POST", "/v1/checks", {
        body: { kind: scenario.kind, scenario: scenario.name },
      });
      expect(started.status, scenario.name).toBe(202);
      const run = await finishedRun(started.body.run_id);
      expect(run, scenario.name).toMatchObject({
        status: "passed",
        kind: scenario.kind,
        scenario: scenario.name,
        timeout_seconds: scenario.timeout_seconds,
      });
      const spec = fake.created.at(-1);
      expect(spec?.command, scenario.name).toEqual([
        "check",
        scenario.name,
        "--timeout",
        String(scenario.timeout_seconds),
      ]);
      expect(spec?.network, scenario.name).toBe(scenario.network);
      expect(spec?.image).toBe(IMAGE);
    }
    // Only the scenarios whose engine needs its backend get a network.
    expect(
      fake.created.filter((spec) => spec.network === "outbound").map((spec) => spec.command[1]),
    ).toEqual(["seize", "combat", "capture", "stats"]);
    // The scenario decides when a request names both; a name off the list is refused.
    const both = await call("POST", "/v1/checks", { body: { kind: "compile", scenario: "chain" } });
    expect(await finishedRun(both.body.run_id)).toMatchObject({ kind: "smoke", scenario: "chain" });
    for (const body of [
      { kind: "smoke", scenario: "shell" },
      { kind: "smoke", scenario: "chain --fail" },
      { scenario: "chain" },
    ]) {
      expect((await call("POST", "/v1/checks", { body })).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("lets a long scenario run past the limit of a short one", async () => {
    fake.images.add(IMAGE);
    for (const name of ["chain", "seize"] as const) {
      const runId = await startHangingCheck({ kind: "smoke", scenario: name }, name);
      // 180 s was the wait for every check and 150 s the deadline of the command; `chain` takes about 3 min.
      await clock.advance(Duration.seconds(waitSeconds("compile")));
      await clock.advance(Duration.seconds(scenarioOf(name).expected_seconds));
      expect((await call("GET", `/v1/checks/${runId}`)).body.status, name).toBe("running");
      await clock.advance(
        Duration.seconds(
          waitSeconds(name) - waitSeconds("compile") - scenarioOf(name).expected_seconds,
        ),
      );
      const run = await finishedRun(runId);
      expect(run.status, name).toBe("timeout");
      expect(run.finished_at_ms - run.started_at_ms, name).toBe(waitSeconds(name) * 1000);
    }
  });

  it("applies STAVKA_CHECK_TIMEOUT_SECONDS to every scenario when it is set", async () => {
    await dispose();
    boot({ checkTimeoutSeconds: 60 });
    fake.images.add(IMAGE);
    fake.onCheck = () => null;
    const mark = signals.mark();
    const started = await call("POST", "/v1/checks", {
      body: { kind: "smoke", scenario: "chain" },
    });
    await signals.after(mark, sleepSignal(Duration.seconds(60)));
    expect(fake.created[0]?.command).toEqual(["check", "chain", "--timeout", "30"]);
    await clock.advance(Duration.seconds(60));
    expect((await finishedRun(started.body.run_id)).status).toBe("timeout");
  });

  it("is blocked when the container writes no result or an unreadable one", async () => {
    fake.images.add(IMAGE);
    fake.onCheck = () => 64;
    const none = await finishedRun(
      (await call("POST", "/v1/checks", { body: { kind: "smoke" } })).body.run_id,
    );
    expect(none).toMatchObject({ status: "blocked" });
    expect(none.message).toContain("64");
    fake.onCheck = (spec) => {
      writeFileSync(join(spec.binds[0]?.source ?? "", "result.json"), '{"status":"great"}');
      return 0;
    };
    const bad = await finishedRun(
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
    await finishedRun(extra.body.run_id);
    expect(fake.created.map((spec) => [spec.image, spec.command])).toEqual([
      [IMAGE, ["check", "smoke", "--timeout", "240"]],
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
