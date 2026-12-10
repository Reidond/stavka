import type { Answer, ClassifyRequest, DecideRequest, Question } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer } from "effect";

import { type InferenceService, inferenceLayer, memorySqlLayer } from "../src/service";
import type { ClassifyCall, ClassifyOutput, DecideOutput } from "../src/model-backend";
import { type Script, scriptedBackend } from "../src/scripted-backend";

export const JEV = "typesafe/jev-1.13.0";
export const HAIKU = "anthropic/claude-haiku-5.5";
export const SONNET = "anthropic/claude-sonnet-5.5";
export const OPUS = "anthropic/claude-opus-5.5";

export const ENV: Record<string, string> = {
  AI_GATEWAY_ID: "test-gateway",
  PROPOSED_TIERS: JSON.stringify({
    "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 1 },
    "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5 },
    "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5 },
  }),
  MODEL_PRICES: JSON.stringify({
    [JEV]: { input: 0.042, output: 0 },
    [HAIKU]: { input: 0.1, output: 0.5 },
    [SONNET]: { input: 2, output: 10 },
    [OPUS]: { input: 4, output: 20 },
  }),
};

export const SETTINGS = {
  "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 1 },
  "stavka/commander": { model: SONNET, daily_spend_cap_usd: 5 },
  "stavka/heavy": { model: OPUS, daily_spend_cap_usd: 5 },
} as const;

/** A well-formed answer of the asked type for every question. */
export const answerAll = (questions: ClassifyRequest["questions"]): Record<string, Answer> =>
  Object.fromEntries(
    Object.entries(questions).map(([name, question]: [string, Question]): [string, Answer] => {
      if (question.type === "noul") return [name, { type: "noul", probability: 0.9 }];
      if (question.type === "choice") {
        const labels = Object.keys(question.criteria);
        return [
          name,
          {
            type: "choice",
            label: labels[0] ?? "",
            confidence: 0.8,
            probabilities: Object.fromEntries(
              labels.map((label, index) => [label, index === 0 ? 0.8 : 0.1]),
            ),
          },
        ];
      }
      return [
        name,
        {
          type: "score",
          score: 1,
          confidence: 0.7,
          probabilities: question.criteria.map((_, level) => (level === 1 ? 0.7 : 0.1)),
        },
      ];
    }),
  );

export const classifyOk = (call: ClassifyCall, inputTokens = 1000): ClassifyOutput => ({
  answers: answerAll(call.request.questions),
  usage: { input_tokens: inputTokens, output_tokens: 0 },
});

export const decideText = (text: string, input = 100, output = 50): DecideOutput => ({
  text,
  usage: { input_tokens: input, output_tokens: output },
});

export const isProbe = (call: { readonly request: { readonly request_id: string } }): boolean =>
  call.request.request_id === "probe";

/** Probes always succeed; live calls go to the given script. */
export const withProbes = (script: Script): Script => ({
  classify: (call, attempt) =>
    isProbe(call)
      ? Effect.succeed(classifyOk(call, 10))
      : (script.classify?.(call, attempt) ?? Effect.succeed(classifyOk(call))),
  decide: (call, attempt) =>
    isProbe(call)
      ? Effect.succeed(decideText('{"ok":true}', 10, 5))
      : (script.decide?.(call, attempt) ?? Effect.succeed(decideText('{"orders":[]}'))),
});

export const harness = (script: Script = {}, env: Record<string, string> = {}) => {
  const backend = scriptedBackend(script);
  const layer = inferenceLayer(backend.layer, memorySqlLayer()).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { ...ENV, ...env } }))),
    Layer.orDie,
  );
  return {
    backend,
    layer,
    /** Calls that were not probes, which is what most tests count. */
    live: () => ({
      classify: backend.classifyCalls.filter((call) => !isProbe(call)),
      decide: backend.decideCalls.filter((call) => !isProbe(call)),
    }),
    run: <A, E>(effect: Effect.Effect<A, E, InferenceService>): Promise<A> =>
      Effect.runPromise(effect.pipe(Effect.provide(layer))),
  };
};

export const classifyRequest = (overrides: Partial<ClassifyRequest> = {}): ClassifyRequest => ({
  request_id: "c-1",
  tier: "stavka/sergeant",
  state: { facts: ["contact 120 m north", "strength ratio 0.6"] },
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
  ...overrides,
});

export const decideRequest = (overrides: Partial<DecideRequest> = {}): DecideRequest => ({
  request_id: "d-1",
  tier: "stavka/commander",
  instructions: "Decide the next orders.",
  input: { objectives: ["alpha"], groups: 3 },
  output_schema: {
    type: "object",
    properties: { orders: { type: "array", items: { type: "string" } } },
    required: ["orders"],
    additionalProperties: false,
  },
  deadline_ms: 60_000,
  ...overrides,
});
