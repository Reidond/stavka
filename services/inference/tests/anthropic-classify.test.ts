import type { ClassifyRequest } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import {
  CLASSIFY_SYSTEM,
  CLASSIFY_THINKING_ALLOWANCE_TOKENS,
  classifyMaxTokens,
  classifyOutputSchema,
} from "../src/anthropic-classify";
import { InferenceConfigLive } from "../src/config";
import { InferenceService } from "../src/inference-service";
import { ModelBackend } from "../src/model-backend";
import { inferenceLayer, memorySqlLayer } from "../src/service";
import { AiBinding, type AiBindingShape, WorkersAiBackendLive } from "../src/workers-ai-backend";
import { classifyRequest, ENV, HAIKU, JEV } from "./harness";

interface Recorded {
  readonly model: string;
  readonly inputs: Record<string, unknown>;
  readonly options: Parameters<AiBindingShape["runDetached"]>[2];
  readonly detached: boolean;
}

const binding = (respond: (call: Recorded) => Promise<unknown>) => {
  const calls: Array<Recorded> = [];
  // The binding has no other way to call: every call is a detached one.
  const runDetached: AiBindingShape["runDetached"] = (model, inputs, options) => {
    const call = { model, inputs, options, detached: true };
    calls.push(call);
    return respond(call);
  };
  const layer = WorkersAiBackendLive.pipe(
    Layer.provide(Layer.succeed(AiBinding, { runDetached })),
    Layer.provide(InferenceConfigLive),
  );
  return { calls, layer };
};

const configured = (env: Record<string, string>) =>
  ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...ENV, ...env } }));

const backend = (
  respond: (call: Recorded) => Promise<unknown>,
  env: Record<string, string> = {},
) => {
  const b = binding(respond);
  const layer = b.layer.pipe(Layer.provide(configured(env)), Layer.orDie);
  return {
    calls: b.calls,
    run: <A, E>(effect: Effect.Effect<A, E, ModelBackend>) =>
      Effect.runPromise(effect.pipe(Effect.provide(layer))),
  };
};

/** The whole service over the Workers AI backend and the fake binding. */
const service = (respond: (call: Recorded) => Promise<unknown>) => {
  const b = binding(respond);
  const layer = inferenceLayer(b.layer, memorySqlLayer()).pipe(
    Layer.provide(configured({})),
    Layer.orDie,
  );
  return {
    calls: b.calls,
    run: <A, E>(effect: Effect.Effect<A, E, InferenceService>) =>
      Effect.runPromise(effect.pipe(Effect.provide(layer))),
  };
};

const USAGE = { input_tokens: 120, output_tokens: 30 };

const message = (text: string, extra: Record<string, unknown> = {}) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text }],
  stop_reason: "end_turn",
  usage: USAGE,
  ...extra,
});

const GOOD = {
  threat: { probability: 0.95 },
  reaction: {
    label: "hold",
    confidence: 0.8,
    probabilities: { press: 0.13, hold: 0.87, fall_back: 0 },
  },
  urgency: { level: 1, confidence: 0.93, probabilities: [0, 0.95, 0.05] },
};

const reply = (answers: unknown = GOOD) => message(JSON.stringify(answers));

/** Answers the probe's one question, and anything else with `live`. */
const answering = (live: (call: Recorded) => Promise<unknown>) => (call: Recorded) => {
  const content = (call.inputs.messages as Array<{ content: string }>)[0]?.content ?? "";
  return content.includes("connectivity probe")
    ? Promise.resolve(reply({ clear: { probability: 0.99 } }))
    : live(call);
};

const classify = (model = HAIKU, request: ClassifyRequest = classifyRequest()) =>
  ModelBackend.use((backendService) => backendService.classify({ model, request }));

describe("Workers AI classify (Anthropic)", () => {
  it("sends one detached Messages turn with the fixed instructions first and no tools", async () => {
    const b = backend(async () => reply());
    await b.run(classify());
    expect(b.calls).toHaveLength(1);
    const call = b.calls[0];
    expect(call?.model).toBe(HAIKU);
    expect(call?.detached).toBe(true);
    expect(call?.options.gateway).toEqual({ id: "test-gateway" });
    expect(call?.options.signal).toBeInstanceOf(AbortSignal);
    expect(Object.keys(call?.inputs ?? {}).sort()).toEqual([
      "max_tokens",
      "messages",
      "system",
      "thinking",
    ]);
    expect(call?.inputs.system).toBe(CLASSIFY_SYSTEM);
    expect(call?.inputs.thinking).toEqual({ type: "disabled" });
    expect(call?.inputs.max_tokens).toBe(classifyMaxTokens(classifyRequest().questions));
    const messages = call?.inputs.messages as Array<{ role: string; content: string }>;
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe("user");
    expect(JSON.parse(messages[0]?.content ?? "")).toEqual({
      state: classifyRequest().state,
      questions: classifyRequest().questions,
    });
  });

  it("keeps the system prompt free of anything from the request", async () => {
    const b = backend(async () => reply({ ...GOOD, clear: { probability: 1 } }));
    await b.run(classify());
    await b.run(
      classify(
        HAIKU,
        classifyRequest({
          state: { facts: ["different"] },
          questions: { clear: { type: "noul", text: "Is it clear?" } },
        }),
      ),
    );
    expect(b.calls[1]?.inputs.system).toBe(b.calls[0]?.inputs.system);
  });

  it("maps each question type to the contract's answer", async () => {
    const b = backend(async () => reply());
    expect(await b.run(classify())).toEqual({
      answers: {
        threat: { type: "noul", probability: 0.95 },
        reaction: {
          type: "choice",
          label: "hold",
          confidence: 0.8,
          probabilities: { press: 0.13, hold: 0.87, fall_back: 0 },
        },
        urgency: { type: "score", score: 1, confidence: 0.93, probabilities: [0, 0.95, 0.05] },
      },
      usage: USAGE,
    });
  });

  it("clamps probabilities to 0..1, ignores keys that name no question, and accepts one code fence", async () => {
    const b = backend(async () =>
      message(
        "```json\n" +
          JSON.stringify({
            threat: { probability: 1.2, note: "certain" },
            reaction: {
              label: "press",
              confidence: -0.1,
              probabilities: { press: 1.5, hold: -1, fall_back: 0.2 },
            },
            urgency: { level: 2, confidence: 7, probabilities: [-0.5, 0.25, 3] },
            extra: { probability: 0.5 },
          }) +
          "\n```",
      ),
    );
    expect((await b.run(classify())).answers).toEqual({
      threat: { type: "noul", probability: 1 },
      reaction: {
        type: "choice",
        label: "press",
        confidence: 0,
        probabilities: { press: 1, hold: 0, fall_back: 0.2 },
      },
      urgency: { type: "score", score: 2, confidence: 1, probabilities: [0, 0.25, 1] },
    });
  });

  it.each<[string, unknown]>([
    ["text that is not JSON", "The squad should hold."],
    ["an array", [GOOD]],
    ["a bare value", 0.9],
    ["a missing answer", { threat: GOOD.threat, reaction: GOOD.reaction }],
    ["a noul answer without a number", { ...GOOD, threat: { probability: "high" } }],
    ["a noul answer that is not finite", { ...GOOD, threat: { probability: null } }],
    ["an answer of another type", { ...GOOD, threat: GOOD.urgency }],
    ["a label that was not offered", { ...GOOD, reaction: { ...GOOD.reaction, label: "flank" } }],
    [
      "a missing label probability",
      { ...GOOD, reaction: { ...GOOD.reaction, probabilities: { press: 0.2, hold: 0.8 } } },
    ],
    [
      "a probability for a label that was not offered",
      {
        ...GOOD,
        reaction: {
          ...GOOD.reaction,
          probabilities: { press: 0.1, hold: 0.8, fall_back: 0, flank: 0.1 },
        },
      },
    ],
    ["a level above the criteria", { ...GOOD, urgency: { ...GOOD.urgency, level: 3 } }],
    ["a negative level", { ...GOOD, urgency: { ...GOOD.urgency, level: -1 } }],
    ["a fractional level", { ...GOOD, urgency: { ...GOOD.urgency, level: 1.05 } }],
    [
      "too few level probabilities",
      { ...GOOD, urgency: { ...GOOD.urgency, probabilities: [0.5, 0.5] } },
    ],
    [
      "level probabilities keyed like Jev's",
      { ...GOOD, urgency: { ...GOOD.urgency, probabilities: { "0": 0, "1": 1, "2": 0 } } },
    ],
  ])("reports %s as invalid and keeps the usage", async (_name, answers) => {
    const b = backend(async () =>
      message(typeof answers === "string" ? answers : JSON.stringify(answers)),
    );
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendInvalid",
      usage: USAGE,
    });
    // One call: nothing retries or repairs a classification.
    expect(b.calls).toHaveLength(1);
  });

  it("does not put the model's reply into the message", async () => {
    const b = backend(async () => message("The squad should hold at grid 0412."));
    const error = await b.run(Effect.flip(classify()));
    expect((error as { message: string }).message).toBe(
      `${HAIKU}: the reply is not one JSON value`,
    );
  });

  it.each(["max_tokens", "refusal"])("reports stop_reason %s as invalid", async (stop_reason) => {
    const b = backend(async () => message('{"threat":', { stop_reason }));
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendInvalid",
      message: `${HAIKU} stopped with ${stop_reason}`,
      usage: USAGE,
    });
  });

  it("reports a response that is not a Messages reply as invalid with no usage", async () => {
    const b = backend(async () => ({ response: "hello" }));
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendInvalid",
      usage: { input_tokens: 0, output_tokens: 0 },
    });
  });

  it("counts cache tokens as input and reads only text blocks", async () => {
    const b = backend(async () =>
      message("", {
        content: [
          { type: "thinking", thinking: "" },
          { type: "text", text: JSON.stringify(GOOD) },
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_creation_input_tokens: 3,
          cache_read_input_tokens: 2,
        },
      }),
    );
    expect((await b.run(classify())).usage).toEqual({ input_tokens: 15, output_tokens: 5 });
  });

  it("sends output_config.format only when configured to", async () => {
    const b = backend(async () => reply(), { ANTHROPIC_STRUCTURED_OUTPUT: "output_config" });
    await b.run(classify());
    const schema = classifyOutputSchema(classifyRequest().questions);
    expect(b.calls[0]?.inputs.output_config).toEqual({ format: { type: "json_schema", schema } });
    expect(b.calls[0]?.inputs).not.toHaveProperty("tools");
    expect(schema).toMatchObject({
      type: "object",
      required: ["threat", "reaction", "urgency"],
      additionalProperties: false,
      properties: {
        threat: { required: ["probability"], additionalProperties: false },
        reaction: {
          properties: {
            label: { type: "string", enum: ["press", "hold", "fall_back"] },
            probabilities: {
              required: ["press", "hold", "fall_back"],
              additionalProperties: false,
            },
          },
        },
        urgency: { properties: { level: { type: "integer", enum: [0, 1, 2] } } },
      },
    });
  });

  it("leaves thinking to the model and allows for it when configured to", async () => {
    const b = backend(async () => reply(), { CLASSIFY_THINKING: "model" });
    await b.run(classify());
    expect(b.calls[0]?.inputs).not.toHaveProperty("thinking");
    expect(b.calls[0]?.inputs.max_tokens).toBe(
      classifyMaxTokens(classifyRequest().questions) + CLASSIFY_THINKING_ALLOWANCE_TOKENS,
    );
  });

  it("bounds max_tokens by what the questions need", () => {
    const one = classifyMaxTokens({ clear: { type: "noul", text: "Is the sky clear?" } });
    const three = classifyMaxTokens(classifyRequest().questions);
    expect(one).toBeLessThan(120);
    expect(three).toBeGreaterThan(one);
    expect(three).toBeLessThan(300);
    // The widest well-formed reply fits at one token per two characters.
    expect(three).toBeGreaterThan(JSON.stringify(GOOD).length / 2);
  });

  it("maps a thrown call with the shared error mapping", async () => {
    const b = backend(async () => {
      throw new Error("AiGatewayError: 2018: Rate limited");
    });
    expect(await b.run(Effect.flip(classify()))).toMatchObject({
      _tag: "BackendLimited",
      reason: "rate_limit",
    });
  });

  it("aborts the binding call when the calling fiber is interrupted", async () => {
    let signal: AbortSignal | undefined;
    const b = backend((call) => {
      signal = call.options.signal;
      return new Promise(() => {});
    });
    const result = await b.run(classify().pipe(Effect.timeoutOption("20 millis")));
    expect(result._tag).toBe("None");
    expect(signal?.aborted).toBe(true);
  });

  it("still calls Jev in Jev's own shape, started detached like every call", async () => {
    const b = backend(async () => ({
      model: "jev-1.13.0",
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
          probabilities: { "0": 0, "1": 0.95, "2": 0.05 },
        },
      },
      usage: { input_tokens: 426, output_tokens: 73 },
    }));
    const output = await b.run(classify(JEV));
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0]?.model).toBe("typesafe/jev");
    expect(b.calls[0]?.detached).toBe(true);
    expect(Object.keys(b.calls[0]?.inputs ?? {}).sort()).toEqual(["questions", "state"]);
    expect(output.answers.urgency).toEqual({
      type: "score",
      score: 1,
      confidence: 0.93,
      probabilities: [0, 0.95, 0.05],
    });
  });
});

describe("a classify tier on an Anthropic model", () => {
  const sergeant = {
    "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 1 },
    "stavka/commander": null,
    "stavka/heavy": null,
  } as const;

  it("probes with one minimal detached call", async () => {
    const s = service(answering(async () => reply()));
    const probe = await s.run(
      InferenceService.use((inference) => inference.probe({ operation: "classify", model: HAIKU })),
    );
    expect(probe).toMatchObject({
      status: "ok",
      operation: "classify",
      model: HAIKU,
      message: "ok",
    });
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.detached).toBe(true);
    expect(s.calls[0]?.inputs.max_tokens).toBeLessThan(120);
  });

  it("reports a probe whose reply is unusable as invalid", async () => {
    const s = service(async () => message("ok"));
    const probe = await s.run(
      InferenceService.use((inference) => inference.probe({ operation: "classify", model: HAIKU })),
    );
    expect(probe).toMatchObject({ status: "invalid", operation: "classify", model: HAIKU });
    expect(s.calls).toHaveLength(1);
  });

  it("saves the mapping after the probe, then answers and accounts for a call", async () => {
    const s = service(answering(async () => reply()));
    const { mapping, result, usage } = await s.run(
      Effect.gen(function* () {
        const inference = yield* InferenceService;
        const mapping = yield* inference.putTiers(sergeant);
        const result = yield* inference.classify(classifyRequest());
        const usage = yield* inference.usage({ from: undefined, to: undefined });
        return { mapping, result, usage };
      }),
    );
    expect(mapping.tiers["stavka/sergeant"]).toMatchObject({
      model: HAIKU,
      daily_spend_cap_usd: 1,
      last_probe: { status: "ok", operation: "classify", model: HAIKU },
    });
    expect(result).toMatchObject({
      status: "ok",
      model: HAIKU,
      usage: USAGE,
      answers: { threat: { type: "noul", probability: 0.95 } },
    });
    // The probe and the call, both detached; the probe is not in usage.
    expect(s.calls.map((call) => call.detached)).toEqual([true, true]);
    expect(usage.rows).toHaveLength(1);
    expect(usage.rows[0]).toMatchObject({
      tier: "stavka/sergeant",
      model: HAIKU,
      calls: 1,
      input_tokens: 120,
      output_tokens: 30,
    });
    // 120 tokens at 0.10 and 30 at 0.50 USD per million.
    expect(usage.rows[0]?.spend_usd).toBeCloseTo(0.000027, 9);
  });

  it("refuses to save when the probe fails", async () => {
    const s = service(async () => {
      throw new Error("AiGatewayError: 2009: Unauthorized");
    });
    const error = await s.run(
      InferenceService.use((inference) => Effect.flip(inference.putTiers(sergeant))),
    );
    expect(error).toMatchObject({
      _tag: "ProbeRejectedError",
      probes: [{ status: "unauthenticated", operation: "classify", model: HAIKU }],
    });
  });

  it("answers invalid after one call, with its tokens charged", async () => {
    const s = service(answering(async () => reply({ threat: GOOD.threat })));
    const { result, usage } = await s.run(
      Effect.gen(function* () {
        const inference = yield* InferenceService;
        yield* inference.putTiers(sergeant);
        const result = yield* inference.classify(classifyRequest());
        return { result, usage: yield* inference.usage({ from: undefined, to: undefined }) };
      }),
    );
    expect(result).toMatchObject({ status: "invalid", request_id: "c-1" });
    expect(s.calls).toHaveLength(2);
    expect(usage.rows[0]).toMatchObject({ calls: 1, input_tokens: 120, output_tokens: 30 });
  });

  it("answers timeout at the deadline, aborts the call and does not retry", async () => {
    let signal: AbortSignal | undefined;
    const s = service(
      answering((call) => {
        signal = call.options.signal;
        return new Promise(() => {});
      }),
    );
    const { result, usage } = await s.run(
      Effect.gen(function* () {
        const inference = yield* InferenceService;
        yield* inference.putTiers(sergeant);
        const result = yield* inference.classify(classifyRequest({ deadline_ms: 20 }));
        return { result, usage: yield* inference.usage({ from: undefined, to: undefined }) };
      }),
    );
    expect(result).toEqual({
      status: "timeout",
      request_id: "c-1",
      message: "no answer within 20 ms; the call was cancelled",
    });
    expect(signal?.aborted).toBe(true);
    expect(s.calls).toHaveLength(2);
    // The call is counted; no tokens are known for a call that was cancelled.
    expect(usage.rows[0]).toMatchObject({ calls: 1, input_tokens: 0, output_tokens: 0 });
  });
});
