import type { DecideResult } from "@stavka/inference-api";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  disconnectBody,
  fullTick,
  grantRequest,
  group,
  identity,
  objective,
} from "../eval/support/bodies";
import { makeHarness } from "../eval/support/harness";
import { runCall, type SessionCall, type SessionReplies } from "../src/api/sessions";
import { Inference, type Script, type Scripted } from "../src/inference/inference";
import { noModel, okDecide, openSession, type TestSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];
const end = { mission_epoch: identity.mission_epoch, ended_by: "owner@example.com" };

const attack = okDecide({
  intent: "Take the farm.",
  orders: [{ action: "attack", group_id: "g-b", objective_id: "obj-farm", intent: "Assault." }],
  standing_orders: [],
});

/** The general orders an attack; the heavy tier writes a debrief that counts its own calls. */
const models = (): Script & { heavy: number } => {
  const script = {
    heavy: 0,
    classify: noModel.classify,
    decide: (request: Parameters<Script["decide"]>[0]) => {
      if (request.tier !== "stavka/heavy") return attack;
      script.heavy += 1;
      return okDecide({ markdown: `# Debrief ${script.heavy}` });
    },
  };
  return script;
};

const opened = async (...args: Parameters<typeof openSession>) => {
  const session = await openSession(...args);
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  return session;
};

const tick = (session: TestSession, tickId: number) =>
  session.ok({ op: "tick", body: deltaTick({ tickId, sinceTick: tickId - 1, objectives }) });

describe("the owner ends the mission", () => {
  it("closes the epoch, drops orders that had not left and writes the debrief without a grant", async () => {
    const session = await opened();
    // The rule commander queues its orders; none has been sent yet.
    await session.alarm();
    const summary = await session.ok({ op: "endMission", body: end });
    expect(summary).toMatchObject({ mission_ended: true, mission_epoch: 7 });
    expect(session.published.at(-1)?.mission_ended).toBe(true);
    const debrief = await session.ok({ op: "getDebrief" });
    expect(debrief).toMatchObject({ status: "ready", model: null, cause: "operator" });
    expect(debrief.markdown).toContain("Rule commander (balanced)");
    expect(session.journal.requests).toHaveLength(0);

    const detail = await session.ok({ op: "getSession" });
    expect(detail.notes?.[0]?.text).toBe(
      "mission ended by owner@example.com: nothing more is decided in epoch 7",
    );
    const orders = detail.decisions.flatMap((entry) => entry.orders);
    expect(orders.length).toBeGreaterThan(0);
    expect(
      orders.every((order) => order.outcome === "rejected" && order.reason === "mission_ended"),
    ).toBe(true);

    // The game may go on ticking: it gets no commands, and no cycle runs.
    session.clock.now += 46_000;
    expect((await tick(session, 2)).commands).toEqual([]);
    await session.alarm();
    expect((await session.ok({ op: "getSession" })).decisions).toHaveLength(
      detail.decisions.length,
    );
    // Ending it again changes nothing.
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toEqual(debrief);
  });

  it("answers 404 for an unknown session and 409 for another epoch", async () => {
    const unknown = await openSession();
    expect(await unknown.call({ op: "endMission", body: end })).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
    const session = await opened();
    expect(
      await session.call({ op: "endMission", body: { ...end, mission_epoch: 6 } }),
    ).toMatchObject({ error: { code: "STALE_EPOCH" } });
    expect((await session.ok({ op: "getSession" })).summary.mission_ended).toBe(false);
  });

  it("has stavka/heavy write the debrief under a grant and discards a decision still in flight", async () => {
    // The general's answer is held back until the owner has ended the mission.
    let release: (result: Scripted<DecideResult>) => void = () => {};
    const held = new Promise<Scripted<DecideResult>>((resolve) => {
      release = resolve;
    });
    const harness = await makeHarness({
      detach: true,
      inference: Layer.succeed(Inference, {
        classify: () => Effect.die("no classify call was expected"),
        decide: (request) =>
          (request.tier === "stavka/heavy"
            ? Effect.succeed(okDecide({ markdown: "# Debrief 1" }))
            : Effect.promise(() => held)
          ).pipe(
            Effect.map((result) => ({ ...result, request_id: request.request_id }) as DecideResult),
          ),
      }),
    });
    const ok = async <Call extends SessionCall>(call: Call) => {
      const result = await Effect.runPromise(runCall(harness.engine, call));
      if (!result.ok) throw new Error(`${call.op} failed: ${result.error.code}`);
      return result.value as SessionReplies[Call["op"]];
    };
    await ok({ op: "connect", body: connectBody() });
    await ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
    await ok({ op: "grantAi", body: grantRequest(harness.clock.now) });
    await Effect.runPromise(harness.engine.alarm);
    await ok({ op: "endMission", body: end });
    release(attack);
    await Promise.all(harness.pending);
    expect(await ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# Debrief 1",
      model: "test/general",
      cause: "operator",
    });
    const detail = await ok({ op: "getSession" });
    expect(detail.decisions[0]).toMatchObject({
      actor: "general",
      status: "discarded",
      intent: "Take the farm.",
    });
    expect(detail.receipts).toEqual([]);
    const reply = await ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    expect(reply.commands).toEqual([]);
  });
});

describe("a session that goes away without ending the mission", () => {
  const granted = async (script: Script) => {
    const session = await opened(script);
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    return session;
  };

  it("gets one interim debrief when it times out, and the final one when the mission does end", async () => {
    const script = models();
    const session = await granted(script);
    await session.alarm();
    // No tick for more than a minute.
    session.clock.now += 61_000;
    await session.alarm();
    expect((await session.ok({ op: "getSession" })).summary).toMatchObject({
      connected: false,
      mission_ended: false,
    });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# Debrief 1",
      cause: "timed_out",
    });
    // Once per epoch: coming back and dropping again writes nothing new.
    await tick(session, 2);
    session.clock.now += 61_000;
    await session.alarm();
    await session.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    expect(script.heavy).toBe(1);
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({ cause: "timed_out" });
    // The addon then reports the real end: that debrief is the final one.
    await session.ok({ op: "disconnect", body: disconnectBody() });
    expect(script.heavy).toBe(2);
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      markdown: "# Debrief 2",
      cause: "mission_ended",
    });
    await session.ok({ op: "endMission", body: end });
    expect(script.heavy).toBe(2);
  });

  it("gets an interim debrief when it disconnects for another reason", async () => {
    const script = models();
    const session = await granted(script);
    await session.alarm();
    await session.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      status: "ready",
      cause: "disconnected",
    });
    expect((await session.ok({ op: "getSession" })).summary.mission_ended).toBe(false);
    // The owner's End mission replaces it.
    await session.ok({ op: "endMission", body: end });
    expect(await session.ok({ op: "getDebrief" })).toMatchObject({
      markdown: "# Debrief 2",
      cause: "operator",
    });
  });

  it("gets none without a grant, and none when it never decided anything", async () => {
    const unavailable = { status: "unavailable", markdown: null, model: null, written_at_ms: null };
    // Rule decisions, never granted.
    const ruled = await opened();
    await ruled.alarm();
    await ruled.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    expect(await ruled.ok({ op: "getDebrief" })).toEqual(unavailable);
    const silent = await opened();
    await silent.alarm();
    silent.clock.now += 61_000;
    await silent.alarm();
    expect(await silent.ok({ op: "getDebrief" })).toEqual(unavailable);
    // Granted, gone before the first decision.
    const script = models();
    const early = await granted(script);
    await early.ok({ op: "disconnect", body: disconnectBody("server_shutdown") });
    expect(await early.ok({ op: "getDebrief" })).toEqual(unavailable);
    expect(script.heavy).toBe(0);
  });
});
