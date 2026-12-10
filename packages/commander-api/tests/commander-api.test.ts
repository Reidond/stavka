import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  CommanderApi,
  Debrief,
  DECISION_JSON_LIMIT,
  DECISION_LIST_LIMITS,
  DecisionDetail,
  EndMissionRequest,
  RewriteDebriefRequest,
  GrantRequest,
  ModelPause,
  ModeRequest,
  ReceiptOrder,
  SessionDetail,
  SessionSummary,
  UNMATCHED_RECEIPT_LIMIT,
  UnmatchedReceipt,
} from "../src";

const strict = { onExcessProperty: "error" } as const;
const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as never, strict)(value));

const grant = {
  mission_epoch: 3,
  request_budget: 500,
  expires_at_ms: 1_788_650_000_000,
  granted_by: "owner@example.com",
};

const summary: SessionSummary = {
  session_id: "live-01",
  faction: "OPFOR",
  mission_id: "conflict-arland",
  mission_epoch: 3,
  map_name: "Arland",
  doctrine: "balanced",
  mode: "llm",
  connected: true,
  mission_ended: false,
  last_tick_id: 41,
  last_tick_at_ms: 1_788_645_160_000,
  group_count: 1,
  grant: { ...grant, granted_at_ms: 1_788_645_000_000, requests_used: 12 },
};

describe("commander contract", () => {
  it("exposes game forwarding and the operator surface", () => {
    const endpoints = Object.values(CommanderApi.groups).flatMap((group) =>
      Object.entries(group.endpoints).map(
        ([name, endpoint]) => `${group.identifier}.${name} ${endpoint.method} ${endpoint.path}`,
      ),
    );
    expect(endpoints.sort()).toEqual([
      "game.connect POST /v1/game/connect",
      "game.disconnect POST /v1/game/disconnect",
      "game.map POST /v1/game/map",
      "game.tick POST /v1/game/tick",
      "operator.endMission POST /v1/sessions/:session_id/factions/:faction/end",
      "operator.getDebrief GET /v1/sessions/:session_id/factions/:faction/debrief",
      "operator.getDecision GET /v1/sessions/:session_id/factions/:faction/decisions/:decision_id",
      "operator.getSession GET /v1/sessions/:session_id/factions/:faction",
      "operator.grantAi PUT /v1/sessions/:session_id/factions/:faction/grant",
      "operator.listSessions GET /v1/sessions",
      "operator.revokeAi DELETE /v1/sessions/:session_id/factions/:faction/grant",
      "operator.rewriteDebrief POST /v1/sessions/:session_id/factions/:faction/debrief/rewrite",
      "operator.setMode PUT /v1/sessions/:session_id/factions/:faction/mode",
    ]);
  });

  it("bounds a grant by epoch, budget and expiry", () => {
    expect(accepts(GrantRequest, grant)).toBe(true);
    expect(accepts(GrantRequest, { ...grant, request_budget: 0 })).toBe(false);
    const { expires_at_ms: _omitted, ...unbounded } = grant;
    expect(accepts(GrantRequest, unbounded)).toBe(false);
  });

  it("lets an operator choose rule or llm but not degraded", () => {
    expect(accepts(ModeRequest, { mode: "rule" })).toBe(true);
    expect(accepts(ModeRequest, { mode: "llm" })).toBe(true);
    expect(accepts(ModeRequest, { mode: "degraded" })).toBe(false);
  });

  it("describes the war room with decisions, intents, outcomes and receipts", () => {
    const detail = {
      summary,
      mission: null,
      resources: null,
      groups: [],
      objectives: [],
      contacts: [],
      decisions: [
        {
          id: "d-1",
          actor: "general",
          group_id: null,
          trigger: "alarm",
          status: "applied",
          intent: "Take the lighthouse before reinforcements arrive.",
          orders: [
            {
              command_id: "cmd-1",
              type: "attack_group",
              group_id: "g-cmd-1",
              intent: "Assault the lighthouse from the east.",
              outcome: "accepted",
              reason: null,
            },
          ],
          model: "anthropic/example-model",
          inference_status: "ok",
          started_at_ms: 1_788_645_100_000,
          latency_ms: 8200,
          input_tokens: 3100,
          output_tokens: 420,
        },
      ],
      receipts: [
        {
          command_id: "cmd-1",
          status: "accepted",
          reason: null,
          type: "attack_group",
          decision_id: "d-1",
          sent_tick_id: 40,
          updated_at_ms: 1_788_645_160_000,
        },
      ],
    };
    expect(accepts(SessionDetail, detail)).toBe(true);
    expect(accepts(SessionDetail, { ...detail, summary: { ...summary, mode: "auto" } })).toBe(
      false,
    );
  });

  it("adds the order behind a receipt and the unmatched receipts without breaking older bodies", () => {
    const base = {
      summary,
      mission: null,
      resources: null,
      groups: [],
      objectives: [],
      contacts: [],
      decisions: [],
    };
    const receipt = {
      command_id: "c3-1",
      status: "pending",
      reason: null,
      type: "attack_group",
      decision_id: "d-1",
      sent_tick_id: 40,
      updated_at_ms: 1_788_645_160_000,
    };
    const order = {
      command: {
        command_id: "c3-1",
        type: "attack_group",
        params: { group_id: "g-1", destination: [2179, 47.831, 2047] },
      },
      intent: "Assault the lighthouse from the east.",
      group_id: "g-1",
      objective_id: "obj-lighthouse",
      state: "resent",
      attempts: 2,
      queued_at_ms: 1_788_645_100_000,
      sent_at_ms: 1_788_645_160_000,
      answer: null,
    };
    const unmatched = {
      command_id: "capture-spawn",
      status: "accepted",
      reason: "g-capture-spawn",
      mission_epoch: 3,
      tick_id: 4,
      received_at_ms: 1_788_645_020_000,
    };
    // A Commander from before the fields: no `order`, no `unmatched_receipts`.
    expect(accepts(SessionDetail, { ...base, receipts: [receipt] })).toBe(true);
    const full = {
      ...base,
      receipts: [{ ...receipt, order }],
      unmatched_receipts: [unmatched],
    };
    expect(accepts(SessionDetail, full)).toBe(true);
    // An app from before the fields decodes as `HttpApiClient` does, without
    // the strict option: a key its schema does not know is dropped, not refused.
    const { unmatched_receipts: _later, ...older } = SessionDetail.fields;
    const read = Schema.decodeUnknownExit(Schema.Struct(older))(full);
    expect(Exit.isSuccess(read) && !("unmatched_receipts" in read.value)).toBe(true);
    expect(accepts(SessionDetail, { ...full, unmatched_receipts: [] })).toBe(true);
    for (const state of ["queued", "sent", "resent", "expired"]) {
      expect(accepts(ReceiptOrder, { ...order, state })).toBe(true);
    }
    expect(
      accepts(ReceiptOrder, {
        ...order,
        state: "failed",
        answer: { status: "failed", reason: "group_not_controllable" },
      }),
    ).toBe(true);
    expect(accepts(ReceiptOrder, { ...order, state: "acknowledged" })).toBe(false);
    expect(accepts(ReceiptOrder, { ...order, answer: { status: "pending", reason: null } })).toBe(
      false,
    );
    // The addon's statuses only, and no more than the Commander's bound.
    expect(accepts(UnmatchedReceipt, { ...unmatched, status: "pending" })).toBe(false);
    expect(UNMATCHED_RECEIPT_LIMIT).toBe(128);
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ ...unmatched, command_id: `x-${index}` }));
    expect(accepts(SessionDetail, { ...full, unmatched_receipts: many(128) })).toBe(true);
    expect(accepts(SessionDetail, { ...full, unmatched_receipts: many(129) })).toBe(false);
  });

  it("reports a debrief that is not written yet", () => {
    expect(
      accepts(Debrief, { status: "unavailable", markdown: null, model: null, written_at_ms: null }),
    ).toBe(true);
  });

  it("says why a model path is paused and keeps the session log, without breaking older bodies", () => {
    const pause = {
      reason: "3 general failures in a row (timeout)",
      since_ms: 1_788_645_100_000,
      until_ms: 1_788_645_220_000,
      flagged: false,
    };
    expect(accepts(ModelPause, pause)).toBe(true);
    expect(accepts(ModelPause, { ...pause, flagged: "yes" })).toBe(false);
    // A Commander from before the keys sends neither; one that knows them sends both.
    expect(accepts(SessionSummary, summary)).toBe(true);
    const paused = {
      ...summary,
      mode: "degraded",
      degraded: pause,
      sergeants_suspended: null,
    };
    expect(accepts(SessionSummary, paused)).toBe(true);
    expect(
      accepts(SessionSummary, {
        ...summary,
        degraded: null,
        sergeants_suspended: { ...pause, reason: "unauthenticated", flagged: true },
      }),
    ).toBe(true);
    // An app from before the keys drops them and still reads the summary.
    const {
      degraded: _degraded,
      sergeants_suspended: _sergeants,
      ...olderFields
    } = SessionSummary.fields;
    const read = Schema.decodeUnknownExit(Schema.Struct(olderFields))(paused);
    expect(Exit.isSuccess(read) && !("degraded" in read.value)).toBe(true);

    const detail = {
      summary: paused,
      mission: null,
      resources: null,
      groups: [],
      objectives: [],
      contacts: [],
      decisions: [],
      receipts: [],
    };
    expect(accepts(SessionDetail, detail)).toBe(true);
    expect(
      accepts(SessionDetail, {
        ...detail,
        notes: [{ at_ms: 1_788_645_100_000, text: "degraded: 3 general failures in a row" }],
      }),
    ).toBe(true);
    expect(
      accepts(SessionDetail, {
        ...detail,
        notes: Array.from({ length: 51 }, () => ({ at_ms: 1, text: "note" })),
      }),
    ).toBe(false);
    expect(DECISION_LIST_LIMITS).toEqual({ general: 200, rule: 100, sergeant: 100 });
  });

  it("ends a mission by epoch and says why a debrief was written", () => {
    const end = { mission_epoch: 3, ended_by: "owner@example.com" };
    expect(accepts(EndMissionRequest, end)).toBe(true);
    expect(accepts(EndMissionRequest, { ended_by: "owner@example.com" })).toBe(false);
    expect(accepts(EndMissionRequest, { mission_epoch: 3 })).toBe(false);
    const debrief = {
      status: "ready",
      markdown: "# Debrief",
      model: null,
      written_at_ms: 1_788_645_300_000,
    };
    // A Commander from before `cause` sends none.
    expect(accepts(Debrief, debrief)).toBe(true);
    for (const cause of ["mission_ended", "operator", "disconnected", "timed_out"]) {
      expect(accepts(Debrief, { ...debrief, cause })).toBe(true);
    }
    expect(accepts(Debrief, { ...debrief, cause: "crashed" })).toBe(false);
  });

  it("says why a debrief has no model's text and takes the owner's request to rewrite it", () => {
    const debrief = {
      status: "ready",
      markdown: "# Debrief",
      model: null,
      written_at_ms: 1_788_645_300_000,
      cause: "operator",
    };
    // A Commander from before the keys sends neither.
    expect(accepts(Debrief, debrief)).toBe(true);
    for (const without_model of ["no_grant", "budget_spent", "grant_expired", "model_failed"]) {
      expect(accepts(Debrief, { ...debrief, without_model, rewritable: true })).toBe(true);
    }
    expect(accepts(Debrief, { ...debrief, without_model: "asleep" })).toBe(false);
    expect(accepts(Debrief, { ...debrief, rewritable: "yes" })).toBe(false);
    const rewrite = { mission_epoch: 3, requested_by: "owner@example.com" };
    expect(accepts(RewriteDebriefRequest, rewrite)).toBe(true);
    expect(accepts(RewriteDebriefRequest, { mission_epoch: 3 })).toBe(false);
    expect(accepts(RewriteDebriefRequest, { requested_by: "owner@example.com" })).toBe(false);
  });

  it("carries one decision end to end, with bounded logged values", () => {
    const logged = { json: "{}", truncated: false };
    const order = {
      command_id: "d-1-r1",
      type: "attack_group",
      group_id: "g-9",
      intent: "Support.",
      outcome: "rejected",
      reason: "unknown_group",
      verdict: "rejected",
      verdict_reason: "unknown_group",
      params: logged,
      command: null,
    };
    const detail = {
      entry: {
        id: "d-1",
        actor: "general",
        group_id: null,
        trigger: "alarm",
        status: "applied",
        intent: "Take the farm.",
        orders: [],
        model: null,
        inference_status: null,
        started_at_ms: 1_788_645_090_000,
        latency_ms: null,
        input_tokens: null,
        output_tokens: null,
      },
      mission_epoch: 3,
      request_id: null,
      note: null,
      input: logged,
      raw_output: null,
      orders: [order],
    };
    expect(accepts(DecisionDetail, detail)).toBe(true);
    expect(accepts(DecisionDetail, { ...detail, raw_output: logged })).toBe(true);
    expect(accepts(DecisionDetail, { ...detail, orders: [{ ...order, verdict: "ignored" }] })).toBe(
      false,
    );
    const { input: _input, ...partial } = detail;
    expect(accepts(DecisionDetail, partial)).toBe(false);
    const long = { json: "x".repeat(DECISION_JSON_LIMIT + 1), truncated: true };
    expect(accepts(DecisionDetail, { ...detail, input: long })).toBe(false);
  });
});
