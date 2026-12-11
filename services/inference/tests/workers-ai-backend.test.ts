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
    expect(b.calls[0]?.options.startWithinMs).toBe(
      startWithinMs(classifyRequest().deadline_ms),
    );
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
