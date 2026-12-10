import { GAME_CONTENT_TYPE, MAX_BODY_BYTES } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import * as bodies from "./bodies";
import { accessToken, BEARER, errorCode, type Harness, harness } from "./harness";

interface PostOptions {
  readonly token?: string | null;
  readonly bearer?: string | null;
  readonly contentType?: string;
  readonly headers?: Record<string, string>;
}

const post = async (
  app: Harness,
  path: string,
  body: BodyInit | null,
  options: PostOptions = {},
) => {
  const token =
    options.token === undefined ? await accessToken({ kind: "service" }) : options.token;
  const bearer = options.bearer === undefined ? BEARER : options.bearer;
  return app.fetch(path, {
    method: "POST",
    body,
    headers: {
      "content-type": options.contentType ?? GAME_CONTENT_TYPE,
      ...(token === null ? {} : { "cf-access-jwt-assertion": token }),
      ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
      ...options.headers,
    },
  });
};

describe("game ingress: admission", () => {
  it("refuses a request without an Access JWT before looking at the bearer", async () => {
    const app = harness();
    const response = await post(app, "/api/connect", bodies.connect, { token: null });
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe("ACCESS_REQUIRED");
    expect(app.commander.received).toEqual([]);
  });

  it("refuses a person's Access JWT, even an owner's with the right bearer", async () => {
    const app = harness();
    const response = await post(app, "/api/connect", bodies.connect, {
      token: await accessToken(),
    });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("SERVICE_TOKEN_REQUIRED");
    expect(app.commander.received).toEqual([]);
  });

  it("refuses a missing, wrong or differently-typed machine bearer", async () => {
    const app = harness();
    for (const bearer of [null, "wrong", `${BEARER}x`, BEARER.slice(0, -1), ""]) {
      const response = await post(app, "/api/tick", bodies.fullTick(), { bearer });
      expect(response.status, String(bearer)).toBe(401);
      expect(await errorCode(response)).toBe("MACHINE_AUTH_REQUIRED");
    }
    const basic = await post(app, "/api/tick", bodies.fullTick(), {
      bearer: null,
      headers: { authorization: `Basic ${BEARER}` },
    });
    expect(basic.status).toBe(401);
    expect(app.commander.received).toEqual([]);
  });

  it("closes ingress with a retryable 503 while the bearer secret is unset", async () => {
    const app = harness({ GAME_BEARER: undefined });
    const response = await post(app, "/api/connect", bodies.connect);
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("INGRESS_MISCONFIGURED");
  });
});

describe("game ingress: bodies", () => {
  it("decodes JSON bytes labelled as a form and forwards the message to the Commander", async () => {
    const app = harness();
    const response = await post(app, "/api/connect", bodies.connect);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({
      protocol_version: 1,
      accepted: true,
      request_full_snapshot: true,
      tick_rate_hint: 5000,
    });
    expect(app.commander.received).toEqual([
      {
        call: "connect",
        payload: {
          protocol_version: 1,
          session_id: "live-01",
          faction: "OPFOR",
          mission_epoch: 3,
          mission_id: "conflict-arland",
          map_name: "Arland",
          doctrine: "balanced",
        },
      },
    ]);
  });

  it("does not care what media type the bytes are labelled with", async () => {
    const app = harness();
    for (const contentType of ["application/json", "text/plain", "application/octet-stream"]) {
      const response = await post(app, "/api/connect", bodies.connect, { contentType });
      expect(response.status, contentType).toBe(200);
    }
  });

  it("serves all four calls: full and delta ticks, the engine's map upload, disconnect", async () => {
    const app = harness();
    const full = await post(app, "/api/tick", bodies.fullTick(4));
    expect(full.status).toBe(200);
    expect(await full.json()).toMatchObject({ tick_id: 4, config_updates: {}, commands: [] });
    const delta = await post(app, "/api/tick", bodies.deltaTick(5, 4));
    expect(delta.status).toBe(200);
    expect(await delta.json()).toMatchObject({ tick_id: 5 });
    const map = await post(app, "/api/map", bodies.map());
    expect(map.status).toBe(200);
    expect(await map.json()).toEqual({ protocol_version: 1, accepted: true });
    const disconnect = await post(app, "/api/disconnect", bodies.disconnect);
    expect(disconnect.status).toBe(200);
    expect(app.commander.received.map((entry) => entry.call)).toEqual([
      "tick",
      "tick",
      "map",
      "disconnect",
    ]);
  });

  it("answers an empty body with 400 EMPTY_REQUEST_BODY", async () => {
    const app = harness();
    for (const body of [null, ""]) {
      const response = await post(app, "/api/tick", body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: { code: "EMPTY_REQUEST_BODY", message: "The request body is empty" },
      });
    }
    expect(app.commander.received).toEqual([]);
  });

  it("answers 400 MALFORMED_BODY to a form, to loose JSON and to invalid UTF-8", async () => {
    const app = harness();
    const invalidUtf8 = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
    for (const body of ["session_id=live-01&faction=OPFOR", "{'a':1}", "{", invalidUtf8]) {
      const response = await post(app, "/api/connect", body);
      expect(response.status).toBe(400);
      expect(await errorCode(response)).toBe("MALFORMED_BODY");
    }
  });

  it("answers 400 INVALID_MESSAGE to JSON that is not the protocol message", async () => {
    const app = harness();
    const unknownKey = bodies.connect.replace("}", `,"extra":1}`);
    const wrongVersion = bodies.connect.replace(`"protocol_version":1`, `"protocol_version":2`);
    for (const body of [unknownKey, wrongVersion, "[]", "null", bodies.disconnect]) {
      const response = await post(app, "/api/connect", body);
      expect(response.status, body).toBe(400);
      expect(await errorCode(response)).toBe("INVALID_MESSAGE");
    }
    expect(app.commander.received).toEqual([]);
  });

  it("answers 413 above 900,000 bytes, by the declared length and by the bytes read", async () => {
    const app = harness();
    const oversized = "x".repeat(MAX_BODY_BYTES + 1);
    const actual = await post(app, "/api/map", oversized);
    expect(actual.status).toBe(413);
    expect(await errorCode(actual)).toBe("BODY_TOO_LARGE");
    const declared = await post(app, "/api/map", bodies.connect, {
      headers: { "content-length": String(MAX_BODY_BYTES + 1) },
    });
    expect(declared.status).toBe(413);
    const atLimit = await post(app, "/api/map", "x".repeat(MAX_BODY_BYTES));
    expect(atLimit.status).toBe(400);
    expect(await errorCode(atLimit)).toBe("MALFORMED_BODY");
  });
});

describe("game ingress: Commander outcomes", () => {
  const cases = [
    [{ code: "BAD_REQUEST", message: "bad" }, 400, "BAD_REQUEST"],
    [{ code: "STALE_EPOCH", message: "older epoch" }, 409, "STALE_EPOCH"],
    [{ code: "TICK_REPLAYED", message: "tick reused" }, 409, "TICK_REPLAYED"],
    [{ code: "INTERNAL", message: "defect" }, 500, "INTERNAL"],
  ] as const;

  it.each(cases)("keeps the Commander's %o as %i", async (failure, status, code) => {
    const app = harness();
    app.commander.fail = failure;
    const response = await post(app, "/api/tick", bodies.fullTick());
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { code, message: failure.message } });
  });

  it("answers a retryable 502 when the Commander binding is missing or throws", async () => {
    const missing = await post(harness({ COMMANDER: undefined }), "/api/tick", bodies.fullTick());
    expect(missing.status).toBe(502);
    expect(await errorCode(missing)).toBe("COMMANDER_UNAVAILABLE");
    const throwing = harness({
      COMMANDER: { fetch: () => Promise.reject(new Error("binding down")) },
    });
    expect((await post(throwing, "/api/tick", bodies.fullTick())).status).toBe(502);
  });

  it("answers 502 when the Commander replies outside its contract", async () => {
    const outside = harness({
      COMMANDER: { fetch: () => Promise.resolve(new Response("<html>", { status: 200 })) },
    });
    const response = await post(outside, "/api/connect", bodies.connect);
    expect(response.status).toBe(502);
    const unknownStatus = harness({
      COMMANDER: { fetch: () => Promise.resolve(new Response("nope", { status: 418 })) },
    });
    expect((await post(unknownStatus, "/api/connect", bodies.connect)).status).toBe(502);
  });

  it("does not pass on a tick reply that breaks the protocol", async () => {
    const app = harness();
    app.commander.tick = (tick) => ({
      protocol_version: 1,
      tick_id: tick,
      tick_rate_hint: 5000,
      request_full_snapshot: false,
      config_updates: {},
      commander_status: {
        mode: "rule",
        connected: true,
        decision_pending: false,
        active_groups: 1,
        doctrine: "balanced",
      },
      commands: [
        { command_id: "c-1", type: "despawn_group", params: { group_id: "g-cmd-1" } },
        { command_id: "c-1", type: "despawn_group", params: { group_id: "g-cmd-1" } },
      ],
    });
    const response = await post(app, "/api/tick", bodies.fullTick());
    // Duplicate command ids break the protocol; the Commander's own contract
    // or the app's reply encoder must stop them before the addon sees them.
    expect(response.status).toBeGreaterThanOrEqual(500);
  });

  it("answers a JSON 404 to a GET on an ingress path, never the UI", async () => {
    const app = harness();
    const response = await app.fetch("/api/tick", {
      headers: { "cf-access-jwt-assertion": await accessToken({ kind: "service" }) },
    });
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("NOT_FOUND");
  });
});
