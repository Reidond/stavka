import { describe, expect, it } from "vitest";

import { accessToken, errorCode, harness, ORIGIN, OWNER, summary, tiers } from "./harness";

const as = async (options: Parameters<typeof accessToken>[0] = {}) => ({
  "cf-access-jwt-assertion": await accessToken(options),
});

const session = "/api/operator/sessions/live-01/factions/OPFOR";
const grant = { mission_epoch: 3, request_budget: 500, expires_at_ms: 1_788_650_000_000 };
const json = { "content-type": "application/json" };

describe("owner gate", () => {
  it("admits an owner whatever the case of the allow-list entry", async () => {
    const response = await harness().fetch("/api/operator/sessions", { headers: await as() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ sessions: [summary] });
  });

  it("refuses a signed-in person who is not on the allow-list", async () => {
    const app = harness();
    const response = await app.fetch("/api/operator/sessions", {
      headers: await as({ email: "visitor@example.com" }),
    });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("OWNER_REQUIRED");
    expect(app.commander.received).toEqual([]);
  });

  it("refuses a service token on operator routes", async () => {
    const response = await harness().fetch("/api/operator/me", {
      headers: await as({ kind: "service" }),
    });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("OWNER_REQUIRED");
  });

  it("refuses everyone when no owner is configured", async () => {
    const response = await harness({ OWNER_EMAILS: undefined }).fetch("/api/operator/me", {
      headers: await as(),
    });
    expect(response.status).toBe(403);
  });

  it("refuses a write from another origin and accepts one from this origin", async () => {
    const app = harness();
    const init = { method: "PUT", body: JSON.stringify({ mode: "rule" }) };
    const foreign = await app.fetch(`${session}/mode`, {
      ...init,
      headers: { ...(await as()), ...json, origin: "https://evil.example" },
    });
    expect(foreign.status).toBe(403);
    expect(await errorCode(foreign)).toBe("CROSS_ORIGIN");
    expect(app.commander.received).toEqual([]);
    const own = await app.fetch(`${session}/mode`, {
      ...init,
      headers: { ...(await as()), ...json, origin: ORIGIN },
    });
    expect(own.status).toBe(200);
  });
});

describe("operator API", () => {
  it("grants AI in the verified owner's name, whatever the browser sends", async () => {
    const app = harness();
    const response = await app.fetch(`${session}/grant`, {
      method: "PUT",
      headers: { ...(await as()), ...json },
      body: JSON.stringify({ ...grant, granted_by: "someone-else@example.com" }),
    });
    expect(response.status).toBe(200);
    expect(app.commander.received).toEqual([
      {
        call: "grantAi",
        payload: {
          params: { session_id: "live-01", faction: "OPFOR" },
          payload: { ...grant, granted_by: OWNER },
        },
      },
    ]);
  });

  it("keeps the Commander's status and code", async () => {
    const app = harness();
    app.commander.fail = { code: "SESSION_NOT_FOUND", message: "no such session" };
    const missing = await app.fetch(session, { headers: await as() });
    expect(missing.status).toBe(404);
    expect(await errorCode(missing)).toBe("SESSION_NOT_FOUND");
    app.commander.fail = { code: "GRANT_REQUIRED", message: "grant first" };
    const conflict = await app.fetch(`${session}/mode`, {
      method: "PUT",
      headers: { ...(await as()), ...json },
      body: JSON.stringify({ mode: "llm" }),
    });
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe("GRANT_REQUIRED");
  });

  it("answers 502 when the Commander binding is missing", async () => {
    const response = await harness({ COMMANDER: undefined }).fetch("/api/operator/sessions", {
      headers: await as(),
    });
    expect(response.status).toBe(502);
    expect(await errorCode(response)).toBe("UPSTREAM_UNAVAILABLE");
  });

  it("exports the debrief as Markdown only once it is ready", async () => {
    const app = harness();
    const early = await app.fetch(`${session}/debrief/export`, { headers: await as() });
    expect(early.status).toBe(409);
    expect(await errorCode(early)).toBe("DEBRIEF_NOT_READY");
    app.commander.debrief = {
      status: "ready",
      markdown: "# Debrief\n\nThe commander held the lighthouse.",
      model: "anthropic/claude-test-1",
      written_at_ms: 1_788_650_000_000,
    };
    const ready = await app.fetch(`${session}/debrief/export`, { headers: await as() });
    expect(ready.status).toBe(200);
    expect(ready.headers.get("content-type")).toContain("text/markdown");
    expect(ready.headers.get("content-disposition")).toBe(
      'attachment; filename="stavka-debrief-live-01-OPFOR.md"',
    );
    expect(await ready.text()).toContain("held the lighthouse");
  });

  it("reads tiers and usage and probes through inference", async () => {
    const app = harness();
    const headers = await as();
    const tiers = await app.fetch("/api/operator/models/tiers", { headers });
    expect(tiers.status).toBe(200);
    const mapping = (await tiers.json()) as { credentials: { anthropic_key_present: boolean } };
    expect(mapping.credentials).toEqual({ anthropic_key_present: true });
    const usage = await app.fetch("/api/operator/models/usage?from=2026-12-01", { headers });
    expect(usage.status).toBe(200);
    const probe = await app.fetch("/api/operator/models/probe", {
      method: "POST",
      headers: { ...headers, ...json },
      body: JSON.stringify({ operation: "classify", model: "typesafe/jev-1.13.0" }),
    });
    expect(probe.status).toBe(200);
    expect(app.inference.received).toEqual([
      { call: "usage", payload: { from: "2026-12-01" } },
      { call: "probe", payload: { operation: "classify", model: "typesafe/jev-1.13.0" } },
    ]);
  });

  it("passes on what inference observed of its providers and why a probe failed", async () => {
    const app = harness();
    const headers = await as();
    const providers = [
      {
        provider: "typesafe",
        outcome: "region_refused",
        observed_at_ms: 1_788_645_000_000,
        source: "probe",
        model: "typesafe/jev-1.13.0",
        message: "The provider does not serve this region (HTTP 451).",
        last_ok_at_ms: null,
      },
    ] as const;
    const detached_calls = { not_started: 2, last_not_started_at_ms: 1_788_645_000_000 };
    app.inference.mapping = {
      ...tiers,
      credentials: { anthropic_key_present: true, providers },
      detached_calls,
    };
    app.inference.probed = { status: "failed", failure: "region_refused", message: "refused" };

    const mapping = await app.fetch("/api/operator/models/tiers", { headers });
    expect(await mapping.json()).toMatchObject({
      credentials: { anthropic_key_present: true, providers },
      detached_calls,
    });
    const probed = await app.fetch("/api/operator/models/probe", {
      method: "POST",
      headers: { ...headers, ...json },
      body: JSON.stringify({ operation: "classify", model: "typesafe/jev-1.13.0" }),
    });
    expect(await probed.json()).toMatchObject({ status: "failed", failure: "region_refused" });

    app.inference.rejectTiers = true;
    const rejected = await app.fetch("/api/operator/models/tiers", {
      method: "PUT",
      headers: { ...headers, ...json },
      body: JSON.stringify({
        "stavka/sergeant": { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 1 },
        "stavka/commander": null,
        "stavka/heavy": null,
      }),
    });
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({
      error: { code: "PROBE_REJECTED", probes: [{ failure: "region_refused" }] },
    });
  });

  it("passes a rejected tier mapping through with its failing probes", async () => {
    const app = harness();
    app.inference.rejectTiers = true;
    const response = await app.fetch("/api/operator/models/tiers", {
      method: "PUT",
      headers: { ...(await as()), ...json },
      body: JSON.stringify({
        "stavka/sergeant": null,
        "stavka/commander": { model: "anthropic/claude-test-1", daily_spend_cap_usd: 5 },
        "stavka/heavy": null,
      }),
    });
    expect(response.status).toBe(409);
    const body = (await response.json()) as {
      error: { code: string; probes: Array<{ status: string }> };
    };
    expect(body.error.code).toBe("PROBE_REJECTED");
    expect(body.error.probes.map((probe) => probe.status)).toEqual(["unauthenticated"]);
  });
});
