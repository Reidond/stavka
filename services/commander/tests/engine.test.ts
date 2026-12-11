import { describe, expect, it } from "vitest";

import {
  connectBody,
  contact,
  deltaTick,
  disconnectBody,
  event,
  fullTick,
  grantRequest,
  group,
  identity,
  mapBody,
  objective,
} from "../eval/support/bodies";
import { noModel, noOrders, okClassify, okDecide, openSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];
const first = fullTick({ tickId: 1, groups: squads, objectives });

/**
 * Connect and one full snapshot. Both squads stand idle at the headquarters,
 * so the first rule cycle gives each an order and asks for no reinforcement.
 */
const opened = async (...args: Parameters<typeof openSession>) => {
  const session = await openSession(...args);
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: first });
  return session;
};

describe("connect and ticks", () => {
  it("accepts a connect, asks for a full snapshot and arms the alarm", async () => {
    const session = await openSession();
    const reply = await session.ok({ op: "connect", body: connectBody() });
    expect(reply).toEqual({
      protocol_version: 1,
      accepted: true,
      request_full_snapshot: true,
      tick_rate_hint: 2000,
    });
    expect(session.alarms).toHaveLength(1);
    expect(session.published.at(-1)).toMatchObject({ mode: "rule", connected: true, grant: null });
  });

  it("answers a tick from state with status and no commands before a decision", async () => {
    const session = await opened();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(reply).toMatchObject({
      tick_id: 2,
      request_full_snapshot: false,
      config_updates: {},
      commander_status: {
        mode: "rule",
        connected: true,
        decision_pending: false,
        active_groups: 2,
        doctrine: "balanced",
      },
      commands: [],
    });
  });

  it("returns the stored reply for a repeated tick and never queues its commands twice", async () => {
    const session = await opened();
    await session.alarm();
    const body = deltaTick({ tickId: 2, sinceTick: 1, objectives });
    const reply = await session.ok({ op: "tick", body });
    expect(reply.commands.length).toBeGreaterThan(0);
    session.clock.now += 500;
    expect(await session.ok({ op: "tick", body })).toEqual(reply);
    const next = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives }),
    });
    expect(next.commands).toEqual([]);
  });

  it("answers 409 TICK_REPLAYED for a reused tick id with another body", async () => {
    const session = await opened();
    const again = await session.call({
      op: "tick",
      body: fullTick({ tickId: 1, groups: [squads[0]!], objectives }),
    });
    expect(again).toMatchObject({ ok: false, error: { code: "TICK_REPLAYED" } });
    await session.ok({ op: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives }) });
    await session.ok({ op: "tick", body: deltaTick({ tickId: 3, sinceTick: 2, objectives }) });
    const older = await session.call({ op: "tick", body: deltaTick({ tickId: 2, sinceTick: 1 }) });
    expect(older).toMatchObject({ ok: false, error: { code: "TICK_REPLAYED" } });
  });

  it("fences out an older mission epoch on every game call", async () => {
    const session = await opened();
    const stale = { ...identity, mission_epoch: 6 };
    for (const call of [
      { op: "connect", body: connectBody(stale) },
      { op: "tick", body: fullTick({ tickId: 9, epoch: 6 }) },
      { op: "map", body: { ...mapBody(), mission_epoch: 6 } },
      { op: "disconnect", body: { ...disconnectBody(), mission_epoch: 6 } },
    ] as const) {
      expect(await session.call(call)).toMatchObject({ ok: false, error: { code: "STALE_EPOCH" } });
    }
  });

  it("starts over on a newer epoch: no baseline, no grant, tick ids free again", async () => {
    const session = await opened(noModel);
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 1, sinceTick: 0, epoch: 8, objectives }),
    });
    expect(reply.request_full_snapshot).toBe(true);
    expect(reply.commander_status).toMatchObject({ mode: "rule", active_groups: 0 });
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary).toMatchObject({ mission_epoch: 8, grant: null, mode: "rule" });
  });

  it("asks for a full snapshot when a delta does not continue the acknowledged tick", async () => {
    const session = await opened();
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 5, sinceTick: 3, destroyed: ["g-a"], objectives }),
    });
    expect(reply.request_full_snapshot).toBe(true);
    // Nothing was merged and nothing is sent until the baseline is back.
    expect(reply.commands).toEqual([]);
    expect(reply.commander_status.active_groups).toBe(2);
    const full = await session.ok({
      op: "tick",
      body: fullTick({ tickId: 6, groups: squads, objectives }),
    });
    expect(full.request_full_snapshot).toBe(false);
    expect(full.commands.length).toBeGreaterThan(0);
  });

  it("merges a delta: moved, upserted and destroyed groups, expired contacts", async () => {
    const session = await opened();
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 2,
        sinceTick: 1,
        objectives,
        contacts: [contact("k-1", "g-a", [700, 20, 700])],
        moved: [{ id: "g-a", position: [530, 20, 530] }],
        groups: [group("g-c", [480, 20, 600])],
      }),
    });
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        destroyed: ["g-b"],
        expired: ["k-1"],
      }),
    });
    const detail = await session.ok({ op: "getSession" });
    expect(detail.groups.map((entry) => [entry.id, entry.position[0]])).toEqual([
      ["g-a", 530],
      ["g-c", 480],
    ]);
    expect(detail.contacts).toEqual([]);
    expect(detail.summary).toMatchObject({ last_tick_id: 3, group_count: 2, connected: true });
  });

  it("adopts a session it has never seen instead of stopping the bridge", async () => {
    const session = await openSession();
    const reply = await session.ok({ op: "tick", body: first });
    expect(reply.commander_status.mode).toBe("rule");
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary).toMatchObject({ mission_id: "conflict-arland", map_name: "Arland" });
  });

  it("acknowledges a map and a disconnect, and a disconnect for an unknown session", async () => {
    const unknown = await openSession();
    expect(await unknown.ok({ op: "disconnect", body: disconnectBody() })).toEqual({
      protocol_version: 1,
      accepted: true,
    });
    const session = await opened();
    expect((await session.ok({ op: "map", body: mapBody() })).accepted).toBe(true);
    await session.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    const summary = (await session.ok({ op: "getSession" })).summary;
    expect(summary).toMatchObject({ connected: false, mission_ended: false });
  });

  it("runs the first rule cycle on the first full snapshot, not a whole interval after connect", async () => {
    const session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    // The alarm armed at connect fires before any snapshot: there is nothing to decide on yet.
    session.clock.now += 300;
    await session.alarm();
    session.clock.now += 2_000;
    await session.ok({ op: "tick", body: first });
    expect(session.alarms.at(-1)).toBe(session.clock.now + 250);
    session.clock.now += 250;
    await session.alarm();
    session.clock.now += 1_750;
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(reply.commands.length).toBeGreaterThan(0);
    // The next cycle is one interval after the first.
    expect(session.alarms.at(-1)).toBe(session.clock.now - 1_750 + 45_000);
  });

  it("hints the fast tick rate for known enemies, not for a group that holds an attack order", async () => {
    const session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    // `engaged` is what the addon calls a group with an attack or sweep order.
    const attacking = [group("g-a", [520, 20, 520], { status: "engaged" })];
    const ordered = await session.ok({
      op: "tick",
      body: fullTick({ tickId: 1, groups: attacking, objectives }),
    });
    expect(ordered.tick_rate_hint).toBe(2000);
    const inContact = await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 2,
        sinceTick: 1,
        objectives,
        contacts: [contact("e-1", "g-a", [700, 20, 520])],
      }),
    });
    expect(inContact.tick_rate_hint).toBe(1000);
  });

  it("stops being connected when ticks stop arriving", async () => {
    const session = await opened();
    session.clock.now += 61_000;
    await session.alarm();
    expect((await session.ok({ op: "getSession" })).summary.connected).toBe(false);
    expect(session.published.at(-1)?.connected).toBe(false);
  });
});

describe("command queue and receipts", () => {
  it("gives every command a unique id and tracks its receipts to the end", async () => {
    const session = await opened();
    await session.alarm();
    const sent = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    const ids = sent.commands.map((command) => command.command_id);
    expect(ids).toEqual(["c7-1", "c7-2"]);
    expect(new Set(ids).size).toBe(ids.length);
    const pending = (await session.ok({ op: "getSession" })).receipts;
    expect(
      pending.every((receipt) => receipt.status === "pending" && receipt.sent_tick_id === 2),
    ).toBe(true);

    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [
          { command_id: "c7-1", status: "accepted" },
          { command_id: "c7-2", status: "failed", reason: "invalid_position" },
          { command_id: "c9-404", status: "completed" },
        ],
      }),
    });
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 4,
        sinceTick: 3,
        objectives,
        // A late `accepted` never overwrites a terminal receipt.
        receipts: [
          { command_id: "c7-1", status: "completed" },
          { command_id: "c7-2", status: "accepted" },
        ],
      }),
    });
    const detail = await session.ok({ op: "getSession" });
    const byId = Object.fromEntries(
      detail.receipts.map((receipt) => [receipt.command_id, [receipt.status, receipt.reason]]),
    );
    expect(byId).toEqual({
      "c7-1": ["completed", null],
      "c7-2": ["failed", "invalid_position"],
    });
    const decision = detail.decisions.find((entry) => entry.actor === "rule");
    expect(decision?.orders.map((order) => order.outcome)).toEqual(["completed", "failed"]);
    expect(decision?.orders.every((order) => order.intent.length > 0)).toBe(true);
  });

  it("sends a command again when no receipt comes, then gives up", async () => {
    const session = await opened();
    await session.alarm();
    const tick = async (tickId: number) =>
      (
        await session.ok({
          op: "tick",
          body: deltaTick({ tickId, sinceTick: tickId - 1, objectives }),
        })
      ).commands.length;
    expect(await tick(2)).toBe(2);
    session.clock.now += 5_000;
    expect(await tick(3)).toBe(0);
    session.clock.now += 11_000;
    expect(await tick(4)).toBe(2);
    session.clock.now += 16_000;
    expect(await tick(5)).toBe(2);
    session.clock.now += 16_000;
    expect(await tick(6)).toBe(0);
    const receipts = (await session.ok({ op: "getSession" })).receipts;
    expect(receipts.map((receipt) => [receipt.status, receipt.reason])).toEqual(
      Array.from({ length: 2 }, () => ["failed", "receipt_timeout"]),
    );
  });

  it("never puts more than 64 commands in one reply", async () => {
    const crowd = Array.from({ length: 70 }, (_, index) => group(`g-${index}`, [520, 20, 520]));
    const session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({
      op: "tick",
      body: fullTick({ tickId: 1, groups: crowd, objectives, maxGroups: 70 }),
    });
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives, maxGroups: 70 }),
    });
    expect(reply.commands).toHaveLength(64);
    const decision = (await session.ok({ op: "getSession" })).decisions[0];
    const rejected = decision?.orders.filter((order) => order.outcome === "rejected") ?? [];
    expect(rejected).toHaveLength(6);
    expect(rejected.every((order) => order.reason === "too_many_orders")).toBe(true);
  });

  it("drops a queued order whose group died before it could be sent", async () => {
    const session = await opened();
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives, destroyed: ["g-b"] }),
    });
    expect(reply.commands.map((command) => command.command_id)).toEqual(["c7-1"]);
    const decision = (await session.ok({ op: "getSession" })).decisions[0];
    expect(decision?.orders[1]).toMatchObject({ outcome: "rejected", reason: "unknown_group" });
  });

  it("stops ordering a group the addon reports as not controllable", async () => {
    const session = await opened();
    await session.alarm();
    await session.ok({ op: "tick", body: deltaTick({ tickId: 2, sinceTick: 1, objectives }) });
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [{ command_id: "c7-2", status: "failed", reason: "group_not_controllable" }],
        events: [event(1, "group_control_lost", "g-a", [520, 20, 520])],
      }),
    });
    session.clock.now += 46_000;
    await session.ok({ op: "tick", body: deltaTick({ tickId: 4, sinceTick: 3, objectives }) });
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 5, sinceTick: 4, objectives }),
    });
    expect(reply.commands.filter((command) => command.type !== "spawn_group")).toEqual([]);
  });
});

describe("modes and grants", () => {
  it("answers 404, 409 and 400 for grants and modes that cannot be", async () => {
    const unknown = await openSession();
    expect(await unknown.call({ op: "getSession" })).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
    expect(await unknown.call({ op: "grantAi", body: grantRequest(0) })).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
    const session = await opened();
    const now = session.clock.now;
    expect(await session.call({ op: "setMode", mode: "llm" })).toMatchObject({
      error: { code: "GRANT_REQUIRED" },
    });
    expect(
      await session.call({ op: "grantAi", body: grantRequest(now, { mission_epoch: 6 }) }),
    ).toMatchObject({
      error: { code: "STALE_EPOCH" },
    });
    expect(
      await session.call({ op: "grantAi", body: grantRequest(now, { expires_at_ms: now }) }),
    ).toMatchObject({
      error: { code: "BAD_REQUEST" },
    });
    expect((await session.ok({ op: "setMode", mode: "rule" })).mode).toBe("rule");
  });

  it("enters llm on a grant, lets the operator switch, and leaves on revoke", async () => {
    const session = await opened(noModel);
    const granted = await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    expect(granted).toMatchObject({
      mode: "llm",
      grant: { request_budget: 100, requests_used: 0, granted_by: "owner@example.com" },
    });
    expect((await session.ok({ op: "setMode", mode: "rule" })).mode).toBe("rule");
    expect((await session.ok({ op: "setMode", mode: "llm" })).mode).toBe("llm");
    expect(await session.ok({ op: "revokeAi" })).toMatchObject({ mode: "rule", grant: null });
    expect(await session.call({ op: "setMode", mode: "llm" })).toMatchObject({
      error: { code: "GRANT_REQUIRED" },
    });
  });

  it("falls back to rule when the grant's budget is spent or it expires", async () => {
    const spent = await opened({ ...noModel, decide: () => noOrders });
    await spent.ok({ op: "grantAi", body: grantRequest(spent.clock.now, { request_budget: 1 }) });
    await spent.alarm();
    expect(spent.journal.requests).toHaveLength(1);
    const reply = await spent.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(reply.commander_status.mode).toBe("rule");
    expect(await spent.call({ op: "setMode", mode: "llm" })).toMatchObject({
      error: { code: "GRANT_REQUIRED" },
    });

    const expired = await opened(noModel);
    await expired.ok({
      op: "grantAi",
      body: grantRequest(expired.clock.now, { expires_at_ms: expired.clock.now + 1_000 }),
    });
    expired.clock.now += 2_000;
    await expired.alarm();
    expect(expired.journal.requests).toHaveLength(0);
    expect((await expired.ok({ op: "getSession" })).summary.mode).toBe("rule");
  });

  it("goes degraded after three failures in a row, retries, and backs off twice as long", async () => {
    let healthy = false;
    const session = await opened({
      ...noModel,
      decide: () => (healthy ? noOrders : { status: "failed", message: "provider error" }),
    });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    let tickId = 1;
    const cycle = async (ms: number) => {
      session.clock.now += ms;
      tickId += 1;
      const reply = await session.ok({
        op: "tick",
        body: deltaTick({ tickId, sinceTick: tickId - 1, objectives }),
      });
      await session.alarm();
      return reply.commander_status.mode;
    };
    await session.alarm();
    expect(await cycle(46_000)).toBe("llm");
    expect(await cycle(46_000)).toBe("llm");
    // The third failure happened in the alarm above.
    expect((await session.ok({ op: "getSession" })).summary.mode).toBe("degraded");
    expect(session.journal.requests).toHaveLength(3);
    // The rule commander had every failed cycle.
    const actors = (await session.ok({ op: "getSession" })).decisions.map((entry) => entry.actor);
    expect(actors.filter((actor) => actor === "rule").length).toBeGreaterThanOrEqual(1);

    expect(await cycle(50_000)).toBe("degraded");
    expect(session.journal.requests).toHaveLength(3);
    // 120 s after entering degraded the model path is tried again, and fails again.
    expect(await cycle(50_000)).toBe("degraded");
    await cycle(25_000);
    expect(session.journal.requests).toHaveLength(4);
    expect((await session.ok({ op: "getSession" })).summary.mode).toBe("degraded");
    // Now the backoff is 240 s.
    await cycle(50_000);
    await cycle(50_000);
    await cycle(50_000);
    await cycle(50_000);
    expect(session.journal.requests).toHaveLength(4);
    healthy = true;
    await cycle(50_000);
    expect(session.journal.requests).toHaveLength(5);
    expect((await session.ok({ op: "getSession" })).summary.mode).toBe("llm");
  });
});

describe("the general", () => {
  const order = okDecide({
    intent: "Take the farm.",
    orders: [{ action: "attack", group_id: "g-b", objective_id: "obj-farm", intent: "Assault." }],
    standing_orders: [],
  });

  it("keeps at most one decision in flight and reports it as pending", async () => {
    let calls = 0;
    const session = await openSession(
      {
        ...noModel,
        decide: () => {
          calls += 1;
          return order;
        },
      },
      { detach: true },
    );
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({ op: "tick", body: first });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    // The alarm starts the model call and returns; ticks are answered meanwhile.
    await session.alarm();
    const during = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(during.commander_status.decision_pending).toBe(true);
    expect(during.commands).toEqual([]);
    await session.alarm();
    await Promise.all(session.pending);
    expect(calls).toBe(1);
    const after = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 3, sinceTick: 2, objectives }),
    });
    expect(after.commander_status.decision_pending).toBe(false);
    expect(after.commands).toHaveLength(1);
    // A second alarm inside the interval starts nothing.
    session.clock.now += 5_000;
    await session.alarm();
    await Promise.all(session.pending);
    expect(calls).toBe(1);
  });

  it("logs the whole decision and delivers its orders on a later tick", async () => {
    const session = await opened({ ...noModel, decide: () => order });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    const reply = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(reply.commands).toEqual([
      {
        command_id: "c7-1",
        type: "attack_group",
        params: { group_id: "g-b", destination: [1500, 20, 800] },
      },
    ]);
    const decision = (await session.ok({ op: "getSession" })).decisions[0];
    expect(decision).toMatchObject({
      actor: "general",
      trigger: "alarm",
      status: "applied",
      intent: "Take the farm.",
      model: "test/general",
      inference_status: "ok",
      latency_ms: 10,
      input_tokens: 100,
      output_tokens: 20,
    });
    const request = session.journal.requests[0]?.entry;
    expect(request?.request).toMatchObject({ tier: "stavka/commander", deadline_ms: 60_000 });
  });

  it("treats output that is not the order schema as a failed cycle and lets rules act", async () => {
    const session = await opened({ ...noModel, decide: () => okDecide({ orders: "all of them" }) });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    const decisions = (await session.ok({ op: "getSession" })).decisions;
    expect(decisions.map((entry) => [entry.actor, entry.status, entry.inference_status])).toEqual([
      ["rule", "applied", null],
      ["general", "failed", "invalid"],
    ]);
    expect(decisions[0]?.trigger).toBe("fallback:d7-1");
  });
});

describe("sergeants", () => {
  const withContact = (
    tickId: number,
    events = [event(tickId, "enemy_detected", "g-b", [700, 20, 450], "urgent")],
  ) =>
    deltaTick({
      tickId,
      sinceTick: tickId - 1,
      objectives,
      contacts: [contact("k-1", "g-b", [700, 20, 450])],
      events,
    });

  it("asks typed questions over computed facts, never a snapshot", async () => {
    const session = await opened({
      ...noModel,
      decide: () => noOrders,
      classify: () => okClassify({}),
    });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    session.clock.now += 2_000;
    await session.ok({ op: "tick", body: withContact(2) });
    await session.alarm();
    const classify = session.journal.requests.find((entry) => entry.entry.operation === "classify");
    expect(classify?.entry.request).toMatchObject({ tier: "stavka/sergeant", deadline_ms: 2_000 });
    const request = classify?.entry.request as { state: any; questions: Record<string, any> };
    expect(Object.keys(request.questions)).toEqual([
      "g0.action",
      "g0.threat",
      "g0.urgency",
      "g1.action",
      "g1.threat",
      "g1.urgency",
      "triage.early",
    ]);
    expect(request.questions["g0.action"].criteria).toHaveProperty("fall_back");
    expect(request.state.groups.g1).toMatchObject({
      group_id: "g-b",
      contacts_in_range: 1,
      nearest_contact_m: 100,
      strength_ratio: 8,
      may: ["press", "hold", "fall_back", "call_support"],
    });
    expect(JSON.stringify(request.state)).not.toContain("friendly_groups");
  });

  it("keeps the order when inference fails, and logs why", async () => {
    const session = await opened({
      ...noModel,
      decide: () => noOrders,
      classify: () => ({ status: "timeout", message: "deadline passed" }),
    });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    session.clock.now += 2_000;
    await session.ok({ op: "tick", body: withContact(2) });
    await session.alarm();
    const reply = await session.ok({ op: "tick", body: withContact(3, []) });
    expect(reply.commands).toEqual([]);
    const failed = (await session.ok({ op: "getSession" })).decisions.filter(
      (entry) => entry.actor === "sergeant",
    );
    expect(failed.length).toBe(3);
    expect(
      failed.every((entry) => entry.status === "failed" && entry.inference_status === "timeout"),
    ).toBe(true);
  });

  it("wakes the general early when triage says the events warrant it", async () => {
    const session = await opened({
      ...noModel,
      decide: () => noOrders,
      classify: () => okClassify({ "triage.early": { type: "noul", probability: 0.9 } }),
    });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    session.clock.now += 11_000;
    await session.ok({ op: "tick", body: withContact(2) });
    await session.alarm();
    const generalTriggers = async () =>
      (await session.ok({ op: "getSession" })).decisions
        .filter((entry) => entry.actor === "general")
        .map((entry) => entry.trigger);
    // A squad is in contact: triage's wake waits for the general's spacing
    // under fire, 90 s after its last call (`generalUnderFireMs`).
    expect(await generalTriggers()).toEqual(["alarm"]);
    session.clock.now += 80_000;
    await session.ok({ op: "tick", body: withContact(3, []) });
    await session.alarm();
    expect(await generalTriggers()).toEqual([`event:${identity.session_id}:7:2`, "alarm"]);
  });
});

describe("debrief", () => {
  it("is unavailable until the mission ends, then written from the log without a grant", async () => {
    const session = await opened();
    await session.alarm();
    expect(await session.ok({ op: "getDebrief" })).toEqual({
      status: "unavailable",
      markdown: null,
      model: null,
      written_at_ms: null,
    });
    await session.ok({ op: "disconnect", body: disconnectBody() });
    const debrief = await session.ok({ op: "getDebrief" });
    expect(debrief).toMatchObject({ status: "ready", model: null });
    expect(debrief.markdown).toContain("Rule commander (balanced)");
    expect(session.journal.requests).toHaveLength(0);
    expect((await session.ok({ op: "getSession" })).summary.mission_ended).toBe(true);
  });

  it("is written by stavka/heavy under a grant, and failed with the log kept when it cannot be", async () => {
    const written = await opened({
      ...noModel,
      decide: (request) =>
        request.tier === "stavka/heavy" ? okDecide({ markdown: "# What happened" }) : noOrders,
    });
    await written.ok({ op: "grantAi", body: grantRequest(written.clock.now) });
    await written.ok({ op: "disconnect", body: disconnectBody() });
    expect(await written.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# What happened",
      model: "test/general",
    });
    expect(written.journal.requests.at(-1)?.entry.request).toMatchObject({ tier: "stavka/heavy" });

    const failed = await opened({
      ...noModel,
      decide: () => ({ status: "failed", message: "provider error" }),
    });
    await failed.ok({ op: "grantAi", body: grantRequest(failed.clock.now) });
    await failed.ok({ op: "disconnect", body: disconnectBody() });
    const debrief = await failed.ok({ op: "getDebrief" });
    expect(debrief).toMatchObject({ status: "failed", model: null });
    expect(debrief.markdown).toContain("# Debrief");
  });
});
