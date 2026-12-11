import { ConfigProvider, Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { InferenceConfigLive } from "../src/config";
import { DetachedStartTimeout } from "../src/detached-calls";
import { ModelBackend } from "../src/model-backend";
import {
  AiBinding,
  type AiBindingShape,
  backendErrorFromThrown,
  startWithinMs,
  WorkersAiBackendLive,
} from "../src/workers-ai-backend";
import { classifyRequest, decideRequest, ENV, JEV, SONNET } from "./harness";

interface Recorded {
  readonly model: string;
  readonly inputs: Record<string, unknown>;
  readonly options: Parameters<AiBindingShape["runDetached"]>[2];
  readonly detached: boolean;
}

const backend = (
  respond: (call: Recorded) => Promise<unknown>,
  env: Record<string, string> = {},
) => {
  const calls: Array<Recorded> = [];
  const layer = WorkersAiBackendLive.pipe(
    Layer.provide(
      Layer.succeed(AiBinding, {
        // The only way to call: the binding has no call started from the request.
        runDetached: (model, inputs, options) => {
          const call = { model, inputs, options, detached: true };
          calls.push(call);
          return respond(call);
        },
      }),
    ),
    Layer.provide(InferenceConfigLive),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...ENV, ...env } }))),
    Layer.orDie,
  );
  return {
    calls,
    run: <A, E>(effect: Effect.Effect<A, E, ModelBackend>) =>
      Effect.runPromise(effect.pipe(Effect.provide(layer))),
  };
};

// The response example on Cloudflare's model page for typesafe/jev.
const jevResponse = (model = "jev-1.13.0") => ({
  model,
  answers: {
    threat: { type: "noul", noul: 0.95 },
    reaction: {
      type: "choice",
      choice: "hold",
      confidence: 0.8,
      probabilities: { press: 0.13, hold: 0.87, fall_back: 0 },
    },
    urgency: {
      type: "score",
      score: 1.05,
      confidence: 0.93,
      legend: { "0": "low", "1": "medium", "2": "high" },
      probabilities: { "0": 0, "1": 0.95, "2": 0.05 },
    },
  },
  usage: { input_tokens: 426, output_tokens: 73 },
});

const anthropicResponse = (text: string, extra: Record<string, unknown> = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-sonnet-5-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: { input_tokens: 120, output_tokens: 30 },
  ...extra,
});

const classify = (model = JEV) =>
  ModelBackend.use((service) => service.classify({ model, request: classifyRequest() }));
const decide = (call: { model?: string; repair?: { previous: string; problems: string[] } } = {}) =>
  ModelBackend.use((service) =>
    service.decide({
      model: call.model ?? SONNET,
      request: decideRequest(),
      ...(call.repair === undefined ? {} : { repair: call.repair }),
    }),
  );

describe("Workers AI classify (Jev)", () => {
  it("calls typesafe/jev through the gateway with Jev's question shape", async () => {
    const b = backend(async () => jevResponse());
    const output = await b.run(classify());
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]?.model).toBe("typesafe/jev");
    expect(b.calls[0]?.detached).toBe(true);
    expect(b.calls[0]?.options.gateway).toEqual({ id: "test-gateway" });
    // The same bound as an Anthropic call: half the request's deadline.
    expect(b.calls[0]?.options.startWithinMs).toBe(startWithinMs(classifyRequest().deadline_ms));
    expect(b.calls[0]?.options.signal).toBeInstanceOf(AbortSignal);
    expect(b.calls[0]?.inputs).toEqual({
      state: { facts: ["contact 120 m north", "strength ratio 0.6"] },
      questions: {
        threat: { type: "noul", instructions: "Is this contact a threat to the objective?" },
        reaction: {
          type: "choice",
          instructions: "What should the squad do?",
          criteria: { press: "attack now", hold: "keep position", fall_back: "withdraw" },
        },
        urgency: {
          type: "score",
          instructions: "How urgent is it?",
          criteria: ["low", "medium", "high"],
        },
      },
    });
    expect(output).toEqual({
      answers: {
        threat: { type: "noul", probability: 0.95 },
        reaction: {
          type: "choice",
          label: "hold",
          confidence: 0.8,
          probabilities: { press: 0.13, hold: 0.87, fall_back: 0 },
        },
        // 1.05 is Jev's weighted level; the contract's score is a level index.
        urgency: { type: "score", score: 1, confidence: 0.93, probabilities: [0, 0.95, 0.05] },
      },
      usage: { input_tokens: 426, output_tokens: 73 },
    });
  });

  it("fails as not_started, with nothing sent, when the timer does not start the call", async () => {
    const b = backend(async () => {
      throw new DetachedStartTimeout(1000, 4);
    });
    const error = await b.run(Effect.flip(classify()));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "not_started", sent: false });
    expect((error as { message: string }).message).toContain(
      "the call was not started within 1000 ms",
    );
  });

  it("reads TypeSafe's 451 through the gateway (7003) as a refusal by region", async () => {
    const b = backend(async () => {
      throw new Error("AiGatewayError: 7003: Typesafe is not available in your region");
    });
    const error = await b.run(Effect.flip(classify()));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "region_refused" });
    expect(error).not.toHaveProperty("sent", false);
    expect((error as { message: string }).message).toMatch(
      /^The provider does not serve this region \(HTTP 451\)\./,
    );
    expect(b.calls[0]?.detached).toBe(true);
  });

  it("aborts a Jev call when the calling fiber is interrupted", async () => {
    let signal: AbortSignal | undefined;
    const b = backend((call) => {
      signal = call.options.signal;
      return new Promise(() => {});
    });
    const result = await b.run(classify().pipe(Effect.timeoutOption("20 millis")));
    expect(result._tag).toBe("None");
    expect(signal?.aborted).toBe(true);
  });

  it("names a later version by its suffixed id", async () => {
    const b = backend(async () => jevResponse("jev-1.14.0"));
    await b.run(classify("typesafe/jev-1.14.0"));
    expect(b.calls[0]?.model).toBe("typesafe/jev-1.14.0");
  });

  it("fails when the pinned version is not the one that answered", async () => {
    const b = backend(async () => jevResponse("jev-1.15.0"));
    const error = await b.run(Effect.flip(classify()));
    expect(error).toMatchObject({
      _tag: "BackendFailed",
      message: "typesafe/jev-1.13.0 is pinned but typesafe/jev answered as jev-1.15.0",
    });
  });

  it.each(["typesafe/jev", "typesafe/jev-latest", "openai/gpt-5.6"])(
    "refuses %s without calling the binding",
    async (model) => {
      const b = backend(async () => jevResponse());
      const error = await b.run(Effect.flip(classify(model)));
      expect(error._tag).toBe("BackendFailed");
      expect(b.calls).toHaveLength(0);
    },
  );

  it("reports an unexpected response shape as invalid", async () => {
    const b = backend(async () => ({ response: "hello" }));
    expect((await b.run(Effect.flip(classify())))._tag).toBe("BackendInvalid");
  });

  it("reports a missing answer as invalid and keeps the usage", async () => {
    const b = backend(async () => {
      const { urgency: _urgency, ...answers } = jevResponse().answers;
      return { ...jevResponse(), answers };
    });
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendInvalid",
      usage: { input_tokens: 426, output_tokens: 73 },
    });
  });
});

describe("Workers AI decide (Anthropic)", () => {
  it("sends one Anthropic Messages turn with no tools", async () => {
    const b = backend(async () => anthropicResponse('{"orders":[]}'));
    const output = await b.run(decide());
    expect(output).toEqual({
      text: '{"orders":[]}',
      usage: { input_tokens: 120, output_tokens: 30 },
    });
    const call = b.calls[0];
    expect(call?.model).toBe(SONNET);
    expect(call?.detached).toBe(true);
    expect(call?.options.gateway).toEqual({ id: "test-gateway" });
    expect(Object.keys(call?.inputs ?? {}).sort()).toEqual(["max_tokens", "messages", "system"]);
    expect(call?.inputs.max_tokens).toBe(4096);
    expect(call?.inputs.messages).toEqual([
      { role: "user", content: '{"objectives":["alpha"],"groups":3}' },
    ]);
    expect(call?.inputs.system).toContain("Decide the next orders.");
    expect(call?.inputs.system).toContain(JSON.stringify(decideRequest().output_schema));
  });

  it("adds output_config.format only when configured to", async () => {
    const b = backend(async () => anthropicResponse("{}"), {
      ANTHROPIC_STRUCTURED_OUTPUT: "output_config",
      DECIDE_MAX_OUTPUT_TOKENS: "512",
    });
    await b.run(decide());
    expect(b.calls[0]?.inputs.max_tokens).toBe(512);
    expect(b.calls[0]?.inputs.output_config).toEqual({
      format: { type: "json_schema", schema: decideRequest().output_schema },
    });
    expect(b.calls[0]?.inputs).not.toHaveProperty("tools");
  });

  it("puts the rejected reply and its problems into the repair request", async () => {
    const b = backend(async () => anthropicResponse('{"orders":[]}'));
    await b.run(
      decide({ repair: { previous: '{"orders":1}', problems: ["#/orders: not an array"] } }),
    );
    const messages = b.calls[0]?.inputs.messages as Array<{ role: string; content: string }>;
    expect(messages.map((message) => message.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[1]?.content).toBe('{"orders":1}');
    expect(messages[2]?.content).toContain("#/orders: not an array");
  });

  it("does not send an empty assistant turn when there was no reply to repair", async () => {
    const b = backend(async () => anthropicResponse('{"orders":[]}'));
    await b.run(decide({ repair: { previous: "", problems: ["stopped with max_tokens"] } }));
    const messages = b.calls[0]?.inputs.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.content).toContain("stopped with max_tokens");
  });

  it("counts cache tokens as input", async () => {
    const b = backend(async () =>
      anthropicResponse("{}", {
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 3,
          cache_read_input_tokens: 2,
        },
      }),
    );
    expect((await b.run(decide())).usage).toEqual({ input_tokens: 15, output_tokens: 5 });
  });

  it.each(["max_tokens", "refusal"])("reports stop_reason %s as invalid", async (stop_reason) => {
    const b = backend(async () => anthropicResponse('{"orders":[', { stop_reason }));
    expect(await b.run(Effect.flip(decide()))).toMatchObject({
      _tag: "BackendInvalid",
      usage: { input_tokens: 120, output_tokens: 30 },
    });
  });

  it("refuses a model that is not an Anthropic id without calling the binding", async () => {
    const b = backend(async () => anthropicResponse("{}"));
    expect((await b.run(Effect.flip(decide({ model: "openai/gpt-5.6" }))))._tag).toBe(
      "BackendFailed",
    );
    expect(b.calls).toHaveLength(0);
  });

  it("aborts the binding call when the calling fiber is interrupted", async () => {
    let signal: AbortSignal | undefined;
    const b = backend((call) => {
      signal = call.options.signal;
      return new Promise(() => {});
    });
    const result = await b.run(decide().pipe(Effect.timeoutOption("20 millis")));
    expect(result._tag).toBe("None");
    expect(signal?.aborted).toBe(true);
  });
});

// The gateway's log of the Models page probe of typesafe/jev-1.13.0 on the
// deployment, 2026-12-11, verbatim: what was sent and what came back.
const LOGGED_REQUEST =
  '{"state":{"purpose":"connectivity probe","facts":["the sky is clear"]},"questions":{"clear":{"type":"noul","instructions":"Is the sky clear?"}}}';
const LOGGED_RESPONSE =
  '{"state":"Completed","result":{"model":"jev-1.13.0","answers":{"clear":{"type":"noul","noul":0.97}},"usage":{"input_tokens":294,"output_tokens":20}}}';

describe("Jev's response as the gateway returns it", () => {
  const probe = () =>
    ModelBackend.use((service) =>
      service.classify({
        model: JEV,
        request: {
          request_id: "probe",
          tier: "stavka/sergeant",
          state: { purpose: "connectivity probe", facts: ["the sky is clear"] },
          questions: { clear: { type: "noul", text: "Is the sky clear?" } },
          deadline_ms: 10_000,
        },
      }),
    );
  const logged = (): { state: string; result: Record<string, unknown> } =>
    JSON.parse(LOGGED_RESPONSE);

  it("decodes the logged run, {state, result}, sent for the logged request", async () => {
    const b = backend(async () => logged());
    const output = await b.run(probe());
    expect(JSON.stringify(b.calls[0]?.inputs)).toBe(LOGGED_REQUEST);
    expect(output).toEqual({
      answers: { clear: { type: "noul", probability: 0.97 } },
      usage: { input_tokens: 294, output_tokens: 20 },
    });
  });

  it("decodes the same response when the binding hands back only the result", async () => {
    const b = backend(async () => logged().result);
    expect(await b.run(probe())).toEqual({
      answers: { clear: { type: "noul", probability: 0.97 } },
      usage: { input_tokens: 294, output_tokens: 20 },
    });
  });

  it("maps every question type the same way from both forms", async () => {
    const bare = await backend(async () => jevResponse()).run(classify());
    const wrapped = await backend(async () => ({
      id: "run-1",
      state: "Completed",
      result: jevResponse(),
      error: null,
      provider: "typesafe",
      model: "typesafe/jev",
      usage: {},
    })).run(classify());
    expect(wrapped).toEqual(bare);
    expect(Object.values(wrapped.answers).map((answer) => answer.type)).toEqual([
      "noul",
      "choice",
      "score",
    ]);
  });

  it("keeps the version pin on a wrapped response", async () => {
    const b = backend(async () => ({ state: "Completed", result: jevResponse("jev-1.15.0") }));
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendFailed",
      message: "typesafe/jev-1.13.0 is pinned but typesafe/jev answered as jev-1.15.0",
    });
  });

  it.each([
    [{ state: "Failed", error: "upstream model crashed" }, "state Failed): upstream model crashed"],
    [
      { state: "Failed", result: null, error: { code: 500, message: "upstream model crashed" } },
      "state Failed): upstream model crashed",
    ],
    [{ state: "Failed", error: { code: 500 } }, 'state Failed): {"code":500}'],
    [{ state: "Running", result: {} }, "state Running): no error text"],
    [{ state: "Canceled", error: null }, "state Canceled): no error text"],
  ])("fails a run that did not complete, with the provider's text: %j", async (run, text) => {
    const b = backend(async () => run);
    const error = await b.run(Effect.flip(classify()));
    expect(error._tag).toBe("BackendFailed");
    expect(error).not.toHaveProperty("failure");
    expect(error).not.toHaveProperty("sent");
    expect((error as { message: string }).message).toBe(`typesafe/jev did not complete (${text}`);
  });

  it("reads a region refusal in a failed run as one, and keeps the message short", async () => {
    const refused = backend(async () => ({
      state: "Failed",
      error: "Typesafe is not available in your region",
    }));
    expect(await refused.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendFailed",
      failure: "region_refused",
    });
    const long = backend(async () => ({ state: "Failed", error: "x".repeat(2000) }));
    const error = await long.run(Effect.flip(classify()));
    expect((error as { message: string }).message.length).toBeLessThanOrEqual(300);
  });

  it("takes credentials out of a failed run's text", async () => {
    const b = backend(async () => ({
      state: "Failed",
      error: 'request failed: {"authorization":"Bearer sk-secret-value-1234567890"}',
    }));
    const error = await b.run(Effect.flip(classify()));
    expect((error as { message: string }).message).not.toContain("sk-secret-value-1234567890");
  });

  it.each([
    ["a completed run without a result", { state: "Completed" }],
    ["a completed run whose result is not a response", { state: "Completed", result: "ok" }],
    ["a run whose state is not text", { state: 1, result: jevResponse() }],
    ["text", "ok"],
    ["nothing", null],
  ])("reports %s as invalid", async (_name, raw) => {
    const b = backend(async () => raw);
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendInvalid",
      message: "typesafe/jev answered in an unexpected shape",
      usage: { input_tokens: 0, output_tokens: 0 },
    });
  });

  const withAnswer = (name: string, answer: Record<string, unknown>) => ({
    state: "Completed",
    result: { ...jevResponse(), answers: { ...jevResponse().answers, [name]: answer } },
  });

  it.each([
    [
      "a label that was not asked",
      withAnswer("reaction", {
        type: "choice",
        choice: "retreat",
        confidence: 0.9,
        probabilities: { retreat: 1 },
      }),
      "question reaction: a label that was not asked",
    ],
    [
      "an answer of another type",
      withAnswer("threat", { type: "score", score: 1, confidence: 1, probabilities: { "1": 1 } }),
      "question threat: a score answer to a noul",
    ],
    [
      "a noul answer to a choice",
      withAnswer("reaction", { type: "noul", noul: 0.5 }),
      "question reaction: a noul answer to a choice",
    ],
  ])("reports %s as invalid and keeps the usage", async (_name, raw, problem) => {
    const b = backend(async () => raw);
    const error = await b.run(Effect.flip(classify()));
    expect(error).toMatchObject({
      _tag: "BackendInvalid",
      usage: { input_tokens: 426, output_tokens: 73 },
    });
    expect((error as { message: string }).message).toBe(
      `typesafe/jev gave no usable answer for ${problem}`,
    );
  });

  it("gives a choice one probability per label asked, whatever Jev keyed", async () => {
    const b = backend(async () =>
      withAnswer("reaction", {
        type: "choice",
        choice: "hold",
        confidence: 1.4,
        probabilities: { hold: 1.2, other: 0.3 },
      }),
    );
    expect((await b.run(classify())).answers.reaction).toEqual({
      type: "choice",
      label: "hold",
      confidence: 1,
      probabilities: { press: 0, hold: 1, fall_back: 0 },
    });
  });

  it("rounds a fractional score to a level and clamps it to the criteria", async () => {
    const b = backend(async () =>
      withAnswer("urgency", {
        type: "score",
        score: 2.6,
        confidence: 0.79,
        legend: { "0": "low", "1": "medium", "2": "high" },
        probabilities: { "0": 0, "1": 0.14, "2": 0.86 },
      }),
    );
    expect((await b.run(classify())).answers.urgency).toEqual({
      type: "score",
      score: 2,
      confidence: 0.79,
      probabilities: [0, 0.14, 0.86],
    });
  });
});

describe("errors thrown by the binding", () => {
  it.each([
    ["AiGatewayError: 2018: Rate limited", "BackendLimited", "rate_limit"],
    ["AiGatewayError: 3040: Capacity temporarily exceeded", "BackendLimited", "rate_limit"],
    ["AiGatewayError: 3036: Daily allocation used", "BackendLimited", "usage"],
    ["AiGatewayError: 2052: Insufficient balance", "BackendLimited", "usage"],
    ["AiGatewayError: 2021: Payment error: insufficient credits", "BackendLimited", "usage"],
    ["AiGatewayError: 2009: Unauthorized", "BackendUnauthenticated", undefined],
    ["AiGatewayError: 2044: Provider credentials required", "BackendUnauthenticated", undefined],
    ["AiGatewayError: 2049: Unified Billing not available", "BackendUnauthenticated", undefined],
    ["AiGatewayError: 2002: Model execution failed", "BackendFailed", undefined],
    ["AiGatewayError: 7003: User Input Error", "BackendFailed", undefined],
    ["Model not found: anthropic/claude-nope", "BackendFailed", undefined],
    ["429 Too Many Requests", "BackendLimited", "rate_limit"],
    ["authentication_error: invalid x-api-key", "BackendUnauthenticated", undefined],
    ["The operation timed out", "BackendTimeout", undefined],
  ])("%s becomes %s", (message, tag, reason) => {
    const error = backendErrorFromThrown(new Error(message));
    expect(error._tag).toBe(tag);
    if (reason !== undefined) expect(error).toMatchObject({ reason });
  });

  it.each([
    ["a missing key", "AiGatewayError: 2044: Provider credentials required"],
    ["a rejected key", "AiGatewayError: 2009: Unauthorized"],
    ["insufficient credits", "AiGatewayError: 2021: Payment error: insufficient credits"],
    ["a timeout", "The operation timed out"],
    ["another 7003", "AiGatewayError: 7003: User Input Error"],
  ])("does not read %s as a refusal by region", (_name, message) => {
    expect(backendErrorFromThrown(new Error(message))).not.toHaveProperty("failure");
  });

  it.each([
    "AiGatewayError: 7003: Typesafe is not available in your region",
    "AiGatewayError: 7003: User Input Error: provider answered HTTP 451",
  ])("reads %s as a refusal by region", (message) => {
    const error = backendErrorFromThrown(new Error(message));
    expect(error).toMatchObject({ _tag: "BackendFailed", failure: "region_refused" });
  });

  it("maps a thrown call to a backend outcome and keeps the message short", async () => {
    const b = backend(async () => {
      throw new Error(`AiGatewayError: 2018: ${"x".repeat(1000)}`);
    });
    const error = await b.run(Effect.flip(classify()));
    expect(error._tag).toBe("BackendLimited");
    expect((error as { message: string }).message.length).toBeLessThanOrEqual(300);
  });
});
