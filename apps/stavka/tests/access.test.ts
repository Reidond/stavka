import { describe, expect, it } from "vitest";

import { accessToken, AUDIENCE, errorCode, harness, OWNER, TEAM } from "./harness";

const get = (token: string | undefined, path = "/api/operator/me") =>
  harness().fetch(path, {
    headers: token === undefined ? {} : { "cf-access-jwt-assertion": token },
  });

describe("Access verification", () => {
  it("admits a valid JWT for this team and audience", async () => {
    const response = await get(await accessToken());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ email: OWNER, role: "owner" });
  });

  it("refuses a request without a JWT", async () => {
    const response = await get(undefined);
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe("ACCESS_REQUIRED");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses an expired JWT", async () => {
    const response = await get(await accessToken({ expiresIn: -30 }));
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe("ACCESS_REQUIRED");
  });

  it("refuses a JWT for another audience", async () => {
    const response = await get(await accessToken({ audience: "another-application" }));
    expect(response.status).toBe(401);
  });

  it("refuses a JWT from another issuer", async () => {
    const response = await get(await accessToken({ issuer: "https://other.cloudflareaccess.com" }));
    expect(response.status).toBe(401);
  });

  it("refuses a JWT signed by a key the team does not publish", async () => {
    const response = await get(await accessToken({ wrongKey: true }));
    expect(response.status).toBe(401);
  });

  it("refuses a malformed and an unsigned token", async () => {
    expect((await get("not-a-jwt")).status).toBe(401);
    const unsigned = [
      btoa(JSON.stringify({ alg: "none" })),
      btoa(
        JSON.stringify({ iss: TEAM, aud: AUDIENCE, email: OWNER, sub: "u", exp: 9_999_999_999 }),
      ),
      "",
    ].join(".");
    expect((await get(unsigned)).status).toBe(401);
  });

  it("gates every route: static assets, unknown API paths and WebSocket upgrades", async () => {
    const app = harness();
    for (const path of ["/", "/sessions", "/assets/app.js", "/api/nothing", "/api/connect"]) {
      const response = await app.fetch(path);
      expect(response.status, path).toBe(401);
    }
    const upgrade = await app.fetch("/ws", {
      headers: { upgrade: "websocket", connection: "Upgrade" },
    });
    expect(upgrade.status).toBe(401);
  });

  it("serves the UI and a JSON 404 for an unknown API path once verified", async () => {
    const app = harness();
    const headers = { "cf-access-jwt-assertion": await accessToken() };
    const page = await app.fetch("/sessions/live-01/OPFOR", { headers });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("x-frame-options")).toBe("DENY");
    const missing = await app.fetch("/api/nothing", { headers });
    expect(missing.status).toBe(404);
    expect(await errorCode(missing)).toBe("NOT_FOUND");
  });

  it("answers 503 to everything when the audience is not configured", async () => {
    const app = harness({ ACCESS_AUD: undefined });
    const response = await app.fetch("/", {
      headers: { "cf-access-jwt-assertion": await accessToken() },
    });
    expect(response.status).toBe(503);
    expect(await errorCode(response)).toBe("APP_MISCONFIGURED");
  });
});
