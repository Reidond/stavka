import {
  type ClassifyRequest,
  type ClassifyResult,
  type DecideRequest,
  type DecideResult,
  InferenceApi,
  type ReplayCase,
  type ReplayRequest,
  requestHash,
} from "@stavka/inference-api";
import { Context, Data, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";

/**
 * The inference service as the Commander uses it. Neither call fails: a model
 * outcome is a `status` in the result, and a transport or contract error is
 * reported as `failed`, so the caller has one thing to branch on.
 */
export class Inference extends Context.Service<
  Inference,
  {
    readonly classify: (request: ClassifyRequest) => Effect.Effect<ClassifyResult>;
    readonly decide: (request: DecideRequest) => Effect.Effect<DecideResult>;
  }
>()("@stavka/commander/Inference") {}

/**
 * Whether inference refused the request itself, before calling any provider:
 * the tier's daily spend cap was reached, the tier has no saved model, the
 * saved model has no price to hold a cap against, or the service's timer did
 * not send the call in time (`failure: "not_started"`). Such a request used no
 * model and is not charged to a grant's request budget.
 *
 * The spend cap and the call that was not started are typed in the contract.
 * The other two are `failed` results the contract tells apart only by their
 * message, so they are recognised by the service's own wording
 * (`services/inference/src/inference-service.ts`); if that wording changes
 * they are charged like any other failure, which errs towards spending the
 * budget, never towards exceeding it.
 */
export const refusedBeforeProvider = (result: ClassifyResult | DecideResult): boolean => {
  if (result.status === "limited") return result.reason === "spend_cap";
  if (result.status !== "failed") return false;
  if (result.failure === "not_started") return true;
  return (
    /^tier \S+ has no saved model\b/.test(result.message) ||
    /^no price is configured for \S+/.test(result.message)
  );
};

/** The part of a service binding this layer needs. */
export interface InferenceBinding {
  readonly fetch: (input: Request | string | URL, init?: RequestInit) => Promise<Response>;
}

const failed = (requestId: string, cause: unknown) => ({
  status: "failed" as const,
  request_id: requestId,
  message: `inference call failed: ${cause instanceof Error ? cause.message : String(cause)}`.slice(
    0,
    400,
  ),
});

/** `HttpApiClient` over the `INFERENCE` service binding. */
export const layerBinding = (binding: InferenceBinding) =>
  Layer.effect(
    Inference,
    Effect.gen(function* () {
      const client = yield* HttpApiClient.make(InferenceApi, {
        baseUrl: "https://inference.internal",
      });
      return {
        classify: (request: ClassifyRequest) =>
          client.inference
            .classify({ payload: request })
            .pipe(Effect.catchCause((cause) => Effect.succeed(failed(request.request_id, cause)))),
        decide: (request: DecideRequest) =>
          client.inference
            .decide({ payload: request })
            .pipe(Effect.catchCause((cause) => Effect.succeed(failed(request.request_id, cause)))),
      };
    }),
  ).pipe(
    Layer.provide(FetchHttpClient.layer),
    Layer.provide(
      Layer.succeed(FetchHttpClient.Fetch, ((input, init) =>
        binding.fetch(input as Request, init)) as typeof globalThis.fetch),
    ),
  );

// --- replay -----------------------------------------------------------------

/** A request with no recording. Replay never falls through to a provider. */
export class ReplayMiss extends Data.TaggedError("ReplayMiss")<{
  readonly operation: "classify" | "decide";
  readonly hash: string;
  readonly request_id: string;
}> {}

export interface ReplayJournal {
  /** Every request made, in order, with its canonical hash. */
  readonly requests: Array<{ readonly entry: ReplayRequest; readonly hash: string }>;
  readonly misses: Array<ReplayMiss>;
}

export const newReplayJournal = (): ReplayJournal => ({ requests: [], misses: [] });

/**
 * Answers from recorded results by canonical request hash. A miss is recorded
 * in the journal and dies: nothing here can reach a provider.
 */
export const layerReplay = (replayCase: ReplayCase, journal: ReplayJournal) => {
  const answer = (entry: ReplayRequest) =>
    Effect.gen(function* () {
      const hash = yield* requestHash(entry);
      journal.requests.push({ entry, hash });
      const recording = replayCase.recordings[hash];
      if (recording === undefined || recording.operation !== entry.operation) {
        const miss = new ReplayMiss({
          operation: entry.operation,
          hash,
          request_id: entry.request.request_id,
        });
        journal.misses.push(miss);
        return yield* Effect.die(miss);
      }
      return { ...recording.result, request_id: entry.request.request_id };
    });
  return Layer.succeed(Inference, {
    classify: (request) =>
      answer({ operation: "classify", request }) as Effect.Effect<ClassifyResult>,
    decide: (request) => answer({ operation: "decide", request }) as Effect.Effect<DecideResult>,
  });
};

/** What a scripted model returns: a result without its `request_id`. */
export type Scripted<Result> = Result extends unknown ? Omit<Result, "request_id"> : never;

export interface Script {
  readonly classify: (request: ClassifyRequest) => Scripted<ClassifyResult>;
  readonly decide: (request: DecideRequest) => Scripted<DecideResult>;
}

/**
 * A model written as a function, for tests and for building replay cases.
 * Every exchange is written to `recordings` under its request hash, which is
 * exactly what `layerReplay` reads back.
 */
export const layerScripted = (
  script: Script,
  journal: ReplayJournal,
  recordings: Record<string, ReplayCase["recordings"][string]>,
) =>
  Layer.succeed(Inference, {
    classify: (request) =>
      Effect.gen(function* () {
        const entry: ReplayRequest = { operation: "classify", request };
        const hash = yield* requestHash(entry);
        const result = { ...script.classify(request), request_id: request.request_id };
        journal.requests.push({ entry, hash });
        recordings[hash] = { operation: "classify", result: result as ClassifyResult };
        return result as ClassifyResult;
      }),
    decide: (request) =>
      Effect.gen(function* () {
        const entry: ReplayRequest = { operation: "decide", request };
        const hash = yield* requestHash(entry);
        const result = { ...script.decide(request), request_id: request.request_id };
        journal.requests.push({ entry, hash });
        recordings[hash] = { operation: "decide", result: result as DecideResult };
        return result as DecideResult;
      }),
  });
