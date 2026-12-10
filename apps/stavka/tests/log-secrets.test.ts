import { GAME_CONTENT_TYPE } from "@stavka/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { makeApp, type WorkerEnv } from "../src/worker/app";
import type { HostAgentBinding } from "../src/worker/upstream";
import * as bodies from "./bodies";
import {
  accessToken,
  AUDIENCE,
  BEARER,
  commanderScript,
  fakeAssets,
  fakeCommander,
  fakeHostAgent,
  fakeInference,
  HOST_BEARER,
  hostScript,
  ORIGIN,
  OWNER,
  TEAM,
  TestAccessKeys,
} from "./harness";
import { captureLogs, leakedSecrets, type LogCapture } from "./log-capture";

/**
 * `PRODUCT.md` section 10: logs never contain bearer values, Access secrets or
 * provider keys. The whole app runs here with its per-request log line switched
 * on, as it is deployed, and everything it writes to `console` is searched for
 * every secret that was in play.
 */

const ACCESS_CLIENT_ID = "0123456789abcdef0123456789abcdef.access";
const ACCESS_CLIENT_SECRET = "access-client-secret-4f6f1d0c9b8a7e6d5c4b3a2f1e0d9c8b7a6f5e4d";
const WRONG_BEARER = "a-wrong-machine-bearer-9d8c7b6a5f4e3d2c";
const STALE_HOST_BEARER = "host-bearer-the-agent-no-longer-accepts-77aa55";

let logs: LogCapture;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
});

/** The app as `makeApp` builds it for production, except for the Access key set. */
const deployed = (overrides: Partial<WorkerEnv> = {}) => {
  const commander = commanderScript();
  const host = hostScript();
  const env: WorkerEnv = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    OWNER_EMAILS: OWNER,
    GAME_BEARER: BEARER,
    HOST_AGENT_BEARER: HOST_BEARER,
    COMMANDER: fakeCommander(commander),
    INFERENCE: fakeInference({ rejectTiers: false, received: [] }),
    ASSETS: fakeAssets,
    HOST_AGENT: fakeHostAgent(host),
    ...overrides,
  };
  const app = makeApp(env, { accessKeys: TestAccessKeys });
  return {
    commander,
    host,
    fetch: (path: string, init?: RequestInit) => app.handler(new Request(`${ORIGIN}${path}`, init)),
  };
};

type App = ReturnType<typeof deployed>;

/** A game request as Cloudflare Access hands it on: the JWT, the cookie, and the service token pair. */
const game = (
  app: App,
  path: string,
  body: string,
  credentials: { readonly token: string | null; readonly bearer: string | null },
) =>
  app.fetch(path, {
    method: "POST",
    body,
    headers: {
      "content-type": GAME_CONTENT_TYPE,
      "cf-access-client-id": ACCESS_CLIENT_ID,
      "cf-access-client-secret": ACCESS_CLIENT_SECRET,
      ...(credentials.token === null
        ? {}
        : {
            "cf-access-jwt-assertion": credentials.token,
            cookie: `CF_Authorization=${credentials.token}`,
          }),
      ...(credentials.bearer === null ? {} : { authorization: `Bearer ${credentials.bearer}` }),
    },
  });

const operator = (app: App, path: string, token: string, init: RequestInit = {}) =>
  app.fetch(path, {
    ...init,
    headers: {
      "cf-access-jwt-assertion": token,
      cookie: `CF_Authorization=${token}`,
      origin: ORIGIN,
      ...(init.body === undefined ? {} : { "content-type": "application/json" }),
    },
  });

const statuses = async (responses: ReadonlyArray<Promise<Response>>) => {
  const settled: Array<number> = [];
  for (const response of responses) settled.push((await response).status);
  return settled;
};

describe("the app's logs", () => {
  it("carry no secret after game ingress succeeds and is refused", async () => {
    const service = await accessToken({ kind: "service" });
    const expired = await accessToken({ kind: "service", expiresIn: -60 });
    const forged = await accessToken({ kind: "service", wrongKey: true });
    const person = await accessToken();
    const app = deployed();

    expect(
      await statuses([
        game(app, "/api/connect", bodies.connect, { token: service, bearer: BEARER }),
        game(app, "/api/tick", bodies.fullTick(4), { token: service, bearer: BEARER }),
        game(app, "/api/tick", bodies.fullTick(5), { token: service, bearer: WRONG_BEARER }),
        game(app, "/api/tick", bodies.fullTick(5), { token: service, bearer: null }),
        game(app, "/api/tick", bodies.fullTick(5), { token: null, bearer: BEARER }),
        game(app, "/api/tick", bodies.fullTick(5), { token: expired, bearer: BEARER }),
        game(app, "/api/tick", bodies.fullTick(5), { token: forged, bearer: BEARER }),
        game(app, "/api/tick", bodies.fullTick(5), { token: person, bearer: BEARER }),
        game(app, "/api/tick", "{not json", { token: service, bearer: BEARER }),
        game(app, "/api/disconnect", bodies.disconnect, { token: service, bearer: BEARER }),
      ]),
    ).toEqual([200, 200, 401, 401, 401, 401, 401, 403, 400, 200]);

    // The Commander refuses, then fails outside its contract, then is not bound at all.
    app.commander.fail = { code: "STALE_EPOCH", message: "the mission restarted" };
    const stale = await game(app, "/api/tick", bodies.fullTick(6), {
      token: service,
      bearer: BEARER,
    });
    expect(stale.status).toBe(409);
    const unbound = deployed({ COMMANDER: undefined });
    const gone = await game(unbound, "/api/tick", bodies.fullTick(6), {
      token: service,
      bearer: BEARER,
    });
    expect(gone.status).toBe(502);
    // A binding that fails by quoting the request back, headers and all.
    const echoing = deployed({
      COMMANDER: {
        fetch: (request) =>
          Promise.reject(
            new Error(`upstream reset: ${JSON.stringify([...request.headers])} ${BEARER}`),
          ),
      },
    });
    const reset = await game(echoing, "/api/tick", bodies.fullTick(6), {
      token: service,
      bearer: BEARER,
    });
    expect(reset.status).toBe(502);

    const text = logs.text();
    // The capture is real: the per-request line and the app's own error are in it.
    expect(text).toContain("/api/tick");
    expect(text).toContain("commander call failed");
    expect(
      leakedSecrets(text, {
        GAME_BEARER: BEARER,
        "a wrong bearer": WRONG_BEARER,
        HOST_AGENT_BEARER: HOST_BEARER,
        "Access client secret": ACCESS_CLIENT_SECRET,
        "service token JWT": service,
        "expired JWT": expired,
        "forged JWT": forged,
        "owner JWT": person,
      }),
    ).toEqual([]);
  });

  it("carry no secret after operator and host requests succeed and fail", async () => {
    const owner = await accessToken();
    const visitor = await accessToken({ email: "visitor@example.com" });
    const app = deployed();

    expect(
      await statuses([
        operator(app, "/api/operator/me", owner),
        operator(app, "/api/operator/sessions", owner),
        operator(app, "/api/operator/models/tiers", owner),
        operator(app, "/api/operator/revision", owner),
        operator(app, "/api/operator/host/status", owner),
        operator(app, "/api/operator/host/server/restart", owner, { method: "POST" }),
        operator(app, "/api/operator/sessions", visitor),
        operator(app, "/api/operator/nothing-here", owner),
        operator(app, "/", owner),
        app.fetch("/api/operator/me"),
      ]),
    ).toEqual([200, 200, 200, 200, 200, 200, 403, 404, 200, 401]);

    // The agent refuses the app's bearer: the two secrets differ.
    const refused = deployed({
      HOST_AGENT_BEARER: STALE_HOST_BEARER,
      HOST_AGENT: fakeHostAgent(hostScript()),
    });
    expect(
      await (await operator(refused, "/api/operator/host/status", owner)).json(),
    ).toMatchObject({ reachable: false, reason: "HOST_REFUSED" });
    const restart = await operator(refused, "/api/operator/host/server/restart", owner, {
      method: "POST",
    });
    expect(restart.status).toBe(502);

    // The tunnel fails by quoting the request back, its bearer header included.
    const quoting: HostAgentBinding = {
      fetch: (input, init) => {
        const request = new Request(input, init);
        return Promise.reject(
          new Error(`connect failed: authorization=${request.headers.get("authorization")}`),
        );
      },
    };
    const down = deployed({ HOST_AGENT: quoting });
    expect(await (await operator(down, "/api/operator/host/status", owner)).json()).toMatchObject({
      reachable: false,
      reason: "HOST_UNREACHABLE",
    });

    // Something in front of the agent answers with a page that repeats the header.
    const proxy = deployed({
      HOST_AGENT: {
        fetch: (input, init) =>
          Promise.resolve(
            new Response(
              `<html>bad gateway ${new Request(input, init).headers.get("authorization")}</html>`,
              { status: 502, headers: { "content-type": "text/html" } },
            ),
          ),
      },
    });
    expect((await operator(proxy, "/api/operator/host/doctor", owner)).status).toBe(502);

    // Upstreams fail: the Commander with a contract error, inference without a binding.
    app.commander.fail = { code: "INTERNAL", message: "storage failed during load" };
    expect((await operator(app, "/api/operator/sessions", owner)).status).toBe(500);
    const noInference = deployed({ INFERENCE: undefined });
    expect((await operator(noInference, "/api/operator/models/tiers", owner)).status).toBe(502);

    const text = logs.text();
    expect(text).toContain("/api/operator/host/status");
    expect(text).toContain("host agent call failed: HOST_REFUSED");
    expect(text).toContain("host agent call failed: HOST_UNREACHABLE");
    expect(text).toContain("inference call failed");
    expect(
      leakedSecrets(text, {
        GAME_BEARER: BEARER,
        HOST_AGENT_BEARER: HOST_BEARER,
        "the mismatched host bearer": STALE_HOST_BEARER,
        "owner JWT": owner,
        "visitor JWT": visitor,
      }),
    ).toEqual([]);
  });

  it("carry no secret when the deployment is misconfigured", async () => {
    const owner = await accessToken();
    const service = await accessToken({ kind: "service" });
    // No audience: every request is a 503 and the reason is logged once.
    const app = deployed({ ACCESS_AUD: undefined });
    expect(
      await statuses([
        operator(app, "/api/operator/me", owner),
        game(app, "/api/connect", bodies.connect, { token: service, bearer: BEARER }),
      ]),
    ).toEqual([503, 503]);
    // The static assets fail with an error that names the caller's cookie.
    const broken = deployed({
      ASSETS: {
        fetch: (request) =>
          Promise.reject(new Error(`assets failed for ${request.headers.get("cookie")}`)),
      },
    });
    expect((await operator(broken, "/", owner)).status).toBe(503);

    const text = logs.text();
    expect(text).toContain("app configuration is incomplete");
    expect(text).toContain("ACCESS_AUD");
    expect(
      leakedSecrets(text, {
        GAME_BEARER: BEARER,
        HOST_AGENT_BEARER: HOST_BEARER,
        "Access client secret": ACCESS_CLIENT_SECRET,
        "owner JWT": owner,
        "service token JWT": service,
      }),
    ).toEqual([]);
  });
});

describe("the log capture itself", () => {
  it("finds a secret in a string, nested in a logged object, and as a JWT signature", async () => {
    const jwt = await accessToken();
    console.error("request failed", { headers: { authorization: `Bearer ${BEARER}` } });
    console.log(`signature ${jwt.split(".")[2]}`);
    console.warn(`basic ${Buffer.from(HOST_BEARER).toString("base64")}`);
    expect(
      leakedSecrets(logs.text(), {
        GAME_BEARER: BEARER,
        "owner JWT": jwt,
        HOST_AGENT_BEARER: HOST_BEARER,
        "never logged": ACCESS_CLIENT_SECRET,
      }),
    ).toEqual(["GAME_BEARER", "owner JWT", "HOST_AGENT_BEARER"]);
  });
});
