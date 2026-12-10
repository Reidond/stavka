import { Effect, Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  ClassifyRequest,
  ClassifyResult,
  DecideRequest,
  DecideResult,
  InferenceApi,
  requestHash,
  Status,
  Tier,
  TierSettings,
} from "../src";

const strict = { onExcessProperty: "error" } as const;
const accepts = (schema: Schema.Top, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as never, strict)(value));

const classify = {
  request_id: "r-1",
  tier: "stavka/sergeant",
  state: { facts: ["strength ratio 0.6", "contact 120 m north"] },
  questions: {
    threat: { type: "noul", text: "Is this contact a threat to the objective?" },
    reaction: {
      type: "choice",
      text: "What should the squad do?",
      criteria: { press: "attack now", hold: "keep position", fall_back: "withdraw" },
    },
    urgency: { type: "score", text: "How urgent is it?", criteria: ["low", "medium", "high"] },
  },
  deadline_ms: 2000,
};

const decide = {
  request_id: "r-2",
  tier: "stavka/commander",
  instructions: "Decide the next orders.",
  input: { objectives: [] },
  output_schema: { type: "object" },
  deadline_ms: 60000,
};

describe("inference contract", () => {
  it("names exactly three tiers and six statuses", () => {
    expect(Tier.literals).toEqual(["stavka/sergeant", "stavka/commander", "stavka/heavy"]);
    expect(Status.literals).toEqual([
      "ok",
      "invalid",
      "limited",
      "unauthenticated",
      "timeout",
      "failed",
    ]);
  });

  it("exposes the six operations of PRODUCT.md section 4.4", () => {
    const endpoints = Object.values(InferenceApi.groups).flatMap((group) =>
      Object.values(group.endpoints).map((endpoint) => `${endpoint.method} ${endpoint.path}`),
    );
    expect(endpoints.sort()).toEqual([
      "GET /v1/tiers",
      "GET /v1/usage",
      "POST /v1/classify",
      "POST /v1/decide",
      "POST /v1/probe",
      "PUT /v1/tiers",
    ]);
  });

  it("accepts classify for the sergeant tier only", () => {
    expect(accepts(ClassifyRequest, classify)).toBe(true);
    expect(accepts(ClassifyRequest, { ...classify, tier: "stavka/commander" })).toBe(false);
    expect(accepts(ClassifyRequest, { ...classify, questions: {} })).toBe(false);
    expect(accepts(ClassifyRequest, { ...classify, model: "typesafe/jev" })).toBe(false);
  });

  it("accepts decide for the commander and heavy tiers only", () => {
    expect(accepts(DecideRequest, decide)).toBe(true);
    expect(accepts(DecideRequest, { ...decide, tier: "stavka/heavy" })).toBe(true);
    expect(accepts(DecideRequest, { ...decide, tier: "stavka/sergeant" })).toBe(false);
  });

  it("carries answers with probabilities and non-ok statuses without them", () => {
    const base = { request_id: "r-1", model: "typesafe/jev-1.13.0", latency_ms: 180 };
    expect(
      accepts(ClassifyResult, {
        ...base,
        status: "ok",
        usage: { input_tokens: 210, output_tokens: 0 },
        answers: {
          threat: { type: "noul", probability: 0.91 },
          reaction: {
            type: "choice",
            label: "hold",
            confidence: 0.7,
            probabilities: { press: 0.2, hold: 0.7, fall_back: 0.1 },
          },
          urgency: { type: "score", score: 2, confidence: 0.6, probabilities: [0.1, 0.3, 0.6] },
        },
      }),
    ).toBe(true);
    expect(
      accepts(ClassifyResult, {
        status: "limited",
        request_id: "r-1",
        reason: "spend_cap",
        reset_at_ms: null,
        message: "daily cap reached",
      }),
    ).toBe(true);
    for (const status of ["invalid", "unauthenticated", "timeout", "failed"]) {
      expect(accepts(DecideResult, { status, request_id: "r-2", message: "" })).toBe(true);
    }
    expect(accepts(DecideResult, { status: "ok", request_id: "r-2" })).toBe(false);
  });

  it("replaces the whole tier mapping", () => {
    const setting = { model: "typesafe/jev-1.13.0", daily_spend_cap_usd: 5 };
    expect(
      accepts(TierSettings, {
        "stavka/sergeant": setting,
        "stavka/commander": null,
        "stavka/heavy": null,
      }),
    ).toBe(true);
    expect(accepts(TierSettings, { "stavka/sergeant": setting })).toBe(false);
  });
});

describe("request hash", () => {
  const hash = (request: unknown) =>
    Effect.runPromise(requestHash({ operation: "decide", request: request as never }));

  it("sorts object keys", () => {
    expect(canonicalJson({ b: 1, a: [true, null, { d: "x", c: 2 }] })).toBe(
      '{"a":[true,null,{"c":2,"d":"x"}],"b":1}',
    );
  });

  it("ignores request_id, deadline_ms and key order, and nothing else", async () => {
    const original = await hash(decide);
    expect(original).toMatch(/^[0-9a-f]{64}$/);
    const { input, ...rest } = decide;
    const reordered = { ...rest, input, deadline_ms: 1, request_id: "other" };
    expect(await hash(reordered)).toBe(original);
    expect(await hash({ ...decide, instructions: "Decide differently." })).not.toBe(original);
    expect(await hash({ ...decide, tier: "stavka/heavy" })).not.toBe(original);
  });
});
