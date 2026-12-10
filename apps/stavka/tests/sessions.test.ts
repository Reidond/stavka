import type {
  DecisionDetail,
  ReceiptEntry,
  SessionDetail,
  UnmatchedReceipt,
} from "@stavka/commander-api";
import { describe, expect, it } from "vitest";

import { accessToken, errorCode, harness, summary } from "./harness";

const session = "/api/operator/sessions/live-01/factions/OPFOR";
const owner = async () => ({ "cf-access-jwt-assertion": await accessToken() });

const empty: SessionDetail = {
  summary,
  mission: null,
  resources: null,
  groups: [],
  objectives: [],
  contacts: [],
  decisions: [],
  receipts: [],
};

const pending: ReceiptEntry = {
  command_id: "c3-1",
  status: "pending",
  reason: null,
  type: "attack_group",
  decision_id: "d-1",
  sent_tick_id: 40,
  updated_at_ms: 1_788_645_160_000,
  order: {
    command: {
      command_id: "c3-1",
      type: "attack_group",
      params: { group_id: "g-1", destination: [2179, 47.831, 2047] },
    },
    intent: "Take the lighthouse before reinforcements arrive.",
    group_id: "g-1",
    objective_id: "obj-lighthouse",
    state: "resent",
    attempts: 2,
    queued_at_ms: 1_788_645_100_000,
    sent_at_ms: 1_788_645_160_000,
    answer: null,
  },
};

const failed: ReceiptEntry = {
  command_id: "c3-2",
  status: "failed",
  reason: "group_not_controllable",
  type: "move_group",
  decision_id: null,
  sent_tick_id: 38,
  updated_at_ms: 1_788_645_150_000,
  order: {
    command: {
      command_id: "c3-2",
      type: "move_group",
      params: { group_id: "g-2", destination: [1200, 30, 900], behavior: "defend" },
    },
    intent: "",
    group_id: "g-2",
    objective_id: null,
    state: "failed",
    attempts: 1,
    queued_at_ms: 1_788_645_090_000,
    sent_at_ms: 1_788_645_140_000,
    answer: { status: "failed", reason: "group_not_controllable" },
  },
};

const unmatched: ReadonlyArray<UnmatchedReceipt> = [
  {
    command_id: "capture-spawn",
    status: "completed",
    reason: "g-capture-spawn",
    mission_epoch: 3,
    tick_id: 5,
    received_at_ms: 1_788_645_022_000,
  },
  {
    command_id: "capture-move",
    status: "failed",
    reason: null,
    mission_epoch: 2,
    tick_id: 4,
    received_at_ms: 1_788_645_020_000,
  },
];

/** A Commander that answers `getSession` with exactly these bytes. */
const rawCommander = (body: unknown) => ({
  fetch: async () =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } }),
});

describe("operator API: the war room", () => {
  it("passes each command's order and the unmatched receipts through unchanged", async () => {
    const app = harness();
    const detail: SessionDetail = {
      ...empty,
      receipts: [pending, failed],
      unmatched_receipts: unmatched,
    };
    app.commander.detail = detail;
    const response = await app.fetch(session, { headers: await owner() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(detail);
    expect(app.commander.received).toEqual([
      { call: "getSession", payload: { session_id: "live-01", faction: "OPFOR" } },
    ]);
  });

  it("keeps an empty unmatched list apart from a Commander that sent none", async () => {
    const app = harness();
    app.commander.detail = { ...empty, unmatched_receipts: [] };
    const reported = await app.fetch(session, { headers: await owner() });
    expect(await reported.json()).toEqual({ ...empty, unmatched_receipts: [] });
  });

  it("still reads a Commander deployed before the new fields", async () => {
    const { order: _order, ...legacy } = pending;
    const body = { ...empty, receipts: [legacy] };
    const response = await harness({ COMMANDER: rawCommander(body) }).fetch(session, {
      headers: await owner(),
    });
    expect(response.status).toBe(200);
    const read = (await response.json()) as Record<string, unknown>;
    expect(read).toEqual(body);
    expect("unmatched_receipts" in read).toBe(false);
  });

  it("answers 502 when the Commander's new fields break the contract", async () => {
    const broken = [
      { ...empty, unmatched_receipts: [{ ...unmatched[0], status: "pending" }] },
      { ...empty, unmatched_receipts: [{ ...unmatched[0], tick_id: -1 }] },
      { ...empty, receipts: [{ ...pending, order: { ...pending.order, state: "acknowledged" } }] },
      {
        ...empty,
        receipts: [
          {
            ...pending,
            order: { ...pending.order, command: { command_id: "c3-1", type: "nuke" } },
          },
        ],
      },
    ];
    for (const body of broken) {
      const response = await harness({ COMMANDER: rawCommander(body) }).fetch(session, {
        headers: await owner(),
      });
      expect(response.status).toBe(502);
      expect(await errorCode(response)).toBe("UPSTREAM_UNAVAILABLE");
    }
  });

  it("shows the war room to the owner only", async () => {
    const app = harness();
    app.commander.detail = { ...empty, unmatched_receipts: unmatched };
    const response = await app.fetch(session, {
      headers: { "cf-access-jwt-assertion": await accessToken({ email: "visitor@example.com" }) },
    });
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("OWNER_REQUIRED");
    expect(app.commander.received).toEqual([]);
  });
});

describe("operator API: rewrite the debrief with the model", () => {
  const json = { "content-type": "application/json" };

  it("asks in the verified owner's name, for the epoch the page showed", async () => {
    const app = harness();
    app.commander.debrief = {
      status: "ready",
      markdown: "# Debrief\n\nFrom the decision log.",
      model: null,
      written_at_ms: 1_788_645_300_000,
      cause: "operator",
      without_model: "no_grant",
      rewritable: true,
    };
    const response = await app.fetch(`${session}/debrief/rewrite`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({ mission_epoch: 3, requested_by: "someone-else@example.com" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "writing", rewritable: false });
    expect(app.commander.received).toEqual([
      {
        call: "rewriteDebrief",
        payload: {
          params: { session_id: "live-01", faction: "OPFOR" },
          payload: { mission_epoch: 3, requested_by: "owner@example.com" },
        },
      },
    ]);
  });

  it("keeps the Commander's refusal and refuses a body without an epoch", async () => {
    const app = harness();
    app.commander.fail = { code: "BAD_REQUEST", message: "nothing to rewrite" };
    const refused = await app.fetch(`${session}/debrief/rewrite`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({ mission_epoch: 3 }),
    });
    expect(refused.status).toBe(400);
    const empty = await harness().fetch(`${session}/debrief/rewrite`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);
  });

  it("lets nobody but the owner ask", async () => {
    const app = harness();
    const visitor = await app.fetch(`${session}/debrief/rewrite`, {
      method: "POST",
      headers: json,
      body: JSON.stringify({ mission_epoch: 3 }),
    });
    expect(visitor.status).toBeGreaterThanOrEqual(401);
    expect(visitor.status).toBeLessThan(404);
    expect(app.commander.received).toEqual([]);
  });
});

describe("operator API: end mission", () => {
  const json = { "content-type": "application/json" };

  it("ends the mission in the verified owner's name, for the epoch the page showed", async () => {
    const app = harness();
    const response = await app.fetch(`${session}/end`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({ mission_epoch: 3, ended_by: "someone-else@example.com" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mission_ended: true });
    expect(app.commander.received).toEqual([
      {
        call: "endMission",
        payload: {
          params: { session_id: "live-01", faction: "OPFOR" },
          payload: { mission_epoch: 3, ended_by: "owner@example.com" },
        },
      },
    ]);
  });

  it("keeps the Commander's 409 for another epoch and refuses a body without one", async () => {
    const app = harness();
    app.commander.fail = { code: "STALE_EPOCH", message: "the session is at epoch 4" };
    const stale = await app.fetch(`${session}/end`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({ mission_epoch: 3 }),
    });
    expect(stale.status).toBe(409);
    expect(await errorCode(stale)).toBe("STALE_EPOCH");
    const empty = await harness().fetch(`${session}/end`, {
      method: "POST",
      headers: { ...(await owner()), ...json },
      body: JSON.stringify({}),
    });
    expect(empty.status).toBe(400);
  });

  it("lets nobody but the owner end a mission, and not from another origin", async () => {
    const app = harness();
    const visitor = await app.fetch(`${session}/end`, {
      method: "POST",
      headers: {
        "cf-access-jwt-assertion": await accessToken({ email: "visitor@example.com" }),
        ...json,
      },
      body: JSON.stringify({ mission_epoch: 3 }),
    });
    expect(visitor.status).toBe(403);
    expect(await errorCode(visitor)).toBe("OWNER_REQUIRED");
    const foreign = await app.fetch(`${session}/end`, {
      method: "POST",
      headers: { ...(await owner()), ...json, origin: "https://evil.example" },
      body: JSON.stringify({ mission_epoch: 3 }),
    });
    expect(foreign.status).toBe(403);
    expect(await errorCode(foreign)).toBe("CROSS_ORIGIN");
    expect(app.commander.received).toEqual([]);
  });
});

describe("operator API: one decision", () => {
  const record: DecisionDetail = {
    entry: {
      id: "d-1",
      actor: "general",
      group_id: null,
      trigger: "alarm",
      status: "applied",
      intent: "Take the lighthouse.",
      orders: [
        {
          command_id: "c3-1",
          type: "attack_group",
          group_id: "g-1",
          intent: "Assault.",
          outcome: "queued",
          reason: null,
        },
      ],
      model: "scripted/commander",
      inference_status: "ok",
      started_at_ms: 1_788_645_090_000,
      latency_ms: 900,
      input_tokens: 1200,
      output_tokens: 80,
    },
    mission_epoch: 3,
    request_id: "live-01:3:g4",
    note: null,
    input: { json: '{\n  "groups": []\n}', truncated: false },
    raw_output: { json: '{\n  "intent": "Take the lighthouse."\n}', truncated: false },
    orders: [
      {
        command_id: "c3-1",
        type: "attack_group",
        group_id: "g-1",
        intent: "Assault.",
        outcome: "queued",
        reason: null,
        verdict: "accepted",
        verdict_reason: null,
        params: { json: '{\n  "group_id": "g-1"\n}', truncated: false },
        command: pending,
      },
    ],
  };

  it("passes the log record through unchanged, for the owner", async () => {
    const app = harness();
    app.commander.decision = record;
    const response = await app.fetch(`${session}/decisions/d-1`, { headers: await owner() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(record);
    expect(app.commander.received).toEqual([
      {
        call: "getDecision",
        payload: { session_id: "live-01", faction: "OPFOR", decision_id: "d-1" },
      },
    ]);
  });

  it("keeps the Commander's 404 for a decision it does not have", async () => {
    const response = await harness().fetch(`${session}/decisions/d-none`, {
      headers: await owner(),
    });
    expect(response.status).toBe(404);
    expect(await errorCode(response)).toBe("DECISION_NOT_FOUND");
  });

  it("shows nobody but the owner a decision's facts", async () => {
    const app = harness();
    app.commander.decision = record;
    const visitor = await app.fetch(`${session}/decisions/d-1`, {
      headers: { "cf-access-jwt-assertion": await accessToken({ email: "visitor@example.com" }) },
    });
    expect(visitor.status).toBe(403);
    expect(app.commander.received).toEqual([]);
  });
});
