import {
  type Answer,
  ClassifyRequest,
  ClassifyResult,
  DecideRequest,
  DecideResult,
  type FailureKind,
  type Operation,
  PROBE_DAILY_SPEND_CAP_USD,
  type ProbeRequest,
  type ProbeResult,
  type ProviderOutcome,
  requestHash,
  type Tier,
  TIER_OPERATION,
  type TierMapping,
  type TierSave,
  type TierSettings,
  type Usage,
  type UsageReport,
} from "@stavka/inference-api";
import { Clock, Context, Data, Deferred, Duration, Effect, Layer, Option, Schema } from "effect";

import { InferenceConfig } from "./config";
import { IdempotencyRepository } from "./idempotency-repository";
import {
  type BackendError,
  type Billed,
  ModelBackend,
  REPAIR_PROBLEMS_LIMIT,
  type ReplayMiss,
} from "./model-backend";
import { ObservationRepository } from "./observation-repository";
import { outputChecker } from "./output-schema";
import { RepositoryError } from "./sql";
import { type SavedTier, TierMappingRepository } from "./tier-mapping-repository";
import { NANO_USD, type OpenCall, UsageRepository } from "./usage-repository";

/** The request broke the contract: HTTP 400. */
export class BadRequestError extends Data.TaggedError("BadRequestError")<{
  readonly message: string;
}> {}

/** `PUT /v1/tiers` was refused because these probes did not succeed: HTTP 409. */
export class ProbeRejectedError extends Data.TaggedError("ProbeRejectedError")<{
  readonly probes: ReadonlyArray<ProbeResult>;
}> {}

/**
 * `PUT /v1/tiers` was refused because the mapping it was made from is no
 * longer the saved one: HTTP 409.
 */
export class MappingChangedError extends Data.TaggedError("MappingChangedError")<{
  /** When the mapping that is saved now was saved; `null` when none is. */
  readonly updated_at_ms: number | null;
}> {}

export type ServiceError = BadRequestError | RepositoryError | ReplayMiss;

export interface InferenceServiceShape {
  readonly classify: (request: ClassifyRequest) => Effect.Effect<ClassifyResult, ServiceError>;
  readonly decide: (request: DecideRequest) => Effect.Effect<DecideResult, ServiceError>;
  readonly probe: (request: ProbeRequest) => Effect.Effect<ProbeResult, ServiceError>;
  readonly getTiers: Effect.Effect<TierMapping, RepositoryError>;
  readonly putTiers: (
    settings: TierSave,
  ) => Effect.Effect<TierMapping, ServiceError | ProbeRejectedError | MappingChangedError>;
  readonly usage: (range: {
    readonly from: string | undefined;
    readonly to: string | undefined;
  }) => Effect.Effect<UsageReport, ServiceError>;
}

export class InferenceService extends Context.Service<InferenceService, InferenceServiceShape>()(
  "stavka/inference/InferenceService",
) {}

/** Probes are one minimal call; they get more room than a live classify. */
export const PROBE_DEADLINE_MS = { classify: 10_000, decide: 60_000 } as const;

/** The longest repair there is: no character of a string takes more bytes than `€`. */
const LONGEST_REPAIR = { previous: "-", problems: ["€".repeat(REPAIR_PROBLEMS_LIMIT)] };

/**
 * A repeat whose deadline ends less than this after the call's does not move
 * the call's end: the call's result answers it, before its own deadline. Two
 * requests sent together with the same `deadline_ms` then share one end,
 * whichever arrived first.
 */
const MIN_EXTENSION_MS = 250;

/** When a call has to end, and the `deadline_ms` that set it, for the message. */
interface Deadline {
  readonly at: number;
  readonly ms: number;
}

/**
 * The call for one `request_id`, shared by every request with that id that
 * arrives while it runs. It ends by the latest of their deadlines, whether or
 * not a caller is still there: its result is stored for a repeat, and what it
 * cost is counted.
 */
interface Shared {
  readonly hash: string;
  readonly done: Deferred.Deferred<unknown, ServiceError>;
  deadline: Deadline;
}

const TIERS = ["stavka/sergeant", "stavka/commander", "stavka/heavy"] as const;
const MESSAGE_LIMIT = 500;
const DAY_MS = 86_400_000;

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nextUtcMidnight = (ms: number): number => (Math.floor(ms / DAY_MS) + 1) * DAY_MS;

/** A tier maps to one exact model; an id that follows a release is refused. */
const isMovingAlias = (model: string): boolean => /(^|[-/:@.])latest$/i.test(model);

/** What one call ended as, before it is shaped into a contract result. */
type Outcome<A> =
  | { readonly status: "ok"; readonly value: A }
  | {
      readonly status: "limited";
      readonly reason: "rate_limit" | "usage" | "spend_cap";
      readonly reset_at_ms: number | null;
      readonly message: string;
    }
  | {
      readonly status: "invalid" | "unauthenticated" | "timeout" | "failed";
      readonly message: string;
      /** On some `failed` outcomes: which of the known causes it was. */
      readonly failure?: FailureKind;
    };

const NOTHING: Usage = { input_tokens: 0, output_tokens: 0 };

interface Meter {
  input_tokens: number;
  output_tokens: number;
  /** Of the input tokens, the ones read from the prompt cache and written to it. */
  cache_read_tokens: number;
  cache_write_tokens: number;
  /**
   * The most the attempt that was sent can be charged with. It stays when the
   * call ends before the attempt does: the provider may still charge for it.
   */
  open: Usage;
  /** What waits to be sent: the call itself, the repair after its first reply, or nothing. */
  unsent: "call" | "repair" | null;
}

const meter = (): Meter => ({
  ...NOTHING,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  open: NOTHING,
  unsent: "call",
});
const charge = (target: Meter, usage: Billed): void => {
  target.input_tokens += usage.input_tokens;
  target.output_tokens += usage.output_tokens;
  target.cache_read_tokens += usage.cache_read_tokens ?? 0;
  target.cache_write_tokens += usage.cache_write_tokens ?? 0;
};

/** The five backend outcomes that are statuses. A replay miss is not one. */
const outcomeOfError = (error: Exclude<BackendError, ReplayMiss>): Outcome<never> => {
  switch (error._tag) {
    case "BackendLimited":
      return {
        status: "limited",
        reason: error.reason,
        reset_at_ms: error.reset_at_ms,
        message: error.message,
      };
    case "BackendUnauthenticated":
      return { status: "unauthenticated", message: error.message };
    case "BackendTimeout":
      return { status: "timeout", message: error.message };
    case "BackendInvalid":
      return { status: "invalid", message: error.message };
    case "BackendFailed":
      return {
        status: "failed",
        message: error.message,
        ...(error.failure === undefined ? {} : { failure: error.failure }),
      };
  }
};

/** The author part of a model id, which names its provider. */
const providerOf = (model: string): string | undefined =>
  /^([a-z0-9][a-z0-9._-]*)\//.exec(model)?.[1];

/**
 * What an outcome says about the provider, or `undefined` when it says
 * nothing because no request was sent. A reply that was unusable still means
 * the provider took the call with the stored key, so it counts as `ok`, also
 * when the repair was not sent; a deadline that passed without an answer
 * counts as `failed`.
 */
const observationOf = (
  outcome: Outcome<unknown>,
  unsent: Meter["unsent"],
): { readonly outcome: ProviderOutcome; readonly message: string } | undefined => {
  if (unsent === "call") return undefined;
  if (unsent === "repair") {
    return {
      outcome: "ok",
      message: "answered; the reply was not usable, and its repair was not sent",
    };
  }
  switch (outcome.status) {
    case "ok":
      return { outcome: "ok", message: "ok" };
    case "invalid":
      return { outcome: "ok", message: `answered; the reply was not usable: ${outcome.message}` };
    case "unauthenticated":
      return { outcome: "unauthenticated", message: outcome.message };
    case "limited":
      return { outcome: "limited", message: outcome.message };
    case "timeout":
      return { outcome: "failed", message: outcome.message };
    case "failed":
      return {
        outcome:
          outcome.failure === "region_refused" || outcome.failure === "location_refused"
            ? "region_refused"
            : "failed",
        message: outcome.message,
      };
  }
};

/** The provider or the gateway gave up, or the connection was lost: the provider may still charge. */
const unanswered = (error: BackendError): boolean =>
  error._tag === "BackendTimeout" || (error._tag === "BackendFailed" && error.answered === false);

/**
 * Makes one attempt, which is open from when it is sent, and not while it waits
 * for that, until the provider or the gateway has answered it.
 */
const attempted = <A>(
  usage: Meter,
  ceiling: Usage,
  attempt: (started: () => void) => Effect.Effect<A, BackendError>,
): Effect.Effect<A, BackendError> =>
  Effect.suspend(() => {
    usage.unsent ??= "repair";
    const answered = Effect.sync(() => {
      usage.open = NOTHING;
    });
    return attempt(() => {
      usage.unsent = null;
      usage.open = ceiling;
    }).pipe(
      Effect.tap(() => answered),
      Effect.tapError((error) => (unanswered(error) ? Effect.void : answered)),
    );
  });

/** The end of a timeout's message, when the deadline passed before all of the call was sent. */
const beforeSent = ({ unsent }: Meter): string =>
  unsent === null ? "" : ` before ${unsent === "call" ? "it" : "its repair"} was sent`;

const settle = <A>(
  effect: Effect.Effect<Outcome<A>, BackendError>,
  usage: Meter,
): Effect.Effect<Outcome<A>, ReplayMiss> =>
  effect.pipe(
    Effect.catch((error) => {
      if (error._tag === "ReplayMiss") return Effect.fail(error);
      if (error._tag === "BackendInvalid" || error._tag === "BackendFailed") {
        charge(usage, error.usage ?? NOTHING);
      }
      return Effect.succeed<Outcome<A>>(outcomeOfError(error));
    }),
  );

/** Every question answered, with the type it asked for and labels it offered. */
const answersProblem = (
  questions: ClassifyRequest["questions"],
  answers: Readonly<Record<string, Answer>>,
): string | undefined => {
  for (const [name, question] of Object.entries(questions)) {
    const answer = answers[name];
    if (answer === undefined) return `no answer for question ${name}`;
    if (answer.type !== question.type) {
      return `question ${name} asked for ${question.type} and got ${answer.type}`;
    }
    if (answer.type === "choice" && question.type === "choice") {
      if (!Object.hasOwn(question.criteria, answer.label)) {
        return `question ${name} was answered with an unknown label`;
      }
    }
    if (answer.type === "score" && question.type === "score") {
      if (
        answer.score >= question.criteria.length ||
        answer.probabilities.length !== question.criteria.length
      ) {
        return `question ${name} was answered outside its levels`;
      }
    }
  }
  return undefined;
};

const PROBE_CLASSIFY: ClassifyRequest = {
  request_id: "probe",
  tier: "stavka/sergeant",
  state: { purpose: "connectivity probe", facts: ["the sky is clear"] },
  questions: { clear: { type: "noul", text: "Is the sky clear?" } },
  deadline_ms: PROBE_DEADLINE_MS.classify,
};

const PROBE_DECIDE: DecideRequest = {
  request_id: "probe",
  tier: "stavka/commander",
  instructions: 'This is a connectivity probe. Reply with the JSON object {"ok": true}.',
  input: { probe: true },
  output_schema: {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  },
  deadline_ms: PROBE_DEADLINE_MS.decide,
};

export const InferenceServiceLive = Layer.effect(
  InferenceService,
  Effect.gen(function* () {
    const backend = yield* ModelBackend;
    const config = yield* InferenceConfig;
    const tiersRepository = yield* TierMappingRepository;
    const idempotency = yield* IdempotencyRepository;
    const usageRepository = yield* UsageRepository;
    const observations = yield* ObservationRepository;

    /** Calls being made now, by operation and `request_id`. */
    const inFlight = new Map<string, Shared>();

    /** Waits until the deadline, read again when it comes, has passed; returns its `deadline_ms`. */
    const passed = (deadline: () => Deadline): Effect.Effect<number> =>
      Effect.gen(function* () {
        const { at, ms } = deadline();
        const left = at - (yield* Clock.currentTimeMillis);
        if (left <= 0) return ms;
        yield* Effect.sleep(Duration.millis(left));
        return yield* passed(deadline);
      });

    /**
     * Runs one model interaction until its deadline. Passing the deadline
     * interrupts the backend call, which aborts the request to the provider.
     * The deadline is read again when it comes, as a repeat may move it later.
     */
    const timed = <A>(
      deadline: () => Deadline,
      run: (usage: Meter) => Effect.Effect<Outcome<A>, ReplayMiss>,
    ) =>
      Effect.gen(function* () {
        const measured = meter();
        const started = yield* Clock.currentTimeMillis;
        const outcome = yield* Effect.raceFirst(
          run(measured),
          passed(deadline).pipe(
            Effect.map((ms): Outcome<A> => ({
              status: "timeout",
              message: `no answer within ${ms} ms; the call was cancelled${beforeSent(measured)}`,
            })),
          ),
        );
        const finished = yield* Clock.currentTimeMillis;
        const { open, unsent, ...usage } = measured;
        return { outcome, usage, open, unsent, latency_ms: Math.max(0, finished - started) };
      });

    const classifyWith = (model: string, request: ClassifyRequest) => (usage: Meter) =>
      settle(
        attempted(usage, backend.classifyCeiling({ model, request }), (started) =>
          backend.classify({ model, request }, started),
        ).pipe(
          Effect.map((output): Outcome<Readonly<Record<string, Answer>>> => {
            charge(usage, output.usage);
            const problem = answersProblem(request.questions, output.answers);
            return problem === undefined
              ? { status: "ok", value: output.answers }
              : { status: "invalid", message: problem };
          }),
        ),
        usage,
      );

    /**
     * One attempt, then at most `repairs` more with the rejected reply and the
     * validation problems. A reply the backend could not read counts as a
     * failed attempt, not as a separate path, unless the backend marks it
     * `final` (a refusal): that one ends the decision.
     */
    const decideWith =
      (
        model: string,
        request: DecideRequest,
        check: NonNullable<ReturnType<typeof outputChecker>>,
        repairs: 0 | 1,
      ) =>
      (usage: Meter) => {
        const attempt = (repair: { previous: string; problems: ReadonlyArray<string> } | null) => {
          const asked = repair === null ? { model, request } : { model, request, repair };
          return attempted(usage, backend.decideCeiling(asked), (started) =>
            backend.decide(asked, started),
          ).pipe(
            Effect.map((output) => {
              charge(usage, output.usage);
              return { text: output.text, checked: check(output.text) };
            }),
            Effect.catchTag("BackendInvalid", (error) => {
              // `settle` charges it and makes it the outcome.
              if (error.final === true) return Effect.fail(error);
              charge(usage, error.usage);
              const checked: ReturnType<typeof check> = {
                valid: false,
                problems: [error.message],
              };
              return Effect.succeed({ text: "", checked });
            }),
          );
        };
        const outcomeOf = (last: {
          readonly checked: ReturnType<typeof check>;
        }): Outcome<unknown> =>
          last.checked.valid
            ? { status: "ok", value: last.checked.output }
            : {
                status: "invalid",
                message:
                  `the output failed its schema${repairs === 1 ? " after one repair attempt" : ""}: ` +
                  last.checked.problems.join("; "),
              };
        return settle(
          attempt(null).pipe(
            Effect.flatMap((first) =>
              first.checked.valid || repairs === 0
                ? Effect.succeed(first)
                : attempt({ previous: first.text, problems: first.checked.problems }),
            ),
            Effect.map(outcomeOf),
          ),
          usage,
        );
      };

    /**
     * Records what a finished call or probe showed about its provider, and
     * counts a call the service's timer did not start.
     */
    const observe = (
      source: "call" | "probe",
      model: string,
      outcome: Outcome<unknown>,
      unsent: Meter["unsent"],
      atMs: number,
    ) =>
      Effect.gen(function* () {
        const notStarted =
          outcome.status === "timeout"
            ? unsent !== null
            : outcome.status === "failed" && outcome.failure === "not_started";
        if (notStarted) yield* observations.countNotStarted(atMs);
        const provider = providerOf(model);
        const seen = observationOf(outcome, unsent);
        if (provider === undefined || seen === undefined) return;
        yield* observations.observe({
          provider,
          outcome: seen.outcome,
          observed_at_ms: atMs,
          source,
          model,
          message: seen.message.slice(0, MESSAGE_LIMIT),
        });
      });

    /**
     * Tokens read from the prompt cache and written to it are input tokens
     * with prices of their own, where the model has them; a write is priced
     * for the lifetime this service asks for.
     */
    const spendOf = (model: string, usage: Billed): number | undefined => {
      const price = config.prices[model];
      if (price === undefined) return undefined;
      const read = usage.cache_read_tokens ?? 0;
      const written = usage.cache_write_tokens ?? 0;
      const write = config.promptCache === "1h" ? price.cache_write_1h : price.cache_write_5m;
      // USD per million tokens is 1000 nano-dollars per token.
      return Math.round(
        ((usage.input_tokens - read - written) * price.input +
          read * (price.cache_read ?? price.input) +
          written * (write ?? price.input) +
          usage.output_tokens * price.output) *
          1000,
      );
    };

    /**
     * What a call that has ended counts for: what it was charged with, and for
     * an attempt that was not answered (`open`) the most that can cost. A call
     * with such an attempt is recorded as `lost`.
     */
    const counted = (held: number, model: string, usage: Billed, open: Usage) =>
      Effect.gen(function* () {
        const unknown = spendOf(model, open) ?? 0;
        const spend_nano_usd = (spendOf(model, usage) ?? 0) + unknown;
        if (unknown > 0) yield* usageRepository.lose(held, spend_nano_usd);
        return {
          input_tokens: usage.input_tokens,
          output_tokens: usage.output_tokens,
          calls: 1,
          spend_nano_usd,
        };
      });

    /**
     * Makes a call under its daily cap, or refuses it. What a call cost is
     * known only when it has ended, so until `call` has recorded that, the most
     * it can cost counts against the calls that come after it, also when the
     * object restarts meanwhile. A call with no other beside it starts while the
     * cap is not reached, however little is left, so a day ends above the cap by
     * less than one call.
     */
    const underCap = <A, E>(
      open: OpenCall,
      capUsd: number,
      call: (held: number) => Effect.Effect<A, E>,
      refused: (outcome: Outcome<never>) => A,
    ): Effect.Effect<A, E | RepositoryError> => {
      const name = open.capped === "probes" ? "probes" : `tier ${open.capped}`;
      const cap = `its daily spend cap of ${capUsd} USD`;
      return Effect.acquireUseRelease(
        usageRepository.hold(open, capUsd * NANO_USD),
        ({ held, spent_nano_usd }) =>
          held !== null
            ? call(held)
            : Effect.succeed(
                refused({
                  status: "limited",
                  reason: "spend_cap",
                  ...(spent_nano_usd >= capUsd * NANO_USD
                    ? {
                        reset_at_ms: nextUtcMidnight(Date.parse(open.day)),
                        message: `${name} reached ${cap}`,
                      }
                    : {
                        // The cap is not reached yet, and may not be when they end.
                        reset_at_ms: null,
                        message:
                          `${name} can reach ${cap} with the calls being made now; ` +
                          "ask again when they have ended",
                      }),
                }),
              ),
        ({ held }) => (held === null ? Effect.void : usageRepository.release(held)),
      );
    };

    /**
     * The path shared by classify and decide: idempotency, tier resolution,
     * the daily cap, the call, the usage record and the stored result.
     */
    const execute = <
      Request extends {
        readonly request_id: string;
        readonly tier: Tier;
        readonly deadline_ms: number;
      },
      Value,
      Result extends { readonly request_id: string },
    >(options: {
      readonly operation: Operation;
      readonly request: Request;
      readonly hash: string;
      readonly decode: (stored: unknown) => Effect.Effect<Result, Schema.SchemaError>;
      readonly call: (model: string) => (usage: Meter) => Effect.Effect<Outcome<Value>, ReplayMiss>;
      /** The most tokens `call` can be charged with. */
      readonly ceiling: (model: string) => Usage;
      readonly shape: (
        outcome: Outcome<Value>,
        detail: { readonly model: string; readonly latency_ms: number; readonly usage: Usage },
      ) => Result;
    }): Effect.Effect<Result, ServiceError> => {
      const { operation, request, hash } = options;
      const reused = new BadRequestError({
        message: `request_id ${request.request_id} was already used for a different ${operation} request`,
      });

      /** `deadline`: when the call has to end, read again when it comes. */
      const fresh = (deadline: () => Deadline) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const day = dayOf(now);
          const refused = (outcome: Outcome<Value>) =>
            options.shape(outcome, { model: "", latency_ms: 0, usage: NOTHING });

          const mapping = yield* tiersRepository.read;
          const saved: SavedTier | null = Option.match(mapping, {
            onNone: () => null,
            onSome: (value) => value.tiers[request.tier],
          });
          if (saved === null) {
            return refused({
              status: "failed",
              message: `tier ${request.tier} has no saved model; save a probed mapping with PUT /v1/tiers`,
            });
          }
          if (spendOf(saved.model, NOTHING) === undefined) {
            return refused({
              status: "failed",
              message: `no price is configured for ${saved.model}, so its spend cap cannot be enforced`,
            });
          }
          const call = Effect.fnUntraced(function* (held: number) {
            const { outcome, usage, open, unsent, latency_ms } = yield* timed(
              deadline,
              options.call(saved.model),
            );
            yield* usageRepository.add({
              day,
              tier: request.tier,
              model: saved.model,
              ...(yield* counted(held, saved.model, usage, open)),
            });
            yield* observe("call", saved.model, outcome, unsent, now + latency_ms);
            // Metadata only: never the state, the input or the model's output.
            yield* Effect.logInfo("inference call").pipe(
              Effect.annotateLogs({
                operation,
                tier: request.tier,
                model: saved.model,
                status: outcome.status,
                ...(outcome.status === "failed" && outcome.failure !== undefined
                  ? { failure: outcome.failure }
                  : {}),
                latency_ms,
                input_tokens: usage.input_tokens,
                output_tokens: usage.output_tokens,
                // Of the input tokens, those of the prompt cache.
                cache_read_tokens: usage.cache_read_tokens,
                cache_write_tokens: usage.cache_write_tokens,
              }),
            );
            return options.shape(outcome, {
              model: saved.model,
              latency_ms,
              // The contract's usage: tokens in and out, cached or not.
              usage: { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens },
            });
          });
          return yield* underCap(
            {
              day,
              capped: request.tier,
              model: saved.model,
              ceiling_nano_usd: spendOf(saved.model, options.ceiling(saved.model)) ?? 0,
            },
            saved.daily_spend_cap_usd,
            call,
            refused,
          );
        });

      /** The result this request got before, if any; fails when another request used its `request_id`. */
      const before = Effect.gen(function* () {
        const stored = yield* idempotency.find(operation, request.request_id);
        if (Option.isNone(stored)) return Option.none<Result>();
        if (stored.value.request_hash !== hash) return yield* reused;
        const result = yield* options.decode(stored.value.result).pipe(
          Effect.mapError(
            () =>
              new RepositoryError({
                operation: "idempotency.decode",
                message: `the stored ${operation} result for ${request.request_id} is unreadable`,
              }),
          ),
        );
        return Option.some(result);
      });

      const owned = (deadline: () => Deadline) =>
        Effect.gen(function* () {
          const repeated = yield* before;
          if (Option.isSome(repeated)) return repeated.value;
          const result = yield* fresh(deadline);
          const now = yield* Clock.currentTimeMillis;
          yield* idempotency.store({
            operation,
            request_id: request.request_id,
            request_hash: hash,
            result,
            stored_at_ms: now,
          });
          yield* idempotency.prune(now - config.idempotencyRetentionMs);
          return result;
        });

      /**
       * This request's deadline passed while the call goes on for another
       * request with this `request_id` and a later deadline.
       */
      const goesOn = options.shape(
        {
          status: "timeout",
          message: `no answer within ${request.deadline_ms} ms; the call goes on for another request with this request_id and a later deadline; repeat it to read the result once it is stored`,
        },
        { model: "", latency_ms: request.deadline_ms, usage: NOTHING },
      );

      const key = `${operation}:${request.request_id}`;

      /**
       * Joins the call for this `request_id`, or starts it when there is none:
       * synchronous, so no other request can come between the read and the
       * write. `undefined` when the call in flight is for a different request.
       */
      const join = (deadline: Deadline) => {
        const existing = inFlight.get(key);
        if (existing === undefined) {
          const shared: Shared = {
            hash,
            done: Deferred.makeUnsafe<unknown, ServiceError>(),
            deadline,
          };
          inFlight.set(key, shared);
          return { shared, start: true };
        }
        if (existing.hash !== hash) return undefined;
        if (deadline.at >= existing.deadline.at + MIN_EXTENSION_MS) existing.deadline = deadline;
        return { shared: existing, start: false };
      };

      /**
       * The call's exit, or none when this request's deadline passed first
       * and the call goes on for a request with a later deadline.
       */
      const wait = (shared: Shared, deadlineAt: number) =>
        Effect.gen(function* () {
          const left = deadlineAt - (yield* Clock.currentTimeMillis);
          const waited = yield* Deferred.await(shared.done).pipe(
            Effect.exit,
            Effect.timeoutOption(Duration.millis(Math.max(0, left))),
          );
          if (Option.isSome(waited) || shared.deadline.at > deadlineAt) return waited;
          // The call ends by this request's deadline: its own timer is ending it.
          return Option.some(yield* Effect.exit(Deferred.await(shared.done)));
        });

      const serve = (deadline: Deadline): Effect.Effect<Result, ServiceError> =>
        Effect.gen(function* () {
          const joined = join(deadline);
          if (joined === undefined) {
            // The other request may be the one that reused the id, and is not
            // refused yet: then this one's result is stored.
            const repeated = yield* before;
            return Option.isSome(repeated) ? repeated.value : yield* reused;
          }
          const { shared } = joined;
          if (joined.start) {
            // The call runs in a fiber of its own, so it does not end with the
            // request that started it.
            yield* owned(() => shared.deadline).pipe(
              Effect.onExit((exit) =>
                Effect.sync(() => {
                  if (inFlight.get(key) === shared) inFlight.delete(key);
                }).pipe(Effect.andThen(Deferred.done(shared.done, exit))),
              ),
              Effect.forkDetach,
            );
          }
          const waited = yield* wait(shared, deadline.at);
          if (Option.isNone(waited)) return goesOn;
          return (yield* waited.value) as Result;
        });

      return Effect.gen(function* () {
        const arrived = yield* Clock.currentTimeMillis;
        return yield* serve({ at: arrived + request.deadline_ms, ms: request.deadline_ms });
      });
    };

    const shapeFailure = (
      requestId: string,
      outcome: Exclude<Outcome<unknown>, { status: "ok" }>,
    ) =>
      outcome.status === "limited"
        ? {
            status: outcome.status,
            request_id: requestId,
            reason: outcome.reason,
            reset_at_ms: outcome.reset_at_ms,
            message: outcome.message.slice(0, MESSAGE_LIMIT),
          }
        : {
            status: outcome.status,
            request_id: requestId,
            message: outcome.message.slice(0, MESSAGE_LIMIT),
            ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
          };

    const classify = Effect.fn("InferenceService.classify")(function* (request: ClassifyRequest) {
      const hash = yield* requestHash({ operation: "classify", request });
      return yield* execute({
        operation: "classify",
        request,
        hash,
        decode: Schema.decodeUnknownEffect(ClassifyResult),
        call: (model) => classifyWith(model, request),
        ceiling: (model) => backend.classifyCeiling({ model, request }),
        shape: (outcome, detail): ClassifyResult =>
          outcome.status === "ok"
            ? {
                status: "ok",
                request_id: request.request_id,
                model: detail.model,
                latency_ms: detail.latency_ms,
                usage: { ...detail.usage },
                answers: outcome.value,
              }
            : shapeFailure(request.request_id, outcome),
      });
    });

    const decide = Effect.fn("InferenceService.decide")(function* (request: DecideRequest) {
      const check = outputChecker(request.output_schema);
      if (check === undefined) {
        return yield* new BadRequestError({ message: "output_schema is not a usable JSON Schema" });
      }
      const hash = yield* requestHash({ operation: "decide", request });
      return yield* execute({
        operation: "decide",
        request,
        hash,
        decode: Schema.decodeUnknownEffect(DecideResult),
        call: (model) => decideWith(model, request, check, 1),
        ceiling: (model) => {
          const first = backend.decideCeiling({ model, request });
          // The repair sends the request again, with the reply to correct, which
          // has at most the first call's output tokens, and what was wrong with it.
          const repair = backend.decideCeiling({ model, request, repair: LONGEST_REPAIR });
          return {
            input_tokens: first.input_tokens + first.output_tokens + repair.input_tokens,
            output_tokens: first.output_tokens + repair.output_tokens,
          };
        },
        shape: (outcome, detail): DecideResult =>
          outcome.status === "ok"
            ? {
                status: "ok",
                request_id: request.request_id,
                model: detail.model,
                latency_ms: detail.latency_ms,
                usage: { ...detail.usage },
                output: outcome.value as Schema.Json,
              }
            : shapeFailure(request.request_id, outcome),
      });
    });

    const probe = Effect.fn("InferenceService.probe")(function* (request: ProbeRequest) {
      if (isMovingAlias(request.model)) {
        return yield* new BadRequestError({
          message: `${request.model} is a moving alias; name an exact model`,
        });
      }
      const { model, operation } = request;
      const ceiling = spendOf(
        model,
        operation === "classify"
          ? backend.classifyCeiling({ model, request: PROBE_CLASSIFY })
          : backend.decideCeiling({ model, request: PROBE_DECIDE }),
      );
      if (ceiling === undefined) {
        return yield* new BadRequestError({
          message: `no price is configured for ${model}, so the cost of its probe cannot be counted`,
        });
      }
      const check = outputChecker(PROBE_DECIDE.output_schema);
      if (check === undefined) return yield* Effect.die("the probe schema is not usable");
      const run: (usage: Meter) => Effect.Effect<Outcome<unknown>, ReplayMiss> =
        operation === "classify"
          ? classifyWith(model, PROBE_CLASSIFY)
          : decideWith(model, PROBE_DECIDE, check, 0);
      const now = yield* Clock.currentTimeMillis;
      const day = dayOf(now);
      const ms = PROBE_DEADLINE_MS[operation];
      const deadline: Deadline = { at: now + ms, ms };
      const call = Effect.fnUntraced(function* (held: number) {
        const { outcome, usage, open, unsent, latency_ms } = yield* timed(() => deadline, run);
        yield* usageRepository.addProbe({
          day,
          model,
          ...(yield* counted(held, model, usage, open)),
        });
        return { outcome, unsent, latency_ms };
      });
      const { outcome, unsent, latency_ms } = yield* underCap(
        { day, capped: "probes", model, ceiling_nano_usd: ceiling },
        PROBE_DAILY_SPEND_CAP_USD,
        call,
        (refused) => ({ outcome: refused, unsent: "call" as const, latency_ms: 0 }),
      );
      const probed_at_ms = yield* Clock.currentTimeMillis;
      yield* observe("probe", model, outcome, unsent, probed_at_ms);
      return {
        status: outcome.status,
        operation,
        model,
        latency_ms,
        probed_at_ms,
        message: outcome.status === "ok" ? "ok" : outcome.message.slice(0, MESSAGE_LIMIT),
        ...(outcome.status === "failed" && outcome.failure !== undefined
          ? { failure: outcome.failure }
          : {}),
      } satisfies ProbeResult;
    });

    const getTiers = Effect.gen(function* () {
      const mapping = yield* tiersRepository.read;
      // The variable is the operator's statement; `providers` is what calls showed.
      const credentials = {
        anthropic_key_present: config.anthropicKeyInGateway,
        providers: yield* observations.providers,
      };
      const detached_calls = yield* observations.detachedCalls;
      if (Option.isSome(mapping)) {
        return {
          tiers: mapping.value.tiers,
          credentials,
          detached_calls,
          updated_at_ms: mapping.value.updated_at_ms,
        } satisfies TierMapping;
      }
      // Nothing saved yet: show the shipped proposals. `last_probe: null` and
      // `updated_at_ms: null` mark them as unprobed, and no call resolves them.
      const proposed = (tier: Tier) => {
        const setting = config.proposedTiers[tier];
        return setting === null ? null : { ...setting, last_probe: null };
      };
      return {
        tiers: {
          "stavka/sergeant": proposed("stavka/sergeant"),
          "stavka/commander": proposed("stavka/commander"),
          "stavka/heavy": proposed("stavka/heavy"),
        },
        credentials,
        detached_calls,
        updated_at_ms: null,
      } satisfies TierMapping;
    });

    /**
     * Replaces the mapping. A model is saved for a tier only after a probe of
     * that exact model succeeds, so a tier whose model differs from the saved
     * one is probed, and one failed probe saves nothing. A tier that keeps its
     * model keeps the probe that allowed it: its cap changes without a model
     * call, and a tier set to `null` is unmapped without one. The owner can
     * therefore lower a cap or close a tier while a provider is failing.
     */
    const putTiers = Effect.fn("InferenceService.putTiers")(function* (settings: TierSave) {
      const current = Option.getOrNull(yield* tiersRepository.read);
      // The sender built its settings from a mapping it read. If that is no
      // longer the saved one, its other tiers are the old ones.
      const expected = settings.expected_updated_at_ms;
      if (expected !== undefined && expected !== (current?.updated_at_ms ?? null)) {
        return yield* new MappingChangedError({ updated_at_ms: current?.updated_at_ms ?? null });
      }
      const tiers: Record<Tier, SavedTier | null> = {
        "stavka/sergeant": null,
        "stavka/commander": null,
        "stavka/heavy": null,
      };
      const wanted: Array<{
        readonly tier: Tier;
        readonly setting: NonNullable<TierSettings[Tier]>;
      }> = [];
      for (const tier of TIERS) {
        const setting = settings[tier];
        if (setting === null) continue;
        const saved = current?.tiers[tier] ?? null;
        if (saved !== null && saved.model === setting.model) {
          tiers[tier] = { ...setting, last_probe: saved.last_probe };
        } else {
          wanted.push({ tier, setting });
        }
      }
      for (const { tier, setting } of wanted) {
        if (isMovingAlias(setting.model)) {
          return yield* new BadRequestError({
            message: `${tier}: ${setting.model} is a moving alias; name an exact model`,
          });
        }
        if (config.prices[setting.model] === undefined) {
          return yield* new BadRequestError({
            message: `${tier}: no price is configured for ${setting.model}, so its spend cap cannot be enforced`,
          });
        }
      }
      const probes = yield* Effect.forEach(
        wanted,
        ({ tier, setting }) =>
          probe({ operation: TIER_OPERATION[tier], model: setting.model }).pipe(
            Effect.map((result) => ({ tier, setting, result })),
          ),
        { concurrency: 3 },
      );
      const rejected = probes.filter((entry) => entry.result.status !== "ok");
      if (rejected.length > 0) {
        return yield* new ProbeRejectedError({ probes: rejected.map((entry) => entry.result) });
      }
      // The probes took time. A save that finished meanwhile stays: this one
      // was built from the mapping before it and would undo it, caps included.
      const latest = Option.getOrNull(yield* tiersRepository.read);
      if ((latest?.updated_at_ms ?? null) !== (current?.updated_at_ms ?? null)) {
        return yield* new BadRequestError({
          message:
            "the mapping was saved by another request while this one was probing its models; " +
            "nothing of this one was saved. Read the mapping and save again",
        });
      }
      for (const { tier, setting, result } of probes) {
        tiers[tier] = { ...setting, last_probe: result };
      }
      yield* tiersRepository.replace({ tiers, updated_at_ms: yield* Clock.currentTimeMillis });
      return yield* getTiers;
    });

    const usage = Effect.fn("InferenceService.usage")(function* (range: {
      readonly from: string | undefined;
      readonly to: string | undefined;
    }) {
      if (range.from !== undefined && range.to !== undefined && range.from > range.to) {
        return yield* new BadRequestError({ message: "`from` is after `to`" });
      }
      const inUsd = <Row extends { readonly spend_nano_usd: number }>({
        spend_nano_usd,
        ...row
      }: Row) => ({ ...row, spend_usd: spend_nano_usd / NANO_USD });
      return {
        rows: (yield* usageRepository.report(range)).map(inUsd),
        probes: (yield* usageRepository.reportProbes(range)).map(inUsd),
        lost: inUsd(yield* usageRepository.lost(range)),
      } satisfies UsageReport;
    });

    return { classify, decide, probe, getTiers, putTiers, usage };
  }),
);
