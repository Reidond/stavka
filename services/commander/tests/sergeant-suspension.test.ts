import type { GameEvent } from "@stavka/protocol";
import { describe, expect, it } from "vitest";

import {
  connectBody,
  contact,
  deltaTick,
  event,
  fullTick,
  grantRequest,
  group,
  identity,
  objective,
} from "../eval/support/bodies";
import type { Script } from "../src/inference/inference";
import { noModel, noOrders, okClassify, openSession, type TestSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];
const enemy = [contact("k-1", "g-b", [700, 20, 450])];

/**
 * These tests are about which tier is paused, not about the general's
 * cadence: every look of the general is a call here, as it was before it
 * learned to skip an unchanged situation (`general-skips.test.ts`), and
 * under fire neither it nor the sergeants wait for their spacing or for the
 * grant's pace: the grant is far larger than these calls.
 */
const granted = async (script: Script) => {
  const session = await openSession(script, {
    settings: { generalMaxSilenceMs: 45_000, generalUnderFireMs: 0, sergeantRoundMs: 0 },
  });
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  await session.ok({
    op: "grantAi",
    body: grantRequest(session.clock.now, { request_budget: 1_000 }),
  });
  // The general's first decision.
  await session.alarm();
  return session;
};

const count = (session: TestSession, operation: "classify" | "decide"): number =>
  session.journal.requests.filter((entry) => entry.entry.operation === operation).length;

const generalTriggers = async (session: TestSession) =>
  (await session.ok({ op: "getSession" })).decisions
    .filter((entry) => entry.actor === "general")
    .map((entry) => entry.trigger);

/** A tick with or without the contact, then the alarm, `ms` after the last one. */
const step = async (
  session: TestSession,
  tickId: number,
  ms: number,
  parts: { readonly events?: ReadonlyArray<GameEvent>; readonly inContact?: boolean } = {},
) => {
  session.clock.now += ms;
  const reply = await session.ok({
    op: "tick",
    body: deltaTick({
      tickId,
      sinceTick: tickId - 1,
      objectives,
      contacts: parts.inContact === false ? [] : enemy,
      events: parts.events ?? [],
    }),
  });
  await session.alarm();
  return reply;
};

const detected = (sequence: number, significance: GameEvent["significance"] = "urgent") =>
  event(sequence, "enemy_detected", "g-b", [700, 20, 450], significance);

describe("a failing sergeant tier", () => {
  it("suspends only the sergeants when no sergeant model answers and the commander tier works", async () => {
    const session = await granted({
      decide: () => noOrders,
      classify: () => ({ status: "failed", message: "no model is mapped to stavka/sergeant" }),
    });
    // Five alarms with a group in contact: five failed classify calls.
    for (let tickId = 2; tickId <= 6; tickId += 1) {
      const reply = await step(session, tickId, 11_000, { events: [detected(tickId)] });
      expect(reply.commander_status.mode).toBe("llm");
    }
    expect(count(session, "classify")).toBe(5);
    const at = session.clock.now;
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary.mode).toBe("llm");
    expect(summary.degraded).toBeNull();
    expect(summary.sergeants_suspended).toEqual({
      reason: "5 sergeant failures in a row (failed)",
      since_ms: at,
      until_ms: at + 120_000,
      flagged: false,
    });
    expect(session.published.at(-1)).toMatchObject({
      mode: "llm",
      sergeants_suspended: { reason: "5 sergeant failures in a row (failed)" },
    });

    // Suspended: no classify is sent, the general keeps deciding on its interval…
    const decidesBefore = count(session, "decide");
    await step(session, 7, 46_000, { events: [detected(7, "notable")] });
    expect(count(session, "classify")).toBe(5);
    expect(count(session, "decide")).toBe(decidesBefore + 1);
    // …and an urgent event wakes it without triage, as soon as the spacing allows.
    await step(session, 8, 11_000, { events: [detected(8)] });
    expect(count(session, "classify")).toBe(5);
    expect(count(session, "decide")).toBe(decidesBefore + 2);
    expect((await generalTriggers(session))[0]).toBe(`event:${identity.session_id}:7:8`);
    expect((await session.ok({ op: "getSession" })).summary.mode).toBe("llm");

    // After the backoff the sergeant tier is tried once; it fails and waits twice as long.
    await step(session, 9, 46_000);
    await step(session, 10, 46_000);
    expect(count(session, "classify")).toBe(6);
    const again = (await session.ok({ op: "getSession" })).summary;
    expect(again.mode).toBe("llm");
    expect(again.sergeants_suspended).toMatchObject({ reason: "still failing (failed)" });
    expect(
      (again.sergeants_suspended?.until_ms ?? 0) - (again.sergeants_suspended?.since_ms ?? 0),
    ).toBe(240_000);
    const notes = (await session.ok({ op: "getSession" })).notes?.map((entry) => entry.text) ?? [];
    expect(notes.some((text) => text.startsWith("sergeants suspended: 5 sergeant failures"))).toBe(
      true,
    );
    expect(notes.some((text) => text.startsWith("degraded"))).toBe(false);
  });

  it("asks the sergeants again when their tier recovers", async () => {
    let healthy = false;
    const session = await granted({
      decide: () => noOrders,
      classify: () =>
        healthy ? okClassify({}) : { status: "timeout", message: "deadline passed" },
    });
    for (let tickId = 2; tickId <= 6; tickId += 1) {
      await step(session, tickId, 11_000, { events: [detected(tickId)] });
    }
    expect((await session.ok({ op: "getSession" })).summary.sergeants_suspended).not.toBeNull();
    healthy = true;
    await step(session, 7, 60_000);
    expect(count(session, "classify")).toBe(5);
    await step(session, 8, 61_000);
    expect(count(session, "classify")).toBe(6);
    const detail = await session.ok({ op: "getSession" });
    expect(detail.summary).toMatchObject({ mode: "llm", sergeants_suspended: null });
    expect(detail.notes?.[0]?.text).toBe("sergeant tier recovered; sergeants are asked again");
  });

  it("flags a rejected sergeant key at once and leaves the session in llm", async () => {
    const session = await granted({
      decide: () => noOrders,
      classify: () => ({ status: "unauthenticated", message: "the key was rejected" }),
    });
    await step(session, 2, 11_000, { events: [detected(2)] });
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary).toMatchObject({
      mode: "llm",
      degraded: null,
      sergeants_suspended: { reason: "unauthenticated", flagged: true },
    });
  });

  it("still degrades when the general's own tier fails, sergeants working or not", async () => {
    const session = await granted({
      decide: () => ({ status: "unauthenticated", message: "the key was rejected" }),
      classify: () => okClassify({}),
    });
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary).toMatchObject({
      mode: "degraded",
      degraded: { reason: "unauthenticated", flagged: true },
      sergeants_suspended: null,
    });
  });
});

describe("triage without contact", () => {
  it("sends no classify when no group is in contact, and lets an urgent event reach the general", async () => {
    const session = await granted({ ...noModel, decide: () => noOrders });
    const spawned = event(2, "group_spawned", "g-a", [520, 20, 520], "notable");
    await step(session, 2, 11_000, { events: [spawned], inContact: false });
    // A routine event waits for the general's interval.
    expect(count(session, "classify")).toBe(0);
    expect(count(session, "decide")).toBe(1);
    const casualty = event(3, "casualty", "g-a", [520, 20, 520], "urgent");
    await step(session, 3, 11_000, { events: [casualty], inContact: false });
    expect(count(session, "classify")).toBe(0);
    expect(count(session, "decide")).toBe(2);
    expect((await generalTriggers(session))[0]).toBe(`event:${identity.session_id}:7:3`);
    // Nothing is left waiting: the alarm goes back to the general's interval.
    session.clock.now += 5_000;
    await session.alarm();
    expect(count(session, "classify")).toBe(0);
    expect(count(session, "decide")).toBe(2);
  });
});
