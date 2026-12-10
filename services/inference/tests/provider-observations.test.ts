import { Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { DetachedStartTimeout } from "../src/detached-calls";
import { InferenceService } from "../src/inference-service";
import {
  type BackendError,
  BackendFailed,
  BackendInvalid,
  BackendLimited,
  BackendUnauthenticated,
} from "../src/model-backend";
import { backendErrorFromThrown, startWithinMs } from "../src/workers-ai-backend";
import {
  classifyOk,
  classifyRequest,
  decideRequest,
  decideText,
  HAIKU,
  harness,
  isProbe,
  JEV,
  SETTINGS,
  SONNET,
} from "./harness";

// The sentence the deployment got for `typesafe/jev` on 2026-12-10.
const REGION =
  "AiGatewayError: 7003: User Input Error: Typesafe is not available in your region (HTTP 451)";
const LOCATION = "AiGatewayError: 2054: Permission denied error: Request not allowed";

describe("refusals by place read as what they are", () => {
  it("names a region refusal and says what the owner can do", () => {
    const error = backendErrorFromThrown(new Error(REGION));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "region_refused" });
    expect(error.message).toMatch(/^The provider does not serve this region \(HTTP 451\)\./);
    expect(error.message).toContain("map the tier to a model from another provider");
    expect(error.message).toContain("Typesafe is not available in your region");
    expect(error.message.length).toBeLessThanOrEqual(500);
  });

  it.each([
    "AiGatewayError: 7003: Typesafe is not available in your region",
    "This model is unavailable in your region",
    "Provider returned HTTP 451",
    "upstream answered with status code 451",
    "Not available in your country",
  ])("recognises %s", (message) => {
    expect(backendErrorFromThrown(new Error(message))).toMatchObject({
      _tag: "BackendFailed",
      failure: "region_refused",
    });
  });

  it("names a location refusal, which is not a bad key", () => {
    const error = backendErrorFromThrown(new Error(LOCATION));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "location_refused" });
    expect(error.message).toMatch(/^The provider answered 403 to a call made with the stored key/);
    expect(error.message).toContain("Provider Keys page");
    expect(error.message).toContain("Request not allowed");
  });

  it.each([
    "AiGatewayError: 7003: User Input Error",
    "AiGatewayError: 2002: Model execution failed",
    "request 4510 failed",
  ])("leaves %s a plain failure", (message) => {
    const error = backendErrorFromThrown(new Error(message));
    expect(error._tag).toBe("BackendFailed");
    expect(error).not.toHaveProperty("failure");
  });

  it("names a call the timer never started, which was not sent", () => {
    const error = backendErrorFromThrown(new DetachedStartTimeout(1000, 3));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "not_started", sent: false });
    expect(error.message).toContain("the call was not started within 1000 ms");
    expect(error.message).toContain("nothing was sent to the provider");
  });

  it("lets a detached call wait half its deadline, between half a second and five", () => {
    expect(startWithinMs(2000)).toBe(1000);
    expect(startWithinMs(10_000)).toBe(5000);
    expect(startWithinMs(60_000)).toBe(5000);
    expect(startWithinMs(600)).toBe(500);
    expect(startWithinMs(1)).toBe(500);
  });

  it("carries the kind through a result and a probe, with the status unchanged", async () => {
    const h = harness({
      classify: (call) =>
        isProbe(call) && call.model === HAIKU
          ? Effect.succeed(classifyOk(call))
          : Effect.fail(backendErrorFromThrown(new Error(REGION))),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const { probe, result, repeat } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const probe = yield* service.probe({ operation: "classify", model: JEV });
        yield* service.putTiers({
          ...SETTINGS,
          "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 1 },
        });
        const result = yield* service.classify(classifyRequest());
        // The stored result still decodes and still carries the kind.
        return { probe, result, repeat: yield* service.classify(classifyRequest()) };
      }),
    );
    expect(probe).toMatchObject({ status: "failed", failure: "region_refused", model: JEV });
    expect(probe.message).toContain("does not serve this region");
    expect(result).toMatchObject({ status: "failed", failure: "region_refused" });
    expect(repeat).toEqual(result);
  });

  it("puts no kind on any other result", async () => {
    const h = harness({
      classify: (call) =>
        isProbe(call)
          ? Effect.succeed(classifyOk(call))
          : Effect.fail(new BackendFailed({ message: "provider error" })),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const result = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers(SETTINGS);
        return yield* service.classify(classifyRequest());
      }),
    );
    expect(result).toEqual({ status: "failed", request_id: "c-1", message: "provider error" });
  });
});

describe("what was observed of each provider", () => {
  /** A saved mapping, then one live classify (typesafe) or decide (anthropic) that ends as given. */
  const after = (operation: "classify" | "decide", error: BackendError | null) => {
    const h = harness({
      classify: (call) =>
        isProbe(call) || operation !== "classify" || error === null
          ? Effect.succeed(classifyOk(call))
          : Effect.fail(error),
      decide: (call) =>
        isProbe(call)
          ? Effect.succeed(decideText('{"ok":true}'))
          : operation !== "decide" || error === null
            ? Effect.succeed(decideText('{"orders":[]}'))
            : Effect.fail(error),
    });
    return Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(1_000);
        yield* service.putTiers(SETTINGS);
        yield* TestClock.setTime(5_000);
        if (operation === "classify") yield* service.classify(classifyRequest());
        else yield* service.decide(decideRequest());
        return (yield* service.getTiers).credentials.providers ?? [];
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
  };

  it("records the probes of a save, per provider, ordered by provider", async () => {
    const h = harness({
      classify: (call) => Effect.succeed(classifyOk(call)),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const providers = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(1_000);
        return (yield* service.putTiers(SETTINGS)).credentials.providers;
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(providers).toEqual([
      {
        provider: "anthropic",
        outcome: "ok",
        observed_at_ms: 1_000,
        source: "probe",
        model: expect.stringMatching(/^anthropic\//),
        message: "ok",
        last_ok_at_ms: 1_000,
      },
      {
        provider: "typesafe",
        outcome: "ok",
        observed_at_ms: 1_000,
        source: "probe",
        model: JEV,
        message: "ok",
        last_ok_at_ms: 1_000,
      },
    ]);
  });

  it("replaces a probe with the last real call", async () => {
    const providers = await after("decide", null);
    expect(providers.find((entry) => entry.provider === "anthropic")).toEqual({
      provider: "anthropic",
      outcome: "ok",
      observed_at_ms: 5_000,
      source: "call",
      model: SONNET,
      message: "ok",
      last_ok_at_ms: 5_000,
    });
  });

  it.each([
    {
      name: "a rejected key",
      error: new BackendUnauthenticated({ message: "AiGatewayError: 2009: Unauthorized" }),
      outcome: "unauthenticated",
    },
    {
      name: "a rate limit",
      error: new BackendLimited({ reason: "rate_limit", reset_at_ms: null, message: "slow down" }),
      outcome: "limited",
    },
    {
      name: "a location refusal",
      error: backendErrorFromThrown(new Error(LOCATION)),
      outcome: "region_refused",
    },
    {
      name: "any other failure",
      error: new BackendFailed({ message: "provider error" }),
      outcome: "failed",
    },
  ])("shows $name as $outcome and keeps when the provider last answered", async (row) => {
    const providers = await after("decide", row.error);
    expect(providers.find((entry) => entry.provider === "anthropic")).toMatchObject({
      outcome: row.outcome,
      observed_at_ms: 5_000,
      source: "call",
      model: SONNET,
      message: row.error.message,
      last_ok_at_ms: 1_000,
    });
    // The other provider's observation is its own.
    expect(providers.find((entry) => entry.provider === "typesafe")).toMatchObject({
      outcome: "ok",
      observed_at_ms: 1_000,
    });
  });

  it("shows a region refusal on the provider that refused", async () => {
    const providers = await after("classify", backendErrorFromThrown(new Error(REGION)));
    expect(providers.find((entry) => entry.provider === "typesafe")).toMatchObject({
      outcome: "region_refused",
      source: "call",
      model: JEV,
      last_ok_at_ms: 1_000,
    });
  });

  it("counts an unusable reply as an answer: the provider took the call", async () => {
    const providers = await after(
      "classify",
      new BackendInvalid({
        message: "no answer for question threat",
        usage: { input_tokens: 5, output_tokens: 1 },
      }),
    );
    expect(providers.find((entry) => entry.provider === "typesafe")).toMatchObject({
      outcome: "ok",
      observed_at_ms: 5_000,
      message: "answered; the reply was not usable: no answer for question threat",
      last_ok_at_ms: 5_000,
    });
  });

  it("observes nothing from a call that was not sent, and counts the one the timer dropped", async () => {
    const h = harness({
      classify: (call) => Effect.succeed(classifyOk(call)),
      decide: (call) =>
        isProbe(call)
          ? Effect.succeed(decideText('{"ok":true}'))
          : Effect.fail(backendErrorFromThrown(new DetachedStartTimeout(5000, 5))),
    });
    const { result, mapping, capped } = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(1_000);
        yield* service.putTiers(SETTINGS);
        yield* TestClock.setTime(5_000);
        const result = yield* service.decide(decideRequest());
        // A closed tier refuses before any call.
        yield* service.putTiers({
          ...SETTINGS,
          "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 0 },
        });
        const capped = yield* service.classify(classifyRequest());
        return { result, capped, mapping: yield* service.getTiers };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(result).toMatchObject({ status: "failed", failure: "not_started" });
    expect(capped).toMatchObject({ status: "limited", reason: "spend_cap" });
    expect(mapping.detached_calls).toEqual({ not_started: 1, last_not_started_at_ms: 5_000 });
    expect(mapping.credentials.providers).toMatchObject([
      { provider: "anthropic", outcome: "ok", observed_at_ms: 1_000, source: "probe" },
      { provider: "typesafe", outcome: "ok", observed_at_ms: 1_000, source: "probe" },
    ]);
  });

  it("observes nothing for an id the backend refuses without calling", async () => {
    const h = harness({
      classify: () =>
        Effect.fail(new BackendFailed({ sent: false, message: "not a classify model" })),
    });
    const providers = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.probe({ operation: "classify", model: "someone/else-1" });
        return (yield* service.getTiers).credentials.providers;
      }),
    );
    expect(providers).toEqual([]);
  });

  it("shows a deadline that passed without an answer as failed", async () => {
    const started = Effect.runSync(Deferred.make<void>());
    const h = harness({
      classify: (call) =>
        isProbe(call)
          ? Effect.succeed(classifyOk(call))
          : Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
      decide: () => Effect.succeed(decideText('{"ok":true}')),
    });
    const providers = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers(SETTINGS);
        const fiber = yield* Effect.forkChild(service.classify(classifyRequest()));
        yield* Deferred.await(started).pipe(Effect.andThen(Effect.yieldNow));
        yield* TestClock.adjust("2000 millis");
        yield* Fiber.join(fiber);
        return (yield* service.getTiers).credentials.providers ?? [];
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(providers.find((entry) => entry.provider === "typesafe")).toMatchObject({
      outcome: "failed",
      source: "call",
      message: "no answer within 2000 ms; the call was cancelled",
    });
  });
});
