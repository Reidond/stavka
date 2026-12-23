import { ModelId, TierSettings } from "@stavka/inference-api";
import { Config, ConfigProvider, Context, Effect, Layer, Schema } from "effect";

const Rate = Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0));
const Price = Schema.Struct({
  /** USD per million input tokens. */
  input: Rate,
  /** USD per million output tokens. */
  output: Rate,
  /**
   * USD per million input tokens read from the provider's prompt cache. A
   * model without it is sent no cache marker, and cache tokens a reply reports
   * anyway are counted at the input price.
   */
  cache_read: Schema.optionalKey(Rate),
  /** USD per million input tokens written to the prompt cache, kept 5 minutes. */
  cache_write_5m: Schema.optionalKey(Rate),
  /** The same, kept one hour. */
  cache_write_1h: Schema.optionalKey(Rate),
});
export type Price = typeof Price.Type;

const Prices = Schema.Record(ModelId, Price);

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** `off`, or how long the provider keeps a cached prompt after its last use. */
export const PROMPT_CACHES = ["off", "5m", "1h"] as const;
export type PromptCache = (typeof PROMPT_CACHES)[number];

export interface InferenceConfigShape {
  /** The AI Gateway every model call is routed through. */
  readonly gatewayId: string;
  /** The operator's statement that the Anthropic key is in the gateway's store. */
  readonly anthropicKeyInGateway: boolean;
  readonly structuredOutput: "prompt" | "output_config";
  /** The model's thinking counts toward it. */
  readonly decideMaxOutputTokens: number;
  /** Anthropic's `output_config.effort` of a decision: how much the model thinks. */
  readonly decideEffort: Effort;
  /**
   * Whether the general's instructions are marked for Anthropic's prompt
   * cache, and for how long a cached copy is kept (README, "Prompt cache").
   */
  readonly promptCache: PromptCache;
  /**
   * Classify on an Anthropic model: `disabled` sends `thinking: disabled` to a
   * model that accepts it, so the reply is the answer alone; `model`, and any
   * model that always thinks, gets effort `low` and room in `max_tokens` for
   * its thinking.
   */
  readonly classifyThinking: "disabled" | "model";
  readonly idempotencyRetentionMs: number;
  /** Shown as unprobed proposals until the owner saves a mapping. */
  readonly proposedTiers: TierSettings;
  readonly prices: Readonly<Record<string, Price>>;
}

export class InferenceConfig extends Context.Service<InferenceConfig, InferenceConfigShape>()(
  "stavka/inference/InferenceConfig",
) {}

/**
 * The shipped proposals. They are shown by `GET /v1/tiers` with
 * `last_probe: null` and resolve nothing until the owner saves them, which
 * probes each exact model. Override with the `PROPOSED_TIERS` variable.
 *
 * Ids are Cloudflare's catalog ids on 2026-12-22. `typesafe/jev-1.13.0` is
 * this service's name for the catalog's `typesafe/jev`, checked against the
 * version each response reports. Cloudflare's Anthropic ids carry no snapshot
 * date; the id is as exact as that catalog allows.
 *
 * The sergeant tier has two supported models: `typesafe/jev-1.13.0` and
 * `anthropic/claude-haiku-5.5`. Haiku became the proposal because TypeSafe
 * refuses Jev for a call started from the operator's request (HTTP 451 in
 * Ukraine, measured 2026-12-10). Started detached it is served (2026-12-11),
 * its probe reads `ok` (2026-12-22), and the deployment's saved mapping names
 * Jev; this proposal only shows until a mapping is saved. Opus 5.6
 * can be saved there too and is not proposed: on two recorded situations it
 * took about 5 s against the sergeants' 2 s deadline, at 40 times the price
 * (README, "Models").
 */
export const PROPOSED_TIERS: TierSettings = {
  "stavka/sergeant": { model: "anthropic/claude-haiku-5.5", daily_spend_cap_usd: 1 },
  "stavka/commander": { model: "anthropic/claude-opus-5.6", daily_spend_cap_usd: 5 },
  "stavka/heavy": { model: "anthropic/claude-opus-5.6", daily_spend_cap_usd: 5 },
};

/**
 * USD per million tokens from Cloudflare's catalog pages on 2026-12-10
 * (`anthropic/claude-opus-5.6`: 2026-12-22). A model without a price cannot be
 * saved to a tier, because its spend cap could not be enforced. Override with
 * the `MODEL_PRICES` variable.
 *
 * `anthropic/claude-haiku-5.5` is Anthropic's list price for prompts up to
 * 100K tokens; a classify prompt is far below that.
 *
 * The cache prices of `anthropic/claude-opus-5.6` are the catalog page's
 * "Cached input" and "Cache write" (2026-12-23); the one-hour write is twice
 * the input price, as Anthropic's prompt caching page gives it.
 */
export const MODEL_PRICES: Readonly<Record<string, Price>> = {
  "typesafe/jev-1.13.0": { input: 0.042, output: 0 },
  "typesafe/jev-1.14.0": { input: 0.042, output: 0 },
  "anthropic/claude-haiku-5.5": { input: 0.1, output: 0.5 },
  "anthropic/claude-sonnet-5": { input: 2, output: 10 },
  "anthropic/claude-sonnet-5.5": { input: 2, output: 10 },
  "anthropic/claude-opus-5": { input: 5, output: 25 },
  "anthropic/claude-opus-5.5": { input: 4, output: 20 },
  "anthropic/claude-opus-5.6": {
    input: 4,
    output: 20,
    cache_read: 0.2,
    cache_write_5m: 5,
    cache_write_1h: 8,
  },
  "anthropic/claude-fable-5.2": { input: 8, output: 40 },
};

const config = Config.all({
  gatewayId: Config.NonEmptyString("AI_GATEWAY_ID").pipe(Config.withDefault("default")),
  anthropicKeyInGateway: Config.Boolean("ANTHROPIC_KEY_IN_GATEWAY").pipe(Config.withDefault(false)),
  structuredOutput: Config.Literals(
    ["prompt", "output_config"],
    "ANTHROPIC_STRUCTURED_OUTPUT",
  ).pipe(Config.withDefault("prompt")),
  decideMaxOutputTokens: Config.Int("DECIDE_MAX_OUTPUT_TOKENS").pipe(Config.withDefault(8192)),
  decideEffort: Config.Literals(EFFORTS, "DECIDE_EFFORT").pipe(Config.withDefault("medium")),
  promptCache: Config.Literals(PROMPT_CACHES, "PROMPT_CACHE").pipe(Config.withDefault("off")),
  classifyThinking: Config.Literals(["disabled", "model"], "CLASSIFY_THINKING").pipe(
    Config.withDefault("disabled"),
  ),
  idempotencyRetentionHours: Config.Int("IDEMPOTENCY_RETENTION_HOURS").pipe(Config.withDefault(24)),
  proposedTiers: Config.schema(Schema.fromJsonString(TierSettings), "PROPOSED_TIERS").pipe(
    Config.withDefault(PROPOSED_TIERS),
  ),
  prices: Config.schema(Schema.fromJsonString(Prices), "MODEL_PRICES").pipe(
    Config.withDefault(MODEL_PRICES),
  ),
});

export const InferenceConfigLive = Layer.effect(
  InferenceConfig,
  Effect.gen(function* () {
    const { idempotencyRetentionHours, ...loaded } = yield* config;
    return { ...loaded, idempotencyRetentionMs: idempotencyRetentionHours * 3_600_000 };
  }),
);

/**
 * A Worker `env` holds bindings next to its string variables. Only the strings
 * are configuration; bindings are passed to the layers that need them.
 */
export const configProviderFromEnv = (env: object): ConfigProvider.ConfigProvider =>
  ConfigProvider.fromEnv({
    env: Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    ),
  });
