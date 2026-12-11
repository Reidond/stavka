import { startCheckRequest } from "@stavka/host-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { HostAgentBinding } from "../src/worker/upstream";
import {
  accessToken,
  buildList,
  checkRun,
  doctorReport,
  errorCode,
  fakeHostAgent,
  harness,
  HOST_BEARER,
  hostScript,
  installRunning,
  logPage,
  ORIGIN,
  serverStatus,
} from "./harness";

const as = async (options: Parameters<typeof accessToken>[0] = {}) => ({
  "cf-access-jwt-assertion": await accessToken(options),
});

const json = { "content-type": "application/json" };
const host = "/api/operator/host";

const post = async (app: ReturnType<typeof harness>, path: string, body?: unknown) =>
  app.fetch(`${host}${path}`, {
    method: "POST",
    headers: { ...(await as()), ...(body === undefined ? {} : json), origin: ORIGIN },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

const get = async (app: ReturnType<typeof harness>, path: string) =>
  app.fetch(`${host}${path}`, { headers: await as() });

describe("host endpoints: a reachable agent", () => {
  it("reads the server status through the binding with the bearer from the secret", async () => {
    const app = harness();
    const response = await get(app, "/status");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ reachable: true, server: serverStatus });
    // The call the platform documents: an absolute URL and a bearer header.
    expect(app.host.requests).toEqual([
      {
        url: "http://host-agent/v1/server",
        method: "GET",
        authorization: `Bearer ${HOST_BEARER}`,
      },
    ]);
  });

  it("passes the bridge's state on, and reads a reply with fields it does not know", async () => {
    const bridge = {
      state: "stopped",
      mission_epoch: 1796927291,
      stopped_http_status: 409,
      stopped_reason: "Bridge stopped after HTTP 409; inspect server configuration.",
      last_line_at_ms: 1_796_923_300_000,
    };
    // The reply as agent 0.3.0 writes it, with a field a later agent might add:
    // an app built from an older contract must keep reading it.
    const raw = (body: unknown): HostAgentBinding => ({
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify(body), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
    });
    const newer = { ...serverStatus, bridge_connected: false, bridge, a_later_field: { x: 1 } };
    const response = await get(harness({ HOST_AGENT: raw(newer) }), "/status");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      reachable: true,
      server: { ...serverStatus, bridge_connected: false, bridge },
    });
    // An agent older than the field: the status still reads, without `bridge`.
    const older = await get(harness({ HOST_AGENT: raw(serverStatus) }), "/status");
    expect(await older.json()).toEqual({ reachable: true, server: serverStatus });
  });

  it("never shows the bearer to the browser", async () => {
    const app = harness();
    for (const path of ["/status", "/doctor", "/checks", "/logs"]) {
      const response = await get(app, path);
      expect(await response.text()).not.toContain(HOST_BEARER);
      expect([...response.headers.values()].join("\n")).not.toContain(HOST_BEARER);
    }
  });

  it("trims a bearer secret that was piped from a file", async () => {
    const app = harness({ HOST_AGENT_BEARER: `${HOST_BEARER}\n` });
    const response = await get(app, "/status");
    expect(await response.json()).toMatchObject({ reachable: true });
  });

  it("starts, stops and restarts the server", async () => {
    const app = harness();
    const start = await post(app, "/server/start");
    expect(start.status).toBe(200);
    expect(await start.json()).toEqual(serverStatus);
    const stop = await post(app, "/server/stop");
    expect(await stop.json()).toMatchObject({ state: "stopped" });
    const restart = await post(app, "/server/restart");
    expect(restart.status).toBe(200);
    expect(app.host.received.map((entry) => entry.call)).toEqual(["start", "stop", "restart"]);
    expect(app.host.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "POST http://host-agent/v1/server/start",
      "POST http://host-agent/v1/server/stop",
      "POST http://host-agent/v1/server/restart",
    ]);
  });

  it("installs a build that is on the host", async () => {
    const app = harness();
    const response = await post(app, "/server/addon", { build: "20261210-abc", wait_seconds: 30 });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ build: "20261210-abc", status: "connected" });
    expect(app.host.received).toEqual([
      { call: "installAddon", payload: { build: "20261210-abc", wait_seconds: 30 } },
    ]);
  });

  it("refuses a build id that is not a slug before anything reaches the host", async () => {
    const app = harness();
    for (const build of ["../etc", "a/b", "", "x".repeat(65)]) {
      for (const path of ["/server/addon", "/server/addon/start"]) {
        const response = await post(app, path, { build });
        expect(response.status, `${path} ${build}`).toBe(400);
      }
    }
    expect(app.host.requests).toEqual([]);
  });

  it("lists the builds on the host", async () => {
    const app = harness();
    const response = await get(app, "/builds");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(buildList);
    expect(app.host.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "GET http://host-agent/v1/builds",
    ]);
  });

  it("starts an install without waiting for it and reads its state", async () => {
    const app = harness();
    const started = await post(app, "/server/addon/start", {
      build: "20261210-abc",
      wait_seconds: 300,
    });
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({
      ...installRunning,
      build: "20261210-abc",
      wait_seconds: 300,
    });
    const state = await get(app, "/server/addon");
    expect(state.status).toBe(200);
    expect(await state.json()).toEqual({ install: installRunning });
    expect(app.host.received).toEqual([
      { call: "startInstall", payload: { build: "20261210-abc", wait_seconds: 300 } },
      { call: "installState", payload: null },
    ]);
    expect(app.host.requests.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
      "POST http://host-agent/v1/server/addon/start",
      "GET http://host-agent/v1/server/addon",
    ]);
    app.host.fail = { code: "BUSY", message: "server is held by install 20261210-abc" };
    const busy = await post(app, "/server/addon/start", { build: "20261210-abc" });
    expect(busy.status).toBe(409);
    expect(await errorCode(busy)).toBe("BUSY");
  });

  it("starts a check and reads recent runs and one run", async () => {
    const app = harness();
    const started = await post(app, "/checks", { kind: "smoke" });
    expect(started.status).toBe(202);
    expect(await started.json()).toEqual({ run_id: checkRun.run_id });
    const list = await get(app, "/checks");
    expect(await list.json()).toEqual({ runs: [checkRun] });
    const one = await get(app, `/checks/${checkRun.run_id}`);
    expect(await one.json()).toEqual(checkRun);
    expect(app.host.received).toEqual([
      { call: "startCheck", payload: { kind: "smoke" } },
      { call: "listChecks", payload: null },
      { call: "getCheck", payload: { run_id: checkRun.run_id } },
    ]);
  });

  it("passes the scenario of a check to the host and refuses one off the list", async () => {
    const app = harness();
    const started = await post(app, "/checks", startCheckRequest("seize", "b-1"));
    expect(started.status).toBe(202);
    expect(app.host.received).toEqual([
      { call: "startCheck", payload: { kind: "smoke", scenario: "seize", build: "b-1" } },
    ]);
    const refused = await post(app, "/checks", { kind: "smoke", scenario: "shell" });
    expect(refused.status).toBe(400);
    expect(app.host.received).toHaveLength(1);
  });

  it("reads bounded logs with the page's filter and the doctor report", async () => {
    const app = harness();
    const logs = await get(app, "/logs?source=server&level=warning&limit=50&contains=Stavka");
    expect(logs.status).toBe(200);
    expect(await logs.json()).toEqual(logPage);
    expect(app.host.received).toEqual([
      {
        call: "logs",
        payload: { source: "server", level: "warning", limit: 50, contains: "Stavka" },
      },
    ]);
    expect(app.host.requests[0]?.url).toBe(
      "http://host-agent/v1/logs?source=server&level=warning&limit=50&contains=Stavka",
    );
    const tooMany = await get(app, "/logs?limit=501");
    expect(tooMany.status).toBe(400);
    const doctor = await get(app, "/doctor");
    expect(await doctor.json()).toEqual(doctorReport);
  });

  const cases = [
    [{ code: "BUSY", message: "another operation holds the lock" }, 409],
    [{ code: "SERVER_MISSING", message: "no reforger-server container" }, 409],
    [{ code: "BUILD_NOT_FOUND", message: "no such build" }, 404],
    [{ code: "PODMAN_UNAVAILABLE", message: "no socket" }, 503],
    [{ code: "INTERNAL", message: "Podman answered 500" }, 500],
  ] as const;

  it.each(cases)("keeps the agent's %o as %i", async (failure, status) => {
    const app = harness();
    app.host.fail = failure;
    const response = await post(app, "/server/addon", { build: "20261210-abc" });
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: failure });
  });

  it("answers an agent error on status as that error, not as unreachable", async () => {
    const app = harness();
    app.host.fail = { code: "PODMAN_UNAVAILABLE", message: "no socket" };
    const response = await get(app, "/status");
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("PODMAN_UNAVAILABLE");
  });
});

/** The status endpoint says why as a state; every other endpoint as a JSON error. */
const expectUnreachable = async (
  app: ReturnType<typeof harness>,
  reason: string,
  status: number,
) => {
  const polled = await get(app, "/status");
  expect(polled.status).toBe(200);
  expect(polled.headers.get("content-type")).toContain("application/json");
  const state = (await polled.json()) as { reachable: boolean; reason: string; message: string };
  expect(state).toMatchObject({ reachable: false, reason });
  expect(state.message.length).toBeGreaterThan(0);
  for (const call of [
    () => post(app, "/server/restart"),
    () => post(app, "/server/addon", { build: "20261210-abc" }),
    () => post(app, "/server/addon/start", { build: "20261210-abc" }),
    () => get(app, "/server/addon"),
    () => get(app, "/builds"),
    () => post(app, "/checks", { kind: "compile" }),
    () => get(app, "/checks"),
    () => get(app, "/logs"),
    () => get(app, "/doctor"),
  ]) {
    const response = await call();
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await errorCode(response)).toBe(reason);
  }
};

describe("host endpoints: an unreachable host", () => {
  it("reports a 401 from the agent as a refused bearer", async () => {
    const script = hostScript();
    const app = harness({ HOST_AGENT: fakeHostAgent(script, "another-bearer-entirely") });
    await expectUnreachable(app, "HOST_REFUSED", 502);
    expect(script.received).toEqual([]);
    expect(script.requests.length).toBeGreaterThan(0);
  });

  it("reports a thrown or rejected fetch as the tunnel being down", async () => {
    const rejecting: HostAgentBinding = {
      fetch: () => Promise.reject(new Error("Network connection lost")),
    };
    await expectUnreachable(harness({ HOST_AGENT: rejecting }), "HOST_UNREACHABLE", 502);
    const throwing: HostAgentBinding = {
      fetch: () => {
        throw new TypeError("tunnel is not connected");
      },
    };
    await expectUnreachable(harness({ HOST_AGENT: throwing }), "HOST_UNREACHABLE", 502);
  });

  it("reports a 5xx that is not the agent's as the tunnel being down", async () => {
    const edge: HostAgentBinding = {
      fetch: () =>
        Promise.resolve(
          new Response("<html>error code: 1033</html>", {
            status: 530,
            headers: { "content-type": "text/html" },
          }),
        ),
    };
    await expectUnreachable(harness({ HOST_AGENT: edge }), "HOST_UNREACHABLE", 502);
  });

  it("reports an answer outside the contract as a bad reply", async () => {
    const odd: HostAgentBinding = {
      fetch: () => Promise.resolve(new Response("<html>hello</html>", { status: 200 })),
    };
    await expectUnreachable(harness({ HOST_AGENT: odd }), "HOST_BAD_REPLY", 502);
  });

  it("reports a missing or blank bearer as not configured, without calling the host", async () => {
    for (const bearer of [undefined, "", "  \n"]) {
      const script = hostScript();
      const app = harness({ HOST_AGENT: fakeHostAgent(script), HOST_AGENT_BEARER: bearer });
      await expectUnreachable(app, "HOST_NOT_CONFIGURED", 503);
      expect(script.requests).toEqual([]);
    }
  });

  it("reports a missing binding as not configured", async () => {
    await expectUnreachable(harness({ HOST_AGENT: undefined }), "HOST_NOT_CONFIGURED", 503);
  });
});

/**
 * A `HOST_AGENT` whose `fetch` never settles: the tunnel accepted the request
 * and nothing came back. Time is the test's: only the timers are faked, so
 * the app's own limit is what ends each call.
 */
describe("host endpoints: a host that never answers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  /**
   * Let real work (the Access check's cryptography) and zero-delay timers run
   * until `done`, without moving the faked clock. Bounded by real time.
   */
  const until = async (done: () => boolean) => {
    const deadline = performance.now() + 10_000;
    while (!done() && performance.now() < deadline) {
      await vi.advanceTimersByTimeAsync(0);
      await turn();
    }
  };

  const unanswered = async (
    run: (app: ReturnType<typeof harness>) => Promise<Response>,
    limitSeconds: number,
  ) => {
    const signals: Array<AbortSignal> = [];
    const silent: HostAgentBinding = {
      fetch: (input, init) => {
        signals.push(new Request(input, init).signal);
        return new Promise<Response>(() => {});
      },
    };
    const app = harness({ HOST_AGENT: silent });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let response: Response | undefined;
    void run(app).then((answered) => {
      response = answered;
    });
    await until(() => signals.length > 0);
    expect(signals).toHaveLength(1);
    // One millisecond short of the limit the app is still waiting.
    await vi.advanceTimersByTimeAsync(limitSeconds * 1000 - 1);
    await turn();
    expect(response).toBeUndefined();
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await until(() => response !== undefined);
    vi.useRealTimers();
    if (response === undefined) throw new Error("the app did not answer at its own limit");
    // The app stopped waiting and gave the request up; it does not leak it.
    expect(signals[0]?.aborted).toBe(true);
    expect(signals).toHaveLength(1);
    expect(response.headers.get("content-type")).toContain("application/json");
    return response;
  };

  const expectTimeout = async (response: Response, limitSeconds: number) => {
    expect(response.status).toBe(504);
    const body = (await response.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("HOST_TIMEOUT");
    expect(body.error.message).toContain(`within ${limitSeconds} s`);
  };

  it("answers a status read after 15 s as a state of the page", async () => {
    const response = await unanswered((app) => get(app, "/status"), 15);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      reachable: false,
      reason: "HOST_TIMEOUT",
      message: expect.stringContaining("within 15 s"),
    });
  });

  it.each(["/builds", "/server/addon", "/checks", "/logs", "/doctor"])(
    "answers the read %s after 15 s with 504 HOST_TIMEOUT",
    async (path) => {
      await expectTimeout(await unanswered((app) => get(app, path), 15), 15);
    },
  );

  it.each(["start", "stop", "restart"])(
    "answers the lifecycle call %s after 120 s with 504 HOST_TIMEOUT",
    async (action) => {
      await expectTimeout(await unanswered((app) => post(app, `/server/${action}`), 120), 120);
    },
  );

  it("answers the install the page uses after 15 s, whatever the bridge wait", async () => {
    const response = await unanswered(
      (app) => post(app, "/server/addon/start", { build: "20261210-abc", wait_seconds: 300 }),
      15,
    );
    await expectTimeout(response, 15);
  });

  it("answers the waiting install after its wait plus 60 s", async () => {
    const chosen = await unanswered(
      (app) => post(app, "/server/addon", { build: "20261210-abc", wait_seconds: 120 }),
      180,
    );
    await expectTimeout(chosen, 180);
    const defaulted = await unanswered(
      (app) => post(app, "/server/addon", { build: "20261210-abc" }),
      150,
    );
    await expectTimeout(defaulted, 150);
    const longest = await unanswered(
      (app) => post(app, "/server/addon", { build: "20261210-abc", wait_seconds: 300 }),
      360,
    );
    await expectTimeout(longest, 360);
  });
});

describe("host endpoints: owner only", () => {
  it("refuses a signed-in person who is not an owner, and a service token", async () => {
    const app = harness();
    for (const identity of [{ email: "visitor@example.com" }, { kind: "service" }] as const) {
      const headers = await as(identity);
      const status = await app.fetch(`${host}/status`, { headers });
      expect(status.status).toBe(403);
      expect(await errorCode(status)).toBe("OWNER_REQUIRED");
      const stop = await app.fetch(`${host}/server/stop`, { method: "POST", headers });
      expect(stop.status).toBe(403);
    }
    expect(app.host.requests).toEqual([]);
  });

  it("refuses a request without an Access identity", async () => {
    const app = harness();
    const response = await app.fetch(`${host}/status`);
    expect(response.status).toBe(401);
    expect(app.host.requests).toEqual([]);
  });

  it("refuses a destructive action from another origin", async () => {
    const app = harness();
    const response = await app.fetch(`${host}/server/stop`, {
      method: "POST",
      headers: { ...(await as()), origin: "https://evil.example" },
    });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("CROSS_ORIGIN");
    expect(app.host.requests).toEqual([]);
  });
});
