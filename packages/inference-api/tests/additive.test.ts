import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { ClassifyResult, DecideResult, ProbeResult, TierMapping } from "../src/index";

const decodes = (schema: Schema.Top, value: unknown): boolean =>
  Exit.isSuccess(Schema.decodeUnknownExit(schema as never)(value));

const probe = {
  status: "ok",
  operation: "decide",
  model: "anthropic/claude-sonnet-5.5",
  latency_ms: 900,
  probed_at_ms: 1,
  message: "ok",
};

/** `GET /v1/tiers` exactly as the service answered before the added fields. */
const mappingBefore = {
  tiers: {
    "stavka/sergeant": null,
    "stavka/commander": {
      model: "anthropic/claude-sonnet-5.5",
      daily_spend_cap_usd: 5,
      last_probe: probe,
    },
    "stavka/heavy": null,
  },
  credentials: { anthropic_key_present: true },
  updated_at_ms: 1,
};

const observation = {
  provider: "anthropic",
  outcome: "region_refused",
  observed_at_ms: 2,
  source: "call",
  model: "anthropic/claude-sonnet-5.5",
  message: "refused",
  last_ok_at_ms: null,
};

describe("the fields added to the contract are optional", () => {
  it("still reads a mapping, a probe and a result written without them", () => {
    expect(decodes(TierMapping, mappingBefore)).toBe(true);
    expect(decodes(ProbeResult, probe)).toBe(true);
    const failed = { status: "failed", request_id: "r-1", message: "provider error" };
    expect(decodes(ClassifyResult, failed)).toBe(true);
    expect(decodes(DecideResult, failed)).toBe(true);
  });

  it("reads what each provider was last seen doing, and the calls the timer dropped", () => {
    const mapping = {
      ...mappingBefore,
      credentials: { anthropic_key_present: true, providers: [observation] },
      detached_calls: { not_started: 2, last_not_started_at_ms: 3 },
    };
    expect(decodes(TierMapping, mapping)).toBe(true);
    for (const outcome of ["ok", "unauthenticated", "limited", "region_refused", "failed"]) {
      expect(
        decodes(TierMapping, {
          ...mapping,
          credentials: {
            anthropic_key_present: false,
            providers: [{ ...observation, outcome }],
          },
        }),
      ).toBe(true);
    }
    expect(
      decodes(TierMapping, {
        ...mapping,
        credentials: {
          anthropic_key_present: true,
          providers: [{ ...observation, outcome: "present" }],
        },
      }),
    ).toBe(false);
  });

  it("names why a failed result or probe failed, for the three known causes only", () => {
    for (const failure of ["region_refused", "location_refused", "not_started"]) {
      const failed = { status: "failed", request_id: "r-1", message: "refused", failure };
      expect(decodes(ClassifyResult, failed)).toBe(true);
      expect(decodes(DecideResult, failed)).toBe(true);
      expect(decodes(ProbeResult, { ...probe, status: "failed", failure })).toBe(true);
    }
    expect(
      decodes(DecideResult, {
        status: "failed",
        request_id: "r-1",
        message: "x",
        failure: "other",
      }),
    ).toBe(false);
  });

  it("keeps the six statuses: a refusal by place is `failed`, not a new status", () => {
    expect(
      decodes(DecideResult, { status: "region_refused", request_id: "r-1", message: "x" }),
    ).toBe(false);
  });
});
