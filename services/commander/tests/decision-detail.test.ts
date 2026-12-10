import { DECISION_JSON_LIMIT, DecisionDetail } from "@stavka/commander-api";
import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  connectBody,
  deltaTick,
  fullTick,
  grantRequest,
  group,
  mapBody,
  objective,
} from "../eval/support/bodies";
import { noModel, okDecide, openSession } from "./support/session";

const objectives = [
  objective("obj-hq", "HQ", [500, 20, 500], "friendly"),
  objective("obj-farm", "Farm", [1500, 20, 800], "neutral"),
];
const squads = [group("g-a", [520, 20, 520]), group("g-b", [600, 20, 450])];

/** One order the planner accepts and one it has to refuse: g-ghost does not exist. */
const answer = {
  intent: "Take the farm.",
  orders: [
    { action: "attack", group_id: "g-b", objective_id: "obj-farm", intent: "Assault." },
    { action: "attack", group_id: "g-ghost", objective_id: "obj-farm", intent: "Support." },
  ],
  standing_orders: [],
};

const granted = async () => {
  const session = await openSession({ ...noModel, decide: () => okDecide(answer) });
  await session.ok({ op: "connect", body: connectBody() });
  await session.ok({ op: "map", body: mapBody() });
  await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
  await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
  await session.alarm();
  const detail = await session.ok({ op: "getSession" });
  const general = detail.decisions.find((entry) => entry.actor === "general");
  if (general === undefined) throw new Error("the general did not decide");
  return { session, general };
};

describe("one decision end to end", () => {
  it("shows the facts given, the raw answer and each order with the planner's verdict", async () => {
    const { session, general } = await granted();
    const detail = await session.ok({ op: "getDecision", decision_id: general.id });
    // What the Commander answers is what the contract says.
    expect(() => Schema.decodeUnknownSync(DecisionDetail)(detail)).not.toThrow();
    expect(detail.entry).toEqual(general);
    expect(detail.mission_epoch).toBe(7);
    const asked = session.journal.requests[0]?.entry;
    if (asked?.operation !== "decide") throw new Error("the general's request was not recorded");
    expect(detail.request_id).toBe(asked.request.request_id);

    // The facts are the request's input, the raw answer is the model's own output.
    expect(detail.input.truncated).toBe(false);
    expect(JSON.parse(detail.input.json)).toEqual(asked.request.input);
    expect(detail.raw_output?.truncated).toBe(false);
    expect(JSON.parse(detail.raw_output?.json ?? "null")).toEqual(answer);

    expect(detail.orders).toHaveLength(2);
    const [accepted, rejected] = detail.orders;
    expect(accepted).toMatchObject({
      type: "attack_group",
      group_id: "g-b",
      intent: "Assault.",
      verdict: "accepted",
      verdict_reason: null,
      command: { status: "pending", decision_id: general.id, sent_tick_id: null },
    });
    expect(accepted?.command?.command_id).toBe(accepted?.command_id);
    expect(accepted?.command?.order?.state).toBe("queued");
    expect(JSON.parse(accepted?.params.json ?? "null")).toMatchObject({ group_id: "g-b" });
    expect(rejected).toMatchObject({
      group_id: "g-ghost",
      intent: "Support.",
      outcome: "rejected",
      verdict: "rejected",
      verdict_reason: "unknown_group",
      command: null,
    });
  });

  it("follows the command to its receipt", async () => {
    const { session, general } = await granted();
    const sent = await session.ok({
      op: "tick",
      body: deltaTick({ tickId: 2, sinceTick: 1, objectives }),
    });
    const commandId = sent.commands[0]?.command_id;
    expect(commandId).toBeDefined();
    await session.ok({
      op: "tick",
      body: deltaTick({
        tickId: 3,
        sinceTick: 2,
        objectives,
        receipts: [{ command_id: commandId!, status: "failed", reason: "group_not_found" }],
      }),
    });
    const detail = await session.ok({ op: "getDecision", decision_id: general.id });
    expect(detail.orders[0]).toMatchObject({
      command_id: commandId,
      outcome: "failed",
      // The planner's verdict stands; the addon's answer is on the command.
      verdict: "accepted",
      verdict_reason: null,
      command: {
        command_id: commandId,
        status: "failed",
        reason: "group_not_found",
        sent_tick_id: 2,
        order: { state: "failed", answer: { status: "failed", reason: "group_not_found" } },
      },
    });
  });

  it("marks an order dropped when the planner took its command back before sending", async () => {
    const { session, general } = await granted();
    await session.ok({
      op: "endMission",
      body: { mission_epoch: 7, ended_by: "owner@example.com" },
    });
    const detail = await session.ok({ op: "getDecision", decision_id: general.id });
    expect(detail.orders[0]).toMatchObject({
      outcome: "rejected",
      verdict: "dropped",
      verdict_reason: "mission_ended",
      command: null,
    });
    expect(detail.orders[1]).toMatchObject({
      verdict: "rejected",
      verdict_reason: "unknown_group",
    });
  });

  it("has no raw answer for the rule commander, and says so with null", async () => {
    const session = await openSession();
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
    await session.alarm();
    const [rule] = (await session.ok({ op: "getSession" })).decisions;
    expect(rule?.actor).toBe("rule");
    const detail = await session.ok({ op: "getDecision", decision_id: rule!.id });
    expect(detail.raw_output).toBeNull();
    expect(detail.request_id).toBeNull();
    expect(detail.orders.length).toBe(rule!.orders.length);
  });

  it("cuts a logged value that is too long and says it did", async () => {
    const long = { ...answer, intent: "x".repeat(DECISION_JSON_LIMIT + 10) };
    const session = await openSession({ ...noModel, decide: () => okDecide(long) });
    await session.ok({ op: "connect", body: connectBody() });
    await session.ok({ op: "tick", body: fullTick({ tickId: 1, groups: squads, objectives }) });
    await session.ok({ op: "grantAi", body: grantRequest(session.clock.now) });
    await session.alarm();
    const [first] = (await session.ok({ op: "getSession" })).decisions;
    const detail = await session.ok({ op: "getDecision", decision_id: first!.id });
    expect(detail.raw_output?.truncated).toBe(true);
    expect(detail.raw_output?.json).toHaveLength(DECISION_JSON_LIMIT);
    expect(() => Schema.decodeUnknownSync(DecisionDetail)(detail)).not.toThrow();
  });

  it("answers 404 for a decision or a session it does not have", async () => {
    const { session } = await granted();
    expect(await session.call({ op: "getDecision", decision_id: "d-none" })).toMatchObject({
      error: { code: "DECISION_NOT_FOUND" },
    });
    const unknown = await openSession();
    expect(await unknown.call({ op: "getDecision", decision_id: "d-none" })).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
  });
});
