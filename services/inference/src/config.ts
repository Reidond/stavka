import { ModelId, TierSettings } from "@stavka/inference-api";
import { Config, ConfigProvider, Context, Effect, Layer, Schema } from "effect";

const Price = Schema.Struct({
  /** USD per million input tokens. */
  input: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  /** USD per million output tokens. */
  output: Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
});
export type Price = typeof Price.Type;

const Prices = Schema.Record(ModelId, Price);

export interface InferenceConfigShape {
  /** The AI Gateway every model call is routed through. */
  readonly gatewayId: string;
  /** The operator's statement that the Anthropic key is in the gateway's store. */
  readonly anthropicKeyInGateway: boolean;
  readonly structuredOutput: "prompt" | "output_config";
  readonly decideMaxOutputTokens: number;
  readonly idempotencyRetentionMs: number;
  /** Shown as unprobed proposals until the owner saves a mapping. */
  readonly proposedTiers: TierSettings;
  readonly prices: Readonly<Record<string, Price>>;
}

export class InferenceConfig extends Context.Service<InferenceConfig, InferenceConfigShape>()(
  "stavka/inference/InferenceConfig",
) {}

const NO_TIERS: TierSettings = {
  "stavka/sergeant": null,
  "stavka/commander": null,
  "stavka/heavy": null,
};

const config = Config.all({
  gatewayId: Config.nonEmptyString("AI_GATEWAY_ID").pipe(Config.withDefault("default")),
  anthropicKeyInGateway: Config.boolean("ANTHROPIC_KEY_IN_GATEWAY").pipe(
    Config.withDefault(false),
  ),
  structuredOutput: Config.literals(
    ["prompt", "output_config"],
    "ANTHROPIC_STRUCTURED_OUTPUT",
  ).pipe(Config.withDefault("prompt")),
  decideMaxOutputTokens: Config.int("DECIDE_MAX_OUTPUT_TOKENS").pipe(Config.withDefault(4096)),
  idempotencyRetentionHours: Config.int("IDEMPOTENCY_RETENTION_HOURS").pipe(
    Config.withDefault(24),
  ),
  proposedTiers: Config.schema(Schema.fromJsonString(TierSettings), "PROPOSED_TIERS").pipe(
    Config.withDefault(NO_TIERS),
  ),
  prices: Config.schema(Schema.fromJsonString(Prices), "MODEL_PRICES").pipe(
    Config.withDefault({}),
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
