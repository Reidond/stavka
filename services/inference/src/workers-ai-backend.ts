import type { Answer, ClassifyRequest, Question, Usage } from "@stavka/inference-api";
import { Context, Effect, Layer, Schema } from "effect";

import { type AnthropicBody, classifyAnswers, classifyInputs } from "./anthropic-classify";
import { type Effort, InferenceConfig } from "./config";
import { DetachedStartTimeout } from "./detached-calls";
import {
  type BackendError,
  BackendFailed,
  BackendInvalid,
  BackendLimited,
  BackendTimeout,
  BackendUnauthenticated,
  type Billed,
  type ClassifyCall,
  type DecideCall,
  ModelBackend,
  REPAIR_PROBLEMS_LIMIT,
} from "./model-backend";
import { redactCredentials } from "./redact";

/**
 * The part of the Workers AI binding this service uses. `gateway.id` is in
 * Cloudflare's documentation; `signal` is only in `@cloudflare/workers-types`
 * (spike S12 confirms whether an abort stops the upstream call).
 */
export type AiRun = (
  model: string,
  inputs: Record<string, unknown>,
  options: {
    readonly gateway: { readonly id: string };
    readonly signal: AbortSignal;
    /** How long the call may wait to be started. */
    readonly startWithinMs?: number;
    /** Called when it is started. */
    readonly started?: () => void;
  },
) => Promise<unknown>;

/** The platform's binding, `env.AI`. Only the Durable Object holds it. */
export interface WorkersAi {
  readonly run: AiRun;
}

export interface AiBindingShape {
  /**
   * `env.AI.run`, started outside the request that asked for it, so the call
   * does not carry that request's location to the provider (see
   * `DetachedCalls`). It is the only way this service calls a model: every
   * call, Jev or Anthropic, classify, decide or probe, goes through it.
   */
  readonly runDetached: AiRun;
}

export class AiBinding extends Context.Service<AiBinding, AiBindingShape>()(
  "stavka/inference/AiBinding",
) {}

const MESSAGE_LIMIT = 300;

// --- errors -----------------------------------------------------------------

// AI Gateway codes from Cloudflare's troubleshooting page (2026-12-10). The
// binding throws `AiGatewayError: <code>: <message>` and documents no fields
// on the error, so the code is read from the message.
const LIMITED_CODES: Readonly<Record<string, "rate_limit" | "usage">> = {
  "2018": "rate_limit", // Unified Billing rate limit
  "3040": "rate_limit", // Workers AI capacity
  "3036": "usage", // Workers AI daily allocation
  "2052": "usage", // insufficient balance
  "2021": "usage", // payment error
};
// 2054 is not on that page: the provider answered 403. For Anthropic that was
// a refusal by caller location with a valid key (see `DetachedCalls`), so it
// is a failure with its own explanation and is not reported as a bad key.
const LOCATION_REFUSED_CODE = "2054";
const UNAUTHENTICATED_CODES = new Set([
  "2009", // provider rejected the stored key
  "2044", // provider credentials required and none stored
  "2049", // Unified Billing not available and no provider key; for an empty balance see below
]);
// Codes that say no answer came, so the provider has the request and may charge
// for it (Cloudflare's pages, read 2026-12-24). AI Gateway: 2005 "Failed to get
// response from provider". Workers AI: 3007 "Request timeout" and 3008 "Request
// was aborted". They count like a deadline or a lost connection.
const TIMED_OUT_CODE = "3007";
const UNANSWERED_CODES = new Set(["2005", TIMED_OUT_CODE, "3008"]);
// A provider that does not serve the region answers HTTP 451. Through the
// gateway that arrived as the generic code 7003 with the provider's sentence
// ("Typesafe is not available in your region", measured 2026-12-10 on a call
// started from the request), so the refusal is recognised by its text and not
// by the code. It is checked before the codes, so it is never read as a
// missing key, an exhausted balance (2021, 2052) or a timeout.
const REGION_REFUSED =
  /(?:HTTP|status)[^0-9]{0,12}451\b|(?:un|not )available in (?:your|this) (?:region|country)/i;
// The provider's own balance is empty: Anthropic answers HTTP 402 with the
// error type `billing_error`. The thrown text carries the provider's body and
// not its status, and no gateway code is documented for it, so it is
// recognised by that type, also behind a generic code. The same goes for the
// provider's own rate limit (HTTP 429) and its refusal of the key (HTTP 401).
// The gateway says that its own balance is empty under 2049 as well, whose
// other causes are about the key, so that is recognised by its text too.
const BALANCE_EMPTY = /\bbilling_error\b|\binsufficient balance\b/i;
const PROVIDER_RATE_LIMIT = /\brate_limit_error\b/;
const PROVIDER_KEY_REJECTED = /\bauthentication_error\b/;
// The name of what the binding throws for an answered HTTP error, whatever its
// text. When the connection is lost before the whole answer has come, it throws
// the runtime's own `Error: Network connection lost.` (workerd's `ai-api.ts`).
const ANSWERED = "InferenceUpstreamError";

/** What the owner can do, then what the provider said, within the result's limit. */
const explained = (advice: string, raw: string): string =>
  `${advice} Provider said: ${raw}`.slice(0, 500);

const REGION_REFUSED_ADVICE =
  "The provider does not serve this region (HTTP 451). The key and the model id are not at " +
  "fault and a retry will not help: map the tier to a model from another provider.";
const LOCATION_REFUSED_ADVICE =
  "The provider answered 403 to a call made with the stored key (gateway error 2054), which " +
  "Anthropic does by caller location. Test the key on the gateway's Provider Keys page; if it " +
  "passes there, only a retry later can help.";

/** Maps whatever `env.AI.run` threw to one backend outcome. */
export const backendErrorFromThrown = (thrown: unknown): BackendError => {
  // The call never left the service; the message is ours and says so.
  if (thrown instanceof DetachedStartTimeout) {
    return new BackendFailed({
      failure: "not_started",
      sent: false,
      message: `${thrown.message}. Try again; if it repeats, the service's timer is failing.`,
    });
  }
  // The text goes into the result's `message`, so credentials are taken out first.
  const raw = redactCredentials(
    thrown instanceof Error ? `${thrown.name}: ${thrown.message}` : String(thrown),
  );
  const message = raw.slice(0, MESSAGE_LIMIT);
  const code = /\b(\d{4}):/.exec(raw)?.[1];
  if (REGION_REFUSED.test(raw)) {
    return new BackendFailed({
      failure: "region_refused",
      message: explained(REGION_REFUSED_ADVICE, raw),
    });
  }
  if (BALANCE_EMPTY.test(raw)) {
    return new BackendLimited({ reason: "usage", reset_at_ms: null, message });
  }
  if (PROVIDER_RATE_LIMIT.test(raw)) {
    return new BackendLimited({ reason: "rate_limit", reset_at_ms: null, message });
  }
  if (PROVIDER_KEY_REJECTED.test(raw)) return new BackendUnauthenticated({ message });
  if (code !== undefined) {
    const reason = LIMITED_CODES[code];
    if (reason !== undefined) return new BackendLimited({ reason, reset_at_ms: null, message });
    if (UNAUTHENTICATED_CODES.has(code)) return new BackendUnauthenticated({ message });
    if (code === LOCATION_REFUSED_CODE) {
      return new BackendFailed({
        failure: "location_refused",
        message: explained(LOCATION_REFUSED_ADVICE, raw),
      });
    }
    if (code === TIMED_OUT_CODE) return new BackendTimeout({ message });
    if (UNANSWERED_CODES.has(code)) return new BackendFailed({ message, answered: false });
    return new BackendFailed({ message });
  }
  // A provider error passed through without a gateway code.
  if (/\b429\b|rate.?limit/i.test(raw)) {
    return new BackendLimited({ reason: "rate_limit", reset_at_ms: null, message });
  }
  if (/\b401\b|invalid x-api-key|unauthorized/i.test(raw)) {
    return new BackendUnauthenticated({ message });
  }
  if (/timed? ?out/i.test(raw)) return new BackendTimeout({ message });
  if (thrown instanceof Error && thrown.name === ANSWERED) return new BackendFailed({ message });
  return new BackendFailed({ message, answered: false });
};

// --- Jev --------------------------------------------------------------------

const JEV_ID = /^typesafe\/jev-(\d+\.\d+\.\d+)$/;
/** Cloudflare's catalog names Jev 1.13.0 `typesafe/jev`; later versions carry it. */
const JEV_UNSUFFIXED_VERSION = "1.13.0";

/** The id passed to `env.AI.run` and the `model` the response must report. */
export const jevTarget = (
  model: string,
): { readonly id: string; readonly reports: string } | undefined => {
  const version = JEV_ID.exec(model)?.[1];
  if (version === undefined) return undefined;
  return {
    id: version === JEV_UNSUFFIXED_VERSION ? "typesafe/jev" : `typesafe/jev-${version}`,
    reports: `jev-${version}`,
  };
};

/** Jev names the question text `instructions`; `noul` takes no criteria here. */
export const jevQuestions = (
  questions: ClassifyRequest["questions"],
): Record<string, Record<string, unknown>> =>
  Object.fromEntries(
    Object.entries(questions).map(([name, question]: [string, Question]) => [
      name,
      question.type === "noul"
        ? { type: "noul", instructions: question.text }
        : { type: question.type, instructions: question.text, criteria: question.criteria },
    ]),
  );

const Level = Schema.Number.check(Schema.isFinite());
const JevAnswer = Schema.Union([
  Schema.Struct({ type: Schema.Literal("noul"), noul: Level }),
  Schema.Struct({
    type: Schema.Literal("choice"),
    choice: Schema.String,
    confidence: Level,
    probabilities: Schema.Record(Schema.String, Level),
  }),
  Schema.Struct({
    type: Schema.Literal("score"),
    score: Level,
    confidence: Level,
    probabilities: Schema.Record(Schema.String, Level),
  }),
]);
const TokenCount = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const BilledUsage = Schema.Struct({
  input_tokens: TokenCount,
  output_tokens: TokenCount,
  cache_creation_input_tokens: Schema.optionalKey(Schema.NullOr(TokenCount)),
  cache_read_input_tokens: Schema.optionalKey(Schema.NullOr(TokenCount)),
});
const BilledResponse = Schema.Struct({ usage: BilledUsage });

/**
 * What a response says it used, also when the rest of it cannot be read: it is
 * billed all the same. Anthropic counts the tokens it read from its prompt
 * cache and the ones it wrote there apart from `input_tokens`; here they are
 * input tokens like the others, and named, because their prices differ.
 */
const usageOf = (response: unknown): Billed => {
  const billed = Schema.decodeUnknownOption(BilledResponse)(response);
  if (billed._tag === "None") return { input_tokens: 0, output_tokens: 0 };
  const { usage } = billed.value;
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  return {
    input_tokens: usage.input_tokens + read + written,
    output_tokens: usage.output_tokens,
    ...(read > 0 ? { cache_read_tokens: read } : {}),
    ...(written > 0 ? { cache_write_tokens: written } : {}),
  };
};

const JevResponse = Schema.Struct({
  model: Schema.String,
  answers: Schema.Record(Schema.String, JevAnswer),
  usage: BilledUsage,
});

/**
 * A run as AI Gateway reports it: the model's response under `result`, next
 * to the run's `state`. Cloudflare's REST guide shows this object (`id`,
 * `state`, `result`, `error`, `provider`, `model`, `usage`) as the outcome of
 * a run without listing the states. Measured 2026-12-11: the gateway logged
 * `{"state":"Completed","result":{…}}` for a `typesafe/jev` call made through
 * the binding, where the model page shows the bare response.
 */
const JevRun = Schema.Struct({
  state: Schema.String,
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Unknown),
});
const COMPLETED = "completed";

/** What a run that did not complete said, as text: `error`, in whatever form it came. */
const runErrorText = (error: unknown): string => {
  if (error === undefined || error === null) return "no error text";
  if (typeof error === "string") return error;
  if (typeof error === "object" && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return JSON.stringify(error) ?? String(error);
};

/**
 * The model's response out of what the binding returned: the bare response,
 * as the model page documents it, or the `result` of a completed run. A run
 * in any other state is a failure that carries the provider's text. Anything
 * else is passed on and fails the response's own check as `invalid`.
 */
export const jevResponseBody = (
  raw: unknown,
  id: string,
): { readonly body: unknown } | { readonly failure: BackendFailed } => {
  // The bare response has `answers` and no `state`; `state` is a request field.
  if (typeof raw !== "object" || raw === null || "answers" in raw) return { body: raw };
  const run = Schema.decodeUnknownOption(JevRun)(raw);
  if (run._tag === "None") return { body: raw };
  if (run.value.state.toLowerCase() === COMPLETED) return { body: run.value.result };
  const said = redactCredentials(runErrorText(run.value.error));
  const state = redactCredentials(run.value.state).slice(0, 40);
  if (REGION_REFUSED.test(said)) {
    return {
      failure: new BackendFailed({
        failure: "region_refused",
        message: explained(REGION_REFUSED_ADVICE, said),
      }),
    };
  }
  return {
    failure: new BackendFailed({
      message: `${id} did not complete (state ${state}): ${said}`.slice(0, MESSAGE_LIMIT),
    }),
  };
};

const unit = (value: number): number => Math.min(1, Math.max(0, value));

/**
 * Maps one of Jev's answers to the contract's, or says why it cannot be used.
 * The three shapes are the whole of `jev-1.13.0`'s output schema; it has no
 * refusal or "unknown" answer, so a `choice` always names one of the labels
 * it was given.
 *
 * - `noul`: the probability of yes.
 * - `choice`: the label, the confidence and one probability per label asked.
 *   A label that was not asked is not an answer.
 * - `score`: Jev's `score` is the probability-weighted level and can be
 *   fractional; the contract's score is a level index, so it is rounded to
 *   the nearest level. Its per-level probabilities are keyed "0", "1", … and
 *   become an array. `legend` repeats the criteria and is not used.
 */
const answerFromJev = (answer: typeof JevAnswer.Type, question: Question): Answer | string => {
  if (answer.type !== question.type) return `a ${answer.type} answer to a ${question.type}`;
  if (answer.type === "noul") return { type: "noul", probability: unit(answer.noul) };
  if (answer.type === "choice") {
    if (question.type !== "choice") return "a choice answer to another type";
    if (!Object.hasOwn(question.criteria, answer.choice)) return "a label that was not asked";
    return {
      type: "choice",
      label: answer.choice,
      confidence: unit(answer.confidence),
      probabilities: Object.fromEntries(
        Object.keys(question.criteria).map((label) => [
          label,
          unit(Object.hasOwn(answer.probabilities, label) ? (answer.probabilities[label] ?? 0) : 0),
        ]),
      ),
    };
  }
  if (question.type !== "score") return "a score answer to another type";
  const levels = question.criteria.length;
  return {
    type: "score",
    score: Math.min(levels - 1, Math.max(0, Math.round(answer.score))),
    confidence: unit(answer.confidence),
    probabilities: question.criteria.map((_, level) =>
      unit(answer.probabilities[String(level)] ?? 0),
    ),
  };
};

// --- Anthropic --------------------------------------------------------------

const ANTHROPIC_ID = /^anthropic\/claude-[a-z0-9][a-z0-9.-]*$/;
/** Opus and Sonnet answer 400 to `thinking: disabled` since 5.5, so only Haiku is sent it. */
const THINKING_CAN_BE_OFF = /^anthropic\/claude-haiku-/;
/**
 * How a complete reply ends. Any other reason (`max_tokens`, `refusal`,
 * `schema_enforcement_failed`, one added later) means the text is cut off or
 * is not the answer, even when it happens to parse.
 */
const COMPLETE_STOPS = new Set(["end_turn", "stop_sequence"]);
/**
 * Asking again would only pay for the same end: the model, or Anthropic's
 * classifier before it, declined the request, which the same model usually does
 * again; or the reply ran into the end of the context window, and a repair
 * sends a longer request.
 */
const FINAL_STOPS = new Set(["refusal", "model_context_window_exceeded"]);

const AnthropicResponse = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
  ),
  stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: BilledUsage,
});

/**
 * The Anthropic Messages body for one decision: a system prompt, one user
 * message, no tools. The repair attempt replays the rejected reply and the
 * validation problems in the same single request.
 *
 * `cache`: the system prompt is one text block marked for the prompt cache,
 * kept that long. It holds nothing of the situation, so it is the same text in
 * every call of its kind; the user message is never marked.
 */
export const anthropicInputs = (
  call: DecideCall,
  options: {
    readonly maxOutputTokens: number;
    readonly effort: Effort;
    readonly structuredOutput: "prompt" | "output_config";
    readonly cache?: "5m" | "1h";
  },
): AnthropicBody => {
  const { request, repair } = call;
  const schema = JSON.stringify(request.output_schema);
  const system = [
    request.instructions,
    "Reply with exactly one JSON value that satisfies the JSON Schema below. " +
      "Output only the JSON: no prose, no explanation, no code fence.",
    `JSON Schema:\n${schema}`,
  ].join("\n\n");
  const input = JSON.stringify(request.input);
  const correction =
    repair === undefined
      ? undefined
      : `Your previous reply was rejected:\n${repair.problems
          .map((problem) => `- ${problem}`)
          .join("\n")
          .slice(0, REPAIR_PROBLEMS_LIMIT)}\n\n` +
        "Reply again with only the corrected JSON value.";
  const messages =
    correction === undefined
      ? [{ role: "user", content: input }]
      : repair !== undefined && repair.previous.trim().length > 0
        ? [
            { role: "user", content: input },
            { role: "assistant", content: repair.previous },
            { role: "user", content: correction },
          ]
        : [{ role: "user", content: `${input}\n\n${correction}` }];
  return {
    max_tokens: options.maxOutputTokens,
    system:
      options.cache === undefined
        ? system
        : [
            {
              type: "text",
              text: system,
              cache_control: { type: "ephemeral", ttl: options.cache },
            },
          ],
    messages,
    output_config: {
      effort: options.effort,
      ...(options.structuredOutput === "output_config"
        ? { format: { type: "json_schema", schema: request.output_schema } }
        : {}),
    },
  };
};

/**
 * The most tokens a request can be charged with: a token stands for at least
 * one byte of the body, and a reply ends at `max_tokens`, thinking included.
 * Jev's body has none, and its answers are not charged as output. A cache
 * write costs up to twice the input price; these prompts are prose and JSON
 * of three bytes and more to a token, so the bytes cover that as well.
 */
const ceilingOf = (body: Record<string, unknown> & { readonly max_tokens?: number }): Usage => ({
  input_tokens: new TextEncoder().encode(JSON.stringify(body)).length,
  output_tokens: body.max_tokens ?? 0,
});

// --- layer ------------------------------------------------------------------

/**
 * How long a detached call may wait to be started: half its deadline, so the
 * distinct "not started" failure arrives before the deadline's plain timeout,
 * and between half a second and five seconds whatever the deadline is.
 */
export const startWithinMs = (deadlineMs: number): number =>
  Math.min(5000, Math.max(500, Math.round(deadlineMs / 2)));

export const WorkersAiBackendLive = Layer.effect(
  ModelBackend,
  Effect.gen(function* () {
    const ai = yield* AiBinding;
    const config = yield* InferenceConfig;

    // Interrupting the fiber (a deadline) aborts the signal given to the binding.
    // Providers refuse by caller location: Anthropic answered 403 to calls
    // whose chain started in Ukraine, and TypeSafe answered 451 to a Jev call
    // started from such a request. So every call, Jev or Anthropic, classify,
    // decide or probe, is started detached, and waits for that start for a
    // bounded part of its deadline. Nothing here can call from the request.
    const runDetached = (
      id: string,
      inputs: Record<string, unknown>,
      deadlineMs: number,
      started: () => void,
    ) =>
      Effect.tryPromise({
        try: (signal) =>
          ai.runDetached(id, inputs, {
            gateway: { id: config.gatewayId },
            signal,
            startWithinMs: startWithinMs(deadlineMs),
            started,
          }),
        catch: backendErrorFromThrown,
      });

    /** One Messages turn: the reply's text and what it cost. */
    const anthropicTurn = Effect.fnUntraced(function* (
      model: string,
      inputs: Record<string, unknown>,
      deadlineMs: number,
      started: () => void,
    ) {
      const raw = yield* runDetached(model, inputs, deadlineMs, started);
      const usage = usageOf(raw);
      const decoded = Schema.decodeUnknownOption(AnthropicResponse)(raw);
      if (decoded._tag === "None") {
        // There is no reply in it that a repair could correct.
        return yield* new BackendInvalid({
          message: `${model} answered in an unexpected shape`,
          usage,
          final: true,
        });
      }
      const response = decoded.value;
      const text = response.content
        .map((block) => (block.type === "text" ? (block.text ?? "") : ""))
        .join("");
      const stop = response.stop_reason ?? null;
      if (stop !== null && !COMPLETE_STOPS.has(stop)) {
        return yield* new BackendInvalid({
          message: `${model} stopped with ${stop.slice(0, 40)}`,
          usage,
          ...(FINAL_STOPS.has(stop) ? { final: true as const } : {}),
        });
      }
      return { text, usage };
    });

    const classifyBody = (call: ClassifyCall) =>
      classifyInputs(call.request, {
        structuredOutput: config.structuredOutput,
        thinking: THINKING_CAN_BE_OFF.test(call.model) ? config.classifyThinking : "model",
      });
    const jevBody = (call: ClassifyCall) => ({
      state: call.request.state,
      questions: jevQuestions(call.request.questions),
    });
    /**
     * The general's instructions come again with every decision of a match, a
     * debrief's once, and a write to the cache costs more than plain input. So
     * only the commander tier's are marked, and only for a model whose cached
     * tokens have a price here.
     */
    const cacheOf = (call: DecideCall): "5m" | "1h" | undefined =>
      config.promptCache !== "off" &&
      call.request.tier === "stavka/commander" &&
      config.prices[call.model]?.cache_read !== undefined
        ? config.promptCache
        : undefined;
    const decideBody = (call: DecideCall) => {
      const cache = cacheOf(call);
      return anthropicInputs(call, {
        maxOutputTokens: config.decideMaxOutputTokens,
        effort: config.decideEffort,
        structuredOutput: config.structuredOutput,
        ...(cache === undefined ? {} : { cache }),
      });
    };

    const classifyAnthropic = Effect.fnUntraced(function* (
      call: ClassifyCall,
      started: () => void,
    ) {
      const { text, usage } = yield* anthropicTurn(
        call.model,
        classifyBody(call),
        call.request.deadline_ms,
        started,
      );
      const reply = classifyAnswers(text, call.request.questions);
      if (!reply.valid) {
        return yield* new BackendInvalid({ message: `${call.model}: ${reply.problem}`, usage });
      }
      return { answers: reply.answers, usage };
    });

    const classify = Effect.fn("WorkersAi.classify")(function* (
      call: ClassifyCall,
      started: () => void,
    ) {
      const target = jevTarget(call.model);
      if (target === undefined) {
        if (ANTHROPIC_ID.test(call.model)) return yield* classifyAnthropic(call, started);
        return yield* new BackendFailed({
          sent: false,
          message:
            `${call.model} is not a classify model ` +
            "(expected typesafe/jev-<version> or anthropic/claude-<model>)",
        });
      }
      const raw = yield* runDetached(target.id, jevBody(call), call.request.deadline_ms, started);
      const unwrapped = jevResponseBody(raw, target.id);
      if ("failure" in unwrapped) return yield* unwrapped.failure;
      const usage = usageOf(unwrapped.body);
      const decoded = Schema.decodeUnknownOption(JevResponse)(unwrapped.body);
      if (decoded._tag === "None") {
        return yield* new BackendInvalid({
          message: `${target.id} answered in an unexpected shape`,
          usage,
        });
      }
      const response = decoded.value;
      if (response.model !== target.reports) {
        return yield* new BackendFailed({
          message: `${call.model} is pinned but ${target.id} answered as ${response.model}`,
          usage,
        });
      }
      const answers: Record<string, Answer> = {};
      for (const [name, question] of Object.entries(call.request.questions)) {
        const answer = response.answers[name];
        const mapped = answer === undefined ? "no answer" : answerFromJev(answer, question);
        if (typeof mapped === "string") {
          return yield* new BackendInvalid({
            message: `${target.id} gave no usable answer for question ${name}: ${mapped}`,
            usage,
          });
        }
        answers[name] = mapped;
      }
      return { answers, usage };
    });

    const decide = Effect.fn("WorkersAi.decide")(function* (call: DecideCall, started: () => void) {
      if (!ANTHROPIC_ID.test(call.model)) {
        return yield* new BackendFailed({
          sent: false,
          message: `${call.model} is not a decide model (expected anthropic/claude-<model>)`,
        });
      }
      return yield* anthropicTurn(call.model, decideBody(call), call.request.deadline_ms, started);
    });

    return {
      classify,
      decide,
      classifyCeiling: (call) =>
        ceilingOf(jevTarget(call.model) === undefined ? classifyBody(call) : jevBody(call)),
      decideCeiling: (call) => ceilingOf(decideBody(call)),
    };
  }),
);
