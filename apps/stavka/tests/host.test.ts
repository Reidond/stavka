import { describe, expect, it } from "vitest";

import type { HostAgentBinding } from "../src/worker/upstream";
import {
  accessToken,
  checkRun,
  doctorReport,
  errorCode,
  fakeHostAgent,
  harness,
  HOST_BEARER,
  hostScript,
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
      const response = await post(app, "/server/addon", { build });
      expect(response.status, build).toBe(400);
    }
    expect(app.host.requests).toEqual([]);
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
