import type { ClassifyResult, DecideResult } from "@stavka/inference-api";
import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { InferenceService } from "../src/inference-service";
import {
  type BackendError,
  BackendFailed,
  BackendInvalid,
  BackendLimited,
  BackendTimeout,
  BackendUnauthenticated,
} from "../src/model-backend";
import {
  classifyOk,
  classifyRequest,
  decideRequest,
  decideText,
  HAIKU,
  harness,
  JEV,
  OPUS,
  SETTINGS,
  SONNET,
  withProbes,
} from "./harness";

const saved = Effect.gen(function* () {
  const service = yield* InferenceService;
  yield* service.putTiers(SETTINGS);
  return service;
});

const NO_USAGE = { input_tokens: 0, output_tokens: 0 };

const failures: ReadonlyArray<{
  readonly name: string;
  readonly error: BackendError;
  readonly expected: Record<string, unknown>;
}> = [
  {
    name: "limited",
    error: new BackendLimited({
      reason: "rate_limit",
      reset_at_ms: 1_800_000,
      message: "slow down",
    }),
    expected: {
      status: "limited",
      reason: "rate_limit",
      reset_at_ms: 1_800_000,
      message: "slow down",
    },
  },
  {
    name: "unauthenticated",
    error: new BackendUnauthenticated({ message: "key rejected" }),
    expected: { status: "unauthenticated", message: "key rejected" },
  },
  {
    name: "timeout",
    error: new BackendTimeout({ message: "gateway timed out" }),
    expected: { status: "timeout", message: "gateway timed out" },
  },
  {
    name: "failed",
    error: new BackendFailed({ message: "provider error" }),
    expected: { status: "failed", message: "provider error" },
  },
];

describe("classify", () => {
  it("answers ok with the exact model, usage and every answer", async () => {
    const h = harness(withProbes({}));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toMatchObject({
      status: "ok",
      request_id: "c-1",
      model: JEV,
      usage: { input_tokens: 1000, output_tokens: 0 },
      answers: {
        threat: { type: "noul", probability: 0.9 },
        reaction: { type: "choice", label: "press" },
        urgency: { type: "score", score: 1 },
      },
    });
    expect(h.live().classify).toHaveLength(1);
    expect(h.live().classify[0]?.model).toBe(JEV);
  });

  it.each(failures)("maps a backend $name outcome to that status", async ({ error, expected }) => {
    const h = harness(withProbes({ classify: () => Effect.fail(error) }));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toEqual({ request_id: "c-1", ...expected });
    // One backend, one call: nothing is retried and nothing else is tried.
    expect(h.live().classify).toHaveLength(1);
    expect(h.live().decide).toHaveLength(0);
  });

  it("answers invalid when the backend could not read the model's reply", async () => {
    const h = harness(
      withProbes({
        classify: () =>
          Effect.fail(new BackendInvalid({ message: "unexpected shape", usage: NO_USAGE })),
      }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toEqual({ status: "invalid", request_id: "c-1", message: "unexpected shape" });
  });

  it.each([
    {
      name: "an answer has the wrong type",
      answers: {
        threat: { type: "score", score: 0, confidence: 1, probabilities: [1, 0] },
      },
    },
    {
      name: "a choice names an unknown label",
      answers: {
        reaction: { type: "choice", label: "charge", confidence: 1, probabilities: {} },
      },
    },
    {
      name: "a score is outside its levels",
      answers: {
        urgency: { type: "score", score: 3, confidence: 1, probabilities: [0, 0, 1] },
      },
    },
  ] as const)("answers invalid when $name", async ({ answers }) => {
    const h = harness(
      withProbes({
        classify: (call) => {
          const ok = classifyOk(call);
          return Effect.succeed({ ...ok, answers: { ...ok.answers, ...answers } });
        },
      }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result.status).toBe("invalid");
    expect(h.live().classify).toHaveLength(1);
  });

  it("answers invalid when a question is left unanswered", async () => {
    const h = harness(
      withProbes({
        classify: () =>
          Effect.succeed({
            answers: { threat: { type: "noul", probability: 0.5 } },
            usage: { input_tokens: 10, output_tokens: 0 },
          }),
      }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toMatchObject({ status: "invalid", message: "no answer for question reaction" });
  });
});

describe("decide", () => {
  it("answers ok on a first valid output without a repair", async () => {
    const h = harness(
      withProbes({ decide: () => Effect.succeed(decideText('{"orders":["hold"]}')) }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest());
      }),
    );
    expect(result).toMatchObject({
      status: "ok",
      model: SONNET,
      output: { orders: ["hold"] },
      usage: { input_tokens: 100, output_tokens: 50 },
    });
    expect(h.live().decide).toHaveLength(1);
    expect(h.live().decide[0]?.repair).toBeUndefined();
  });

  it("accepts JSON wrapped in one code fence", async () => {
    const h = harness(
      withProbes({ decide: () => Effect.succeed(decideText('```json\n{"orders":[]}\n```')) }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest());
      }),
    );
    expect(result).toMatchObject({ status: "ok", output: { orders: [] } });
  });

  it("uses the heavy tier's own model", async () => {
    const h = harness(withProbes({}));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest({ tier: "stavka/heavy" }));
      }),
    );
    expect(result).toMatchObject({ status: "ok", model: OPUS });
  });

  it("makes exactly one repair attempt and returns its valid output", async () => {
    const h = harness(
      withProbes({
        decide: (_call, attempt) =>
          Effect.succeed(
            // Attempts 1 and 2 are the two decide probes of `putTiers`.
            attempt === 3 ? decideText('{"orders":"hold"}') : decideText('{"orders":["hold"]}'),
          ),
      }),
    );
    const { result, usage } = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        const result = yield* service.decide(decideRequest());
        return { result, usage: yield* service.usage({ from: undefined, to: undefined }) };
      }),
    );
    expect(result).toMatchObject({
      status: "ok",
      output: { orders: ["hold"] },
      // Both attempts are paid for.
      usage: { input_tokens: 200, output_tokens: 100 },
    });
    const calls = h.live().decide;
    expect(calls).toHaveLength(2);
    expect(calls[1]?.repair?.previous).toBe('{"orders":"hold"}');
    expect(calls[1]?.repair?.problems.join(" ")).toContain("orders");
    // One request is one call in the usage record, however many attempts.
    expect(usage.rows).toEqual([
      {
        day: expect.any(String),
        tier: "stavka/commander",
        model: SONNET,
        calls: 1,
        input_tokens: 200,
        output_tokens: 100,
        spend_usd: (200 * 2 + 100 * 10) / 1_000_000,
      },
    ]);
  });

  it("answers invalid after the one repair attempt also fails", async () => {
    const h = harness(withProbes({ decide: () => Effect.succeed(decideText("not json")) }));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest());
      }),
    );
    expect(result).toMatchObject({ status: "invalid", request_id: "d-1" });
    expect((result as { message: string }).message).toContain("after one repair attempt");
    expect(h.live().decide).toHaveLength(2);
  });

  it("repairs a reply the backend could not read", async () => {
    const h = harness(
      withProbes({
        decide: (_call, attempt) =>
          attempt === 3
            ? Effect.fail(
                new BackendInvalid({
                  message: "stopped with max_tokens",
                  usage: { input_tokens: 7, output_tokens: 3 },
                }),
              )
            : Effect.succeed(decideText('{"orders":[]}')),
      }),
    );
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest());
      }),
    );
    expect(result).toMatchObject({
      status: "ok",
      usage: { input_tokens: 107, output_tokens: 53 },
    });
    expect(h.live().decide[1]?.repair).toEqual({
      previous: "",
      problems: ["stopped with max_tokens"],
    });
  });

  it.each(failures)("maps a backend $name outcome to that status", async ({ error, expected }) => {
    const h = harness(withProbes({ decide: () => Effect.fail(error) }));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* service.decide(decideRequest());
      }),
    );
    expect(result).toEqual({ request_id: "d-1", ...expected });
    // No repair and no other backend after a failure that is not a bad output.
    expect(h.live().decide).toHaveLength(1);
    expect(h.live().classify).toHaveLength(0);
  });

  it("rejects an output_schema it cannot use as a bad request", async () => {
    const h = harness(withProbes({}));
    const error = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return yield* Effect.flip(
          service.decide(decideRequest({ output_schema: { $ref: "#/$defs/missing" } })),
        );
      }),
    );
    expect(error._tag).toBe("BadRequestError");
    expect(h.live().decide).toHaveLength(0);
  });
});

describe("idempotency", () => {
  it("returns the stored result for a repeated request_id without a second call", async () => {
    const h = harness(withProbes({}));
    const [first, second] = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        const first = yield* service.classify(classifyRequest());
        // The deadline is not part of the request's identity.
        const second = yield* service.classify(classifyRequest({ deadline_ms: 500 }));
        return [first, second] as const;
      }),
    );
    expect(second).toEqual(first);
    expect(h.live().classify).toHaveLength(1);
  });

  it("stores failures too, so a repeat does not call the model again", async () => {
    const h = harness(
      withProbes({ decide: () => Effect.fail(new BackendFailed({ message: "provider error" })) }),
    );
    const [first, second] = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return [
          yield* service.decide(decideRequest()),
          yield* service.decide(decideRequest()),
        ] as const;
      }),
    );
    expect(first.status).toBe("failed");
    expect(second).toEqual(first);
    expect(h.live().decide).toHaveLength(1);
  });

  it("refuses a request_id reused for a different request", async () => {
    const h = harness(withProbes({}));
    const error = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        yield* service.classify(classifyRequest());
        return yield* Effect.flip(
          service.classify(classifyRequest({ state: { facts: ["something else"] } })),
        );
      }),
    );
    expect(error._tag).toBe("BadRequestError");
    expect(h.live().classify).toHaveLength(1);
  });

  it("keeps classify and decide ids apart", async () => {
    const h = harness(withProbes({}));
    const [classified, decided] = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        return [
          yield* service.classify(classifyRequest({ request_id: "same" })),
          yield* service.decide(decideRequest({ request_id: "same" })),
        ] as const;
      }),
    );
    expect(classified.status).toBe("ok");
    expect(decided.status).toBe("ok");
  });

  it("serves a concurrent repeat from the call already in flight", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const h = harness(
      withProbes({
        classify: (call) => Deferred.await(gate).pipe(Effect.as(classifyOk(call))),
      }),
    );
    const results = await h.run(
      Effect.gen(function* () {
        const service = yield* saved;
        const first = yield* Effect.forkChild(service.classify(classifyRequest()));
        const second = yield* Effect.forkChild(service.classify(classifyRequest()));
        yield* Effect.yieldNow;
        yield* Effect.sleep("20 millis");
        yield* Deferred.succeed(gate, undefined);
        return [yield* Fiber.join(first), yield* Fiber.join(second)] as const;
      }),
    );
    expect(results[0].status).toBe("ok");
    expect(results[1]).toEqual(results[0]);
    expect(h.live().classify).toHaveLength(1);
  });
});

describe("daily spend cap", () => {
  it("returns limited once the tier's spend reaches its cap, until the next UTC day", async () => {
    // 100 input and 50 output tokens of Sonnet cost 0.0007 USD.
    const h = harness(withProbes({}));
    const day = 86_400_000;
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(10 * day + 5_000);
        yield* service.putTiers({
          ...SETTINGS,
          "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.001 },
        });
        const first = yield* service.decide(decideRequest({ request_id: "d-1" }));
        const second = yield* service.decide(decideRequest({ request_id: "d-2" }));
        const third = yield* service.decide(decideRequest({ request_id: "d-3" }));
        // Another tier has its own cap.
        const heavy = yield* service.decide(
          decideRequest({ request_id: "d-4", tier: "stavka/heavy" }),
        );
        yield* TestClock.setTime(11 * day + 1);
        const nextDay = yield* service.decide(decideRequest({ request_id: "d-5" }));
        return { first, second, third, heavy, nextDay };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(results.first.status).toBe("ok");
    // 0.0007 is under the cap, so the second call runs and takes it to 0.0014.
    expect(results.second.status).toBe("ok");
    expect(results.third).toEqual({
      status: "limited",
      request_id: "d-3",
      reason: "spend_cap",
      reset_at_ms: 11 * day,
      message: "tier stavka/commander reached its daily spend cap of 0.001 USD",
    });
    expect(results.heavy.status).toBe("ok");
    expect(results.nextDay.status).toBe("ok");
    expect(h.live().decide).toHaveLength(4);
  });

  it("treats a cap of zero as closed", async () => {
    const h = harness(withProbes({}));
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers({
          ...SETTINGS,
          "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 0 },
        });
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toMatchObject({ status: "limited", reason: "spend_cap" });
    expect(h.live().classify).toHaveLength(0);
  });
});

describe("deadline", () => {
  /** A call that never answers; it reports when it began and when it was cancelled. */
  const hanging = () => {
    const flag = { interrupted: false };
    const started = Effect.runSync(Deferred.make<void>());
    const call = Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Effect.never),
      Effect.onInterrupt(() =>
        Effect.sync(() => {
          flag.interrupted = true;
        }),
      ),
    );
    // The request hash is a real promise, so wait for the call instead of
    // assuming the fiber reached it before the test clock moves.
    return { flag, call, started: Deferred.await(started).pipe(Effect.andThen(Effect.yieldNow)) };
  };

  it("cancels a classify call at its deadline and answers timeout", async () => {
    const { flag, call, started } = hanging();
    const h = harness(withProbes({ classify: () => call }));
    const { early, result, repeat } = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* saved;
        const fiber = yield* Effect.forkChild(service.classify(classifyRequest()));
        yield* started;
        yield* TestClock.adjust("1999 millis");
        const early = flag.interrupted;
        yield* TestClock.adjust("1 millis");
        const result = yield* Fiber.join(fiber);
        const repeat = yield* service.classify(classifyRequest());
        return { early, result, repeat };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(early).toBe(false);
    expect(flag.interrupted).toBe(true);
    expect(result).toEqual({
      status: "timeout",
      request_id: "c-1",
      message: "no answer within 2000 ms; the call was cancelled",
    });
    // The timeout is the stored result of that request_id.
    expect(repeat).toEqual(result);
    expect(h.live().classify).toHaveLength(1);
  });

  it("applies one deadline across a decision and its repair, and still records usage", async () => {
    const { flag, call, started } = hanging();
    const h = harness(
      withProbes({
        decide: (request) =>
          request.repair === undefined ? Effect.succeed(decideText("not json")) : call,
      }),
    );
    const { result, usage } = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* saved;
        const fiber = yield* Effect.forkChild(
          service.decide(decideRequest({ deadline_ms: 60_000 })),
        );
        yield* started;
        yield* TestClock.adjust("60 seconds");
        const result = yield* Fiber.join(fiber);
        return { result, usage: yield* service.usage({ from: undefined, to: undefined }) };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(result.status).toBe("timeout");
    expect(flag.interrupted).toBe(true);
    expect(usage.rows).toMatchObject([
      { tier: "stavka/commander", calls: 1, input_tokens: 100, output_tokens: 50 },
    ]);
  });
});

describe("tiers", () => {
  it("shows the shipped proposals as unprobed and resolves nothing from them", async () => {
    const h = harness({});
    const { mapping, classified, decided } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        return {
          mapping: yield* service.getTiers,
          classified: yield* service.classify(classifyRequest()),
          decided: yield* service.decide(decideRequest()),
        };
      }),
    );
    expect(mapping).toEqual({
      tiers: {
        "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 1, last_probe: null },
        "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5, last_probe: null },
        "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5, last_probe: null },
      },
      credentials: { anthropic_key_present: false, providers: [] },
      detached_calls: { not_started: 0, last_not_started_at_ms: null },
      updated_at_ms: null,
    });
    const unmapped = (result: ClassifyResult | DecideResult) =>
      expect(result).toMatchObject({ status: "failed" });
    unmapped(classified);
    unmapped(decided);
    expect(h.backend.classifyCalls).toHaveLength(0);
    expect(h.backend.decideCalls).toHaveLength(0);
  });

  it("saves a mapping after every exact model answers its probe", async () => {
    const h = harness(withProbes({}));
    const mapping = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers(SETTINGS);
        return yield* service.getTiers;
      }),
    );
    expect(mapping.updated_at_ms).toEqual(expect.any(Number));
    expect(mapping.tiers["stavka/sergeant"]).toMatchObject({
      model: JEV,
      last_probe: { status: "ok", operation: "classify", model: JEV, message: "ok" },
    });
    expect(mapping.tiers["stavka/heavy"]).toMatchObject({
      model: OPUS,
      last_probe: { status: "ok", operation: "decide", model: OPUS },
    });
    expect(h.backend.classifyCalls.map((call) => call.model)).toEqual([JEV]);
    expect(h.backend.decideCalls.map((call) => call.model).sort()).toEqual([OPUS, SONNET]);
  });

  it("saves nothing and reports the failing probes when one model fails", async () => {
    const h = harness({
      classify: (call) => Effect.succeed(classifyOk(call)),
      decide: (call) =>
        call.model === OPUS
          ? Effect.fail(new BackendUnauthenticated({ message: "key rejected" }))
          : Effect.succeed(decideText('{"ok":true}')),
    });
    const { error, mapping, classified } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const error = yield* Effect.flip(service.putTiers(SETTINGS));
        return {
          error,
          mapping: yield* service.getTiers,
          classified: yield* service.classify(classifyRequest()),
        };
      }),
    );
    expect(error._tag).toBe("ProbeRejectedError");
    expect(error).toMatchObject({
      probes: [{ status: "unauthenticated", operation: "decide", model: OPUS }],
    });
    expect(mapping.updated_at_ms).toBeNull();
    // The sergeant probe succeeded, and its tier is still not saved.
    expect(classified.status).toBe("failed");
  });

  it("rejects a probe whose output does not satisfy the probe schema", async () => {
    const h = harness({
      classify: (call) => Effect.succeed(classifyOk(call)),
      decide: () => Effect.succeed(decideText("I am fine, thanks")),
    });
    const probe = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        return yield* service.probe({ operation: "decide", model: SONNET });
      }),
    );
    expect(probe).toMatchObject({ status: "invalid", operation: "decide", model: SONNET });
    // A probe is one call: no repair attempt.
    expect(h.backend.decideCalls).toHaveLength(1);
  });

  it("keeps the previous mapping when a replacement is rejected", async () => {
    let reject = false;
    const h = harness({
      classify: (call) =>
        reject
          ? Effect.fail(new BackendFailed({ message: "model not found" }))
          : Effect.succeed(classifyOk(call)),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const mapping = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const before = yield* service.putTiers(SETTINGS);
        reject = true;
        // The sergeant's model changes, so it is probed, and the probe fails.
        yield* Effect.flip(
          service.putTiers({
            ...SETTINGS,
            "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 1 },
            "stavka/heavy": null,
          }),
        );
        return { before, after: yield* service.getTiers };
      }),
    );
    expect(mapping.after.tiers).toEqual(mapping.before.tiers);
    expect(mapping.after.updated_at_ms).toBe(mapping.before.updated_at_ms);
  });

  it("leaves a tier set to null unmapped", async () => {
    const h = harness(withProbes({}));
    const { mapping, decided } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const mapping = yield* service.putTiers({ ...SETTINGS, "stavka/heavy": null });
        return {
          mapping,
          decided: yield* service.decide(decideRequest({ tier: "stavka/heavy" })),
        };
      }),
    );
    expect(mapping.tiers["stavka/heavy"]).toBeNull();
    expect(decided.status).toBe("failed");
    expect(h.backend.decideCalls.map((call) => call.model)).toEqual([SONNET]);
  });

  it.each([
    { name: "a moving alias", model: "typesafe/jev-latest" },
    { name: "a model without a configured price", model: "typesafe/jev-9.9.9" },
  ])("refuses $name before probing", async ({ model }) => {
    const h = harness(withProbes({}));
    const error = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        return yield* Effect.flip(
          service.putTiers({
            ...SETTINGS,
            "stavka/sergeant": { model, daily_spend_cap_usd: 1 },
          }),
        );
      }),
    );
    expect(error._tag).toBe("BadRequestError");
    expect(h.backend.classifyCalls).toHaveLength(0);
    expect(h.backend.decideCalls).toHaveLength(0);
  });

  it("reports the operator's statement about the key and no observation before any call", async () => {
    const h = harness({}, { ANTHROPIC_KEY_IN_GATEWAY: "true" });
    const mapping = await h.run(InferenceService.use((service) => service.getTiers));
    expect(mapping.credentials).toEqual({ anthropic_key_present: true, providers: [] });
    expect(mapping.detached_calls).toEqual({ not_started: 0, last_not_started_at_ms: null });
  });
});

describe("usage", () => {
  it("reports calls, tokens and spend per tier and day, within the asked range", async () => {
    const h = harness(withProbes({}));
    const day = 86_400_000;
    const reports = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(20 * day);
        yield* service.putTiers(SETTINGS);
        yield* service.classify(classifyRequest({ request_id: "a" }));
        yield* service.classify(classifyRequest({ request_id: "b" }));
        yield* TestClock.setTime(21 * day);
        yield* service.decide(decideRequest({ request_id: "c" }));
        return {
          all: yield* service.usage({ from: undefined, to: undefined }),
          first: yield* service.usage({ from: undefined, to: "1970-01-21" }),
          second: yield* service.usage({ from: "1970-01-22", to: "1970-01-22" }),
          inverted: yield* Effect.flip(service.usage({ from: "1970-01-22", to: "1970-01-21" })),
        };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(reports.all.rows).toEqual([
      {
        day: "1970-01-21",
        tier: "stavka/sergeant",
        model: JEV,
        calls: 2,
        input_tokens: 2000,
        output_tokens: 0,
        spend_usd: (2000 * 0.042) / 1_000_000,
      },
      {
        day: "1970-01-22",
        tier: "stavka/commander",
        model: SONNET,
        calls: 1,
        input_tokens: 100,
        output_tokens: 50,
        spend_usd: 0.0007,
      },
    ]);
    expect(reports.first.rows.map((row) => row.day)).toEqual(["1970-01-21"]);
    expect(reports.second.rows.map((row) => row.day)).toEqual(["1970-01-22"]);
    expect(reports.inverted._tag).toBe("BadRequestError");
  });
});
