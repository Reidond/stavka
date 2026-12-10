import { describe, expect, it } from "vitest";

import {
  connectBody,
  disconnectBody,
  fullTick,
  grantRequest,
  group,
  identity,
  objective,
} from "../eval/support/bodies";
import type { Script } from "../src/inference/inference";
import { noModel, okDecide, openSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];
const end = { mission_epoch: identity.mission_epoch, ended_by: "owner@example.com" };
const rewrite = { mission_epoch: identity.mission_epoch, requested_by: "owner@example.com" };

const quiet = okDecide({ intent: "Hold.", orders: [], standing_orders: [] });

type Heavy = (call: number) => ReturnType<Script["decide"]>;

/** The general holds; the heavy tier answers as scripted and counts its calls. */
const models = (heavy: Heavy = (call) => okDecide({ markdown: `# Debrief ${call}` })) => {
  const script = {
    heavy: 0,
    classify: noModel.classify,
    decide: (request: Parameters<Script["decide"]>[0]) => {
      if (request.tier !== "stavka/heavy") return quiet;
      script.heavy += 1;
      return heavy(script.heavy);
    },
  };
  return script;
};

const opened = async (script: Script) => {
  const session = await openSession(script);
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  return session;
};

const FIVE_MINUTES = 300_000;

/** A grant that runs out five minutes from now, as in the live session of 2026-12-10. */
const granted = async (script: Script, budget = 100) => {
  const session = await opened(script);
  await session.ok({
    op: "grantAi",
    body: grantRequest(session.clock.now, {
      request_budget: budget,
      expires_at_ms: session.clock.now + FIVE_MINUTES,
    }),
  });
  await session.alarm();
  return session;
};

describe("the final debrief after the grant ran out by time", () => {
  it("is written by stavka/heavy when the owner ends the mission", async () => {
    const script = models();
    const session = await granted(script);
    session.clock.now += FIVE_MINUTES + 300_000;
    await session.alarm();
    const before = (await session.ok({ op: "getSession" })).summary;
    expect(before.mode).toBe("rule");
    await session.ok({ op: "endMission", body: end });
    const debrief = await session.ok({ op: "getDebrief" });
    expect(debrief).toMatchObject({
      status: "ready",
      markdown: "# Debrief 1",
      model: "test/general",
      cause: "operator",
      rewritable: false,
    });
    expect(debrief).not.toHaveProperty("without_model");
    expect(script.heavy).toBe(1);
    // The one call is charged to the grant that covered the mission.
    const after = (await session.ok({ op: "getSession" })).summary;
    expect(after.grant?.requests_used).toBe((before.grant?.requests_used ?? 0) + 1);
    // Nothing else comes back to life: the session stays on rules.
    expect(after.mode).toBe("rule");
    expect(await session.call({ op: "setMode", mode: "llm" })).toMatchObject({
      error: { code: "GRANT_REQUIRED" },
    });
  });

  it("is written by stavka/heavy when the game reports the end of the mission", async () => {
    const script = models();
    const session = await granted(script);
    session.clock.now += FIVE_MINUTES + 1;
    await session.ok({ op: "disconnect", body: disconnectBody() });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# Debrief 1",
      cause: "mission_ended",
    });
    expect(script.heavy).toBe(1);
  });

  it("is not written by a model when the owner revoked the grant", async () => {
    const script = models();
    const session = await granted(script);
    await session.ok({ op: "revokeAi" });
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      model: null,
      without_model: "no_grant",
      rewritable: true,
    });
    expect(script.heavy).toBe(0);
  });

  it("is not written by a model when the grant's request budget is spent", async () => {
    const script = models();
    // One request: the general's first decision uses it.
    const session = await granted(script, 1);
    expect((await session.ok({ op: "getSession" })).summary.grant?.requests_used).toBe(1);
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      model: null,
      without_model: "budget_spent",
    });
    expect(script.heavy).toBe(0);
  });

  it("is not written by a model when there never was a grant", async () => {
    const script = models();
    const session = await opened(script);
    await session.alarm();
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      model: null,
      without_model: "no_grant",
    });
    expect(script.heavy).toBe(0);
  });
});

describe("an interim debrief after the grant ran out by time", () => {
  it("is written without a model and says why; the real end then uses the model", async () => {
    const script = models();
    const session = await granted(script);
    session.clock.now += FIVE_MINUTES + 1;
    await session.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    const interim = await session.ok({ op: "getDebrief" });
    expect(interim).toMatchObject({
      status: "ready",
      model: null,
      cause: "disconnected",
      without_model: "grant_expired",
      // Ending the mission replaces an interim debrief; there is nothing to rewrite.
      rewritable: false,
    });
    expect(await session.call({ op: "rewriteDebrief", body: rewrite })).toMatchObject({
      error: { code: "BAD_REQUEST" },
    });
    expect(script.heavy).toBe(0);
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      markdown: "# Debrief 1",
      model: "test/general",
      cause: "operator",
    });
  });
});

describe("the owner has the model rewrite a debrief written without one", () => {
  const ended = async (heavy?: Heavy) => {
    const script = models(heavy);
    const session = await opened(script);
    await session.alarm();
    await session.ok({ op: "endMission", body: end });
    return { script, session };
  };

  it("replaces the text with one stavka/heavy call, with no grant and once", async () => {
    const { script, session } = await ended();
    const before = await session.ok({ op: "getDebrief" });
    expect(before).toMatchObject({ model: null, without_model: "no_grant", rewritable: true });
    const answer = await session.ok({ op: "rewriteDebrief", body: rewrite });
    // The answer is the state at the moment of the request: the old text, being rewritten.
    expect(answer).toMatchObject({
      status: "writing",
      markdown: before.markdown,
      rewritable: false,
    });
    const after = await session.ok({ op: "getDebrief" });
    expect(after).toMatchObject({
      status: "ready",
      markdown: "# Debrief 1",
      model: "test/general",
      cause: "operator",
      rewritable: false,
    });
    expect(after).not.toHaveProperty("without_model");
    expect(script.heavy).toBe(1);
    const detail = await session.ok({ op: "getSession" });
    expect(detail.summary.grant).toBeNull();
    expect(detail.notes?.[0]?.text).toBe(
      "debrief: owner@example.com authorized one stavka/heavy call to rewrite it",
    );
    // Once: a model's debrief is not rewritten.
    expect(await session.call({ op: "rewriteDebrief", body: rewrite })).toMatchObject({
      error: { code: "BAD_REQUEST" },
    });
    expect(script.heavy).toBe(1);
  });

  it("keeps the decision log as the text when the model fails, and does not ask twice", async () => {
    const { script, session } = await ended(() => ({
      status: "failed",
      message: "the provider answered 500",
    }));
    await session.ok({ op: "rewriteDebrief", body: rewrite });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "failed",
      markdown: expect.stringContaining("Rule commander (balanced)"),
      model: null,
      without_model: "model_failed",
      rewritable: false,
    });
    expect(await session.call({ op: "rewriteDebrief", body: rewrite })).toMatchObject({
      error: { code: "BAD_REQUEST" },
    });
    expect(script.heavy).toBe(1);
  });

  it("may be asked again when inference refused the call before any provider", async () => {
    const { script, session } = await ended((call) =>
      call === 1
        ? {
            status: "failed",
            message:
              "tier stavka/heavy has no saved model; save a probed mapping with PUT /v1/tiers",
          }
        : okDecide({ markdown: "# Debrief 2" }),
    );
    await session.ok({ op: "rewriteDebrief", body: rewrite });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "failed",
      model: null,
      without_model: "model_failed",
      rewritable: true,
    });
    await session.ok({ op: "rewriteDebrief", body: rewrite });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# Debrief 2",
    });
    expect(script.heavy).toBe(2);
  });

  it("answers 404, 409 and 400 for an unknown session, another epoch and a mission not ended", async () => {
    const unknown = await openSession();
    expect(await unknown.call({ op: "rewriteDebrief", body: rewrite })).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
    const session = await opened(models());
    expect(await session.call({ op: "rewriteDebrief", body: rewrite })).toMatchObject({
      error: { code: "BAD_REQUEST", message: expect.stringContaining("no debrief yet") },
    });
    expect(
      await session.call({ op: "rewriteDebrief", body: { ...rewrite, mission_epoch: 6 } }),
    ).toMatchObject({ error: { code: "STALE_EPOCH" } });
  });
});
