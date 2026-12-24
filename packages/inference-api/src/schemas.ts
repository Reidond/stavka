import { Schema } from "effect";

const Text = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(256));
const Finite = Schema.Number.check(Schema.isFinite());
const Natural = Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const NonNegative = Finite.check(Schema.isGreaterThanOrEqualTo(0));
const Probability = Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));
const EpochMs = Natural;

/** Callers name a tier, never a model. */
export const ClassifyTier = Schema.Literal("stavka/sergeant");
export const DecideTier = Schema.Literals(["stavka/commander", "stavka/heavy"]);
export const Tier = Schema.Literals(["stavka/sergeant", "stavka/commander", "stavka/heavy"]);
export type Tier = typeof Tier.Type;

export const Operation = Schema.Literals(["classify", "decide"]);
export type Operation = typeof Operation.Type;

/** The operation each tier serves. */
export const TIER_OPERATION = {
  "stavka/sergeant": "classify",
  "stavka/commander": "decide",
  "stavka/heavy": "decide",
} as const satisfies Record<Tier, Operation>;

/** Target deadlines from PRODUCT.md section 4.5. */
export const CLASSIFY_DEADLINE_MS = 2_000;
export const DECIDE_DEADLINE_MS = 60_000;

/** Idempotency key: a repeat returns the stored result. */
export const RequestId = Text;
export const DeadlineMs = Finite.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 600_000 }),
);

/** An exact, pinned model id such as `typesafe/jev-1.13.0`. Never a moving alias. */
export const ModelId = Text;

export const Status = Schema.Literals([
  "ok",
  "invalid",
  "limited",
  "unauthenticated",
  "timeout",
  "failed",
]);
export type Status = typeof Status.Type;

export const Usage = Schema.Struct({ input_tokens: Natural, output_tokens: Natural });
export type Usage = typeof Usage.Type;

const JsonObject = Schema.Record(Schema.String, Schema.Json);

// --- classify -------------------------------------------------------------

/** Yes/no question; the answer is the probability of yes. */
export const NoulQuestion = Schema.Struct({ type: Schema.Literal("noul"), text: Text });

/** Pick one of the named criteria. Keys are the labels, values describe them. */
export const ChoiceQuestion = Schema.Struct({
  type: Schema.Literal("choice"),
  text: Text,
  criteria: Schema.Record(Text, Schema.String).check(Schema.isMinProperties(2)),
});

/** Rate on ordered criteria, lowest level first. The score is the level index. */
export const ScoreQuestion = Schema.Struct({
  type: Schema.Literal("score"),
  text: Text,
  criteria: Schema.Array(Schema.String).check(Schema.isMinLength(2)),
});

export const Question = Schema.Union([NoulQuestion, ChoiceQuestion, ScoreQuestion]);
export type Question = typeof Question.Type;

export const ClassifyRequest = Schema.Struct({
  request_id: RequestId,
  tier: ClassifyTier,
  /** A compact document of facts computed in code; never raw snapshots. */
  state: JsonObject,
  /** Named questions, evaluated in parallel. Answers come back under the same names. */
  questions: Schema.Record(Text, Question).check(Schema.isMinProperties(1)),
  deadline_ms: DeadlineMs,
});
export type ClassifyRequest = typeof ClassifyRequest.Type;

export const NoulAnswer = Schema.Struct({ type: Schema.Literal("noul"), probability: Probability });
export const ChoiceAnswer = Schema.Struct({
  type: Schema.Literal("choice"),
  label: Text,
  confidence: Probability,
  probabilities: Schema.Record(Text, Probability),
});
export const ScoreAnswer = Schema.Struct({
  type: Schema.Literal("score"),
  score: Natural,
  confidence: Probability,
  /** One probability per level, in criteria order. */
  probabilities: Schema.Array(Probability),
});
export const Answer = Schema.Union([NoulAnswer, ChoiceAnswer, ScoreAnswer]);
export type Answer = typeof Answer.Type;

const okFields = {
  status: Schema.Literal("ok"),
  request_id: RequestId,
  /** The exact model that answered. */
  model: ModelId,
  latency_ms: NonNegative,
  usage: Usage,
};

/** `limited`: rate limit, subscription usage or the tier's daily spend cap. */
export const LimitedResult = Schema.Struct({
  status: Schema.Literal("limited"),
  request_id: RequestId,
  reason: Schema.Literals(["rate_limit", "usage", "spend_cap"]),
  /**
   * When the limit resets, if that is known. A spend cap that is reached resets
   * at the next UTC midnight; one that only the calls being made now can reach
   * has no time.
   */
  reset_at_ms: Schema.NullOr(EpochMs),
  message: Schema.String,
});

/**
 * Why a `failed` result failed, when the service can tell. Absent for any
 * other failure; the status alone still says what the caller does.
 *
 * - `region_refused`: the provider does not serve the region (HTTP 451,
 *   gateway error 7003).
 * - `location_refused`: the provider answered 403 to a call made with the
 *   stored key (gateway error 2054), which Anthropic does by caller location.
 * - `not_started`: the service's timer did not start the call in time, so
 *   nothing was sent to the provider.
 */
export const FailureKind = Schema.Literals(["region_refused", "location_refused", "not_started"]);
export type FailureKind = typeof FailureKind.Type;

/** `invalid`, `unauthenticated`, `timeout` and `failed`. */
export const FailedResult = Schema.Struct({
  status: Schema.Literals(["invalid", "unauthenticated", "timeout", "failed"]),
  request_id: RequestId,
  /** For logs. Never contains credentials. */
  message: Schema.String,
  /** Set on some `failed` results only. */
  failure: Schema.optionalKey(FailureKind),
});

/** The caller, not the service, decides what confidence is enough to act on. */
export const ClassifyOk = Schema.Struct({ ...okFields, answers: Schema.Record(Text, Answer) });
export const ClassifyResult = Schema.Union([ClassifyOk, LimitedResult, FailedResult]);
export type ClassifyResult = typeof ClassifyResult.Type;

// --- decide ---------------------------------------------------------------

export const DecideRequest = Schema.Struct({
  request_id: RequestId,
  tier: DecideTier,
  instructions: Schema.String.check(Schema.isNonEmpty()),
  input: Schema.Json,
  /** JSON Schema the output must satisfy; the service validates every result. */
  output_schema: JsonObject,
  deadline_ms: DeadlineMs,
});
export type DecideRequest = typeof DecideRequest.Type;

export const DecideOk = Schema.Struct({ ...okFields, output: Schema.Json });
export const DecideResult = Schema.Union([DecideOk, LimitedResult, FailedResult]);
export type DecideResult = typeof DecideResult.Type;

// --- probe, tiers, usage ----------------------------------------------------

/** One minimal call to an exact model. */
export const ProbeRequest = Schema.Struct({ operation: Operation, model: ModelId });
export type ProbeRequest = typeof ProbeRequest.Type;

export const ProbeResult = Schema.Struct({
  status: Status,
  operation: Operation,
  model: ModelId,
  latency_ms: NonNegative,
  probed_at_ms: EpochMs,
  message: Schema.String,
  /** Set on some `failed` probes only. */
  failure: Schema.optionalKey(FailureKind),
});
export type ProbeResult = typeof ProbeResult.Type;

export const TierSetting = Schema.Struct({
  model: ModelId,
  /** Owner-set daily cap; reaching it returns `limited`. */
  daily_spend_cap_usd: NonNegative,
});
export type TierSetting = typeof TierSetting.Type;

/**
 * What `PUT /v1/tiers` replaces. `null` leaves a tier unmapped. Only a tier
 * whose model differs from the saved one is probed; a changed cap or an
 * unmapped tier is saved without a model call.
 */
export const TierSettings = Schema.Struct({
  "stavka/sergeant": Schema.NullOr(TierSetting),
  "stavka/commander": Schema.NullOr(TierSetting),
  "stavka/heavy": Schema.NullOr(TierSetting),
});
export type TierSettings = typeof TierSettings.Type;

/**
 * The body of `PUT /v1/tiers`: the settings, and the mapping they were made
 * from. A save replaces the whole mapping, so one made from an older mapping
 * puts that mapping's models and caps back, a cap of 0 included.
 * `expected_updated_at_ms` is the `updated_at_ms` of the mapping the sender
 * read, `null` when it read none. When another mapping has been saved since,
 * nothing is saved (409 `MAPPING_CHANGED`). Without it the save replaces
 * what was saved when it arrived.
 */
export const TierSave = Schema.Struct({
  ...TierSettings.fields,
  expected_updated_at_ms: Schema.optionalKey(Schema.NullOr(EpochMs)),
});
export type TierSave = typeof TierSave.Type;

const TierState = Schema.NullOr(
  Schema.Struct({ ...TierSetting.fields, last_probe: Schema.NullOr(ProbeResult) }),
);

/** What the last call or probe sent to a provider showed. */
export const ProviderOutcome = Schema.Literals([
  "ok",
  "unauthenticated",
  "limited",
  "region_refused",
  "failed",
]);
export type ProviderOutcome = typeof ProviderOutcome.Type;

/**
 * The last call or probe that was sent to one provider, as observed. A call
 * refused before it was sent (an unmapped tier, the spend cap, a timer that
 * did not start it) is not an observation.
 */
export const ProviderObservation = Schema.Struct({
  /** The author part of the model id: `anthropic`, `typesafe`. */
  provider: Text,
  outcome: ProviderOutcome,
  observed_at_ms: EpochMs,
  source: Schema.Literals(["call", "probe"]),
  model: ModelId,
  /** For the owner. Never contains credentials. */
  message: Schema.String,
  /** The last time this provider answered, whatever has happened since. */
  last_ok_at_ms: Schema.NullOr(EpochMs),
});
export type ProviderObservation = typeof ProviderObservation.Type;

export const TierMapping = Schema.Struct({
  tiers: Schema.Struct({
    "stavka/sergeant": TierState,
    "stavka/commander": TierState,
    "stavka/heavy": TierState,
  }),
  /** The key itself is never returned. */
  credentials: Schema.Struct({
    /**
     * The operator's statement that the key is stored, not a check. It is the
     * fallback while `providers` has no entry for `anthropic`.
     */
    anthropic_key_present: Schema.Boolean,
    /** One entry per provider that has been called, ordered by provider. */
    providers: Schema.optionalKey(Schema.Array(ProviderObservation)),
  }),
  /** Calls the service's timer did not start, since its storage was created. */
  detached_calls: Schema.optionalKey(
    Schema.Struct({
      not_started: Natural,
      last_not_started_at_ms: Schema.NullOr(EpochMs),
    }),
  ),
  updated_at_ms: Schema.NullOr(EpochMs),
});
export type TierMapping = typeof TierMapping.Type;

/** UTC calendar day, `YYYY-MM-DD`. */
export const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

export const UsageRow = Schema.Struct({
  day: Day,
  tier: Tier,
  model: ModelId,
  calls: Natural,
  input_tokens: Natural,
  output_tokens: Natural,
  spend_usd: NonNegative,
});
/** What probes used. A probe is of a model and belongs to no tier. */
export const ProbeUsageRow = Schema.Struct({
  day: Day,
  model: ModelId,
  calls: Natural,
  input_tokens: Natural,
  output_tokens: Natural,
  spend_usd: NonNegative,
});
/**
 * What all probes of one UTC day may cost together. They have a cap of their
 * own, so a tier that is closed or has spent its cap can still be probed. A
 * probe normally costs a fraction of a cent.
 */
export const PROBE_DAILY_SPEND_CAP_USD = 1;
export const UsageReport = Schema.Struct({
  rows: Schema.Array(UsageRow),
  /** Absent from a service that does not count probes. */
  probes: Schema.optionalKey(Schema.Array(ProbeUsageRow)),
  /**
   * Of `rows` and `probes`, the calls whose cost was never learned: they timed
   * out, lost their connection, or were open when the service restarted. They
   * count as the most it can be, without the tokens. Absent from a service that
   * does not know of them.
   */
  lost: Schema.optionalKey(Schema.Struct({ calls: Natural, spend_usd: NonNegative })),
});
export type UsageReport = typeof UsageReport.Type;
