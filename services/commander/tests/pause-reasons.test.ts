import { describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  fullTick,
  grantRequest,
  group,
  objective,
} from "../eval/support/bodies";
import { noModel, noOrders, openSession, type TestSession } from "./support/session";

const objectives = [objective("obj-hq", "HQ", [500, 20, 500], "friendly")];
const squads = [group("g-a", [520, 20, 520])];

const granted = async (script: Parameters<typeof openSession>[0]) => {
  const session = await openSession(script);
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
  return session;
};

/** One general interval: a tick so the session stays connected, then the alarm. */
const cycles = async (session: TestSession, count: number, fromTick: number) => {
  for (let index = 0; index < count; index += 1) {
    session.clock.now += 46_000;
    const tickId = fromTick + index;
    await session.ok({
      op: "tick",
      body: deltaTick({ tickId, sinceTick: tickId - 1, objectives }),
    });
    await session.alarm();
  }
};

describe("why a session is not in llm", () => {
  it("reports no pause while the model paths are healthy or unused", async () => {
    const session = await granted({ ...noModel, decide: () => noOrders });
    await session.alarm();
    const detail = await session.ok({ op: "getSession" });
    expect(detail.summary).toMatchObject({
      mode: "llm",
      degraded: null,
      sergeants_suspended: null,
    });
    // Newest first: the grant is the last thing that happened.
    expect(detail.notes?.[0]?.text).toContain("llm mode: granted by owner@example.com");
  });

  it("says why it is degraded, since when and until when, in the summary and the registry", async () => {
    const session = await granted({
      ...noModel,
      decide: () => ({ status: "failed", message: "provider error" }),
    });
    await session.alarm();
    await cycles(session, 2, 2);
    const at = session.clock.now;
    const detail = await session.ok({ op: "getSession" });
    expect(detail.summary.mode).toBe("degraded");
    expect(detail.summary.degraded).toEqual({
      reason: "3 general failures in a row (failed)",
      since_ms: at,
      until_ms: at + 120_000,
      flagged: false,
    });
    expect(session.published.at(-1)?.degraded).toEqual(detail.summary.degraded);
    expect(detail.notes?.[0]).toEqual({
      at_ms: at,
      text: "degraded: 3 general failures in a row (failed); the rule commander has the session until the general's tier is retried",
    });
  });

  it("flags a rejected key and keeps the reason through the retry", async () => {
    const session = await granted({
      ...noModel,
      decide: () => ({ status: "unauthenticated", message: "the key was rejected" }),
    });
    await session.alarm();
    const first = (await session.ok({ op: "getSession" })).summary;
    expect(first.mode).toBe("degraded");
    expect(first.degraded).toMatchObject({ reason: "unauthenticated", flagged: true });
    // The retry fails the same way: still flagged, twice the backoff.
    await cycles(session, 3, 2);
    const second = (await session.ok({ op: "getSession" })).summary;
    expect(second.degraded).toMatchObject({ reason: "unauthenticated", flagged: true });
    expect((second.degraded?.until_ms ?? 0) - (second.degraded?.since_ms ?? 0)).toBe(240_000);
  });

  it("carries the limit's own reset time", async () => {
    let resetAt = 0;
    const session = await granted({
      ...noModel,
      decide: () => ({
        status: "limited",
        reason: "spend_cap",
        reset_at_ms: resetAt,
        message: "the daily spend cap is reached",
      }),
    });
    resetAt = session.clock.now + 3_600_000;
    await session.alarm();
    expect((await session.ok({ op: "getSession" })).summary.degraded).toMatchObject({
      reason: "limited (spend_cap)",
      until_ms: resetAt,
      flagged: false,
    });
  });

  it("clears the pause when the operator switches mode or the grant is revoked", async () => {
    const session = await granted({
      ...noModel,
      decide: () => ({ status: "unauthenticated", message: "the key was rejected" }),
    });
    await session.alarm();
    expect((await session.ok({ op: "setMode", mode: "rule" })).degraded).toBeNull();
    expect((await session.ok({ op: "revokeAi" })).degraded).toBeNull();
  });
});
