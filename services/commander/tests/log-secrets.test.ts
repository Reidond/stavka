import { ConfigProvider, Context, Effect } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  fullTick,
  grantRequest,
  group,
  identity,
  mapBody,
  objective,
} from "../eval/support/bodies";
import { makeLocalSessions } from "../eval/support/local-sessions";
import { makeWebHandler } from "../src/api/handlers";
import { runCall, Sessions } from "../src/api/sessions";
import { type InferenceBinding, layerBinding } from "../src/inference/inference";
import type { SessionEngineShape } from "../src/session/engine";
import { captureLogs, leakedSecrets, type LogCapture } from "./support/log-capture";

/**
 * `PRODUCT.md` section 10: logs never contain bearer values, Access secrets or
 * provider keys. The Commander holds none of them: it is reached over a
 * service binding and calls inference over another. So the secrets in play are
 * the ones that could arrive: on a request, if a caller forwarded the game's
 * headers; in a variable set on the wrong Worker; and in the text of a failure
 * that inference passes on. The real handlers and engines run here, with the
 * real inference client over a fake binding, and everything written to
 * `console` is searched.
 */

const GAME_BEARER = "game-bearer-8c1f6e2d4b7a9053c1e8f7a6";
const HOST_BEARER = "host-agent-bearer-5d2e9f1a7c4b8063e2f1a9d7";
const ACCESS_CLIENT_SECRET = "access-client-secret-4f6f1d0c9b8a7e6d5c4b3a2f1e0d9c8b";
// The shape of an Access JWT; the signature is the part worth stealing.
const ACCESS_JWT =
  "eyJhbGciOiJSUzI1NiIsImtpZCI6ImsxIn0.eyJzdWIiOiIiLCJjb21tb25fbmFtZSI6IngifQ.c2lnbmF0dXJlLW9mLXRoZS1hY2Nlc3Mtand0LTAxMjM0NTY3ODk";
const PROVIDER_KEY = "sk-ant-api03-Zm9yLXRlc3RzLW9ubHktbm90LWEta2V5LTAxMjM0NTY3ODk";
const GATEWAY_TOKEN = "cf-aig-token-7b3d9e1f5a2c8046d3e9f1b7";

const secrets = {
  GAME_BEARER,
  HOST_AGENT_BEARER: HOST_BEARER,
  "Access client secret": ACCESS_CLIENT_SECRET,
  "Access JWT": ACCESS_JWT,
  "provider key": PROVIDER_KEY,
  "gateway token": GATEWAY_TOKEN,
};

/** The game's own headers, as if the app had forwarded the request untouched. */
const forwarded = {
  authorization: `Bearer ${GAME_BEARER}`,
  "cf-access-jwt-assertion": ACCESS_JWT,
  "cf-access-client-secret": ACCESS_CLIENT_SECRET,
  cookie: `CF_Authorization=${ACCESS_JWT}`,
};

type ModelBehaviour = "ok" | "failed" | "rejects" | "garbage";

/** Inference behind its binding: answers the contract, or fails in a way that quotes a secret. */
const inference = { behaviour: "ok" as ModelBehaviour, calls: [] as Array<string> };
const binding: InferenceBinding = {
  fetch: async (input, init) => {
    const request = new Request(input, init);
    const body = (await request.json()) as { readonly request_id: string };
    inference.calls.push(`${new URL(request.url).pathname} ${inference.behaviour}`);
    switch (inference.behaviour) {
      case "ok":
        return Response.json({
          status: "ok",
          request_id: body.request_id,
          model: "test/general",
          latency_ms: 10,
          usage: { input_tokens: 100, output_tokens: 20 },
          output: { intent: "Hold.", orders: [], standing_orders: [] },
        });
      case "failed":
        return Response.json({
          status: "unauthenticated",
          request_id: body.request_id,
          message: `AiGatewayError: 2009: provider rejected x-api-key ${PROVIDER_KEY}`,
        });
      case "rejects":
        throw new Error(`binding failed: cf-aig-authorization: Bearer ${GATEWAY_TOKEN}`);
      case "garbage":
        return new Response(`<html>upstream said ${PROVIDER_KEY}</html>`, {
          status: 502,
          headers: { "content-type": "text/html" },
        });
    }
  },
};

const address = { session_id: identity.session_id, faction: identity.faction };
const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];

/** An engine whose every operation is a defect, as a bug or a broken store would be. */
const broken = new Proxy({} as SessionEngineShape, {
  get: () => Effect.die(new Error("the session's storage is corrupt")),
});

let local: Awaited<ReturnType<typeof makeLocalSessions>>;
let context: Context.Context<Sessions>;
const web = makeWebHandler();
let logs: LogCapture;

beforeAll(async () => {
  local = await makeLocalSessions(layerBinding(binding));
  context = Context.make(Sessions, {
    list: local.service.list,
    call: (target, call) =>
      target.session_id === "broken"
        ? runCall(broken, call).pipe(
            Effect.flatMap((result) =>
              result.ok ? Effect.succeed(result.value as never) : Effect.fail(result.error),
            ),
          )
        : local.service.call(target, call),
  }).pipe(
    // Variables that belong to other Workers, set here by mistake.
    Context.add(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        GAME_BEARER,
        HOST_AGENT_BEARER: HOST_BEARER,
        ANTHROPIC_API_KEY: PROVIDER_KEY,
        AI_GATEWAY_TOKEN: GATEWAY_TOKEN,
        GENERAL_INTERVAL_SECONDS: "45",
      }),
    ),
  );
});

afterAll(async () => {
  await local.dispose();
  await web.dispose();
});

beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => {
  logs.restore();
});

const call = (path: string, method = "GET", body?: unknown) =>
  web.handler(
    new Request(`https://commander.internal${path}`, {
      method,
      headers: {
        ...forwarded,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    context,
  );

const session = `/v1/sessions/${address.session_id}/factions/${address.faction}`;

describe("the Commander's logs", () => {
  it("carry no secret through a session whose model succeeds, fails and breaks", async () => {
    expect((await call("/v1/game/connect", "POST", connectBody())).status).toBe(200);
    expect((await call("/v1/game/map", "POST", mapBody())).status).toBe(200);
    const first = fullTick({ tickId: 1, groups: squads, objectives });
    expect((await call("/v1/game/tick", "POST", first)).status).toBe(200);
    await local.alarm(address);
    const grant = grantRequest(local.clock.now, { expires_at_ms: local.clock.now + 86_400_000 });
    expect((await call(`${session}/grant`, "PUT", grant)).status).toBe(200);

    // One general decision per behaviour, each on its own alarm and far enough
    // apart that a degraded commander has started asking again.
    let tick = 1;
    for (const behaviour of ["ok", "failed", "rejects", "garbage"] as const) {
      inference.behaviour = behaviour;
      local.clock.now += 1_000_000;
      tick += 1;
      const next = deltaTick({ tickId: tick, sinceTick: tick - 1, objectives });
      expect((await call("/v1/game/tick", "POST", next)).status).toBe(200);
      await local.alarm(address);
    }
    expect(inference.calls.map((entry) => entry.split(" ")[1])).toEqual(
      expect.arrayContaining(["ok", "failed", "rejects", "garbage"]),
    );

    // What the operator reads afterwards, and the contract's refusals.
    expect((await call(session)).status).toBe(200);
    expect((await call("/v1/sessions")).status).toBe(200);
    expect((await call("/v1/revision")).status).toBe(200);
    expect((await call("/v1/game/tick", "POST", fullTick({ tickId: 90, epoch: 6 }))).status).toBe(
      409,
    );
    expect((await call("/v1/game/tick", "POST", { protocol_version: 1 })).status).toBe(400);
    expect((await call("/v1/sessions/nobody/factions/US")).status).toBe(404);
    expect((await call("/v1/nowhere")).status).toBe(404);

    expect(leakedSecrets(logs.text(), secrets)).toEqual([]);
  });

  it("carry no secret when a session dies, which is the one thing it always logs", async () => {
    const died = await call("/v1/sessions/broken/factions/US");
    expect(died.status).toBe(500);
    expect(await died.json()).toEqual({
      code: "INTERNAL",
      message: "the session failed unexpectedly",
    });
    const text = logs.text();
    // The capture is real: the defect is in it.
    expect(text).toContain("commander session call died");
    expect(text).toContain("the session's storage is corrupt");
    expect(leakedSecrets(text, secrets)).toEqual([]);
  });
});
