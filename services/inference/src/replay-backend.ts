import {
  type ClassifyResult,
  type DecideResult,
  type ReplayCase,
  requestHash,
} from "@stavka/inference-api";
import { Effect, Layer } from "effect";

import {
  type BackendError,
  BackendFailed,
  BackendInvalid,
  BackendLimited,
  BackendTimeout,
  BackendUnauthenticated,
  ModelBackend,
  ReplayMiss,
} from "./model-backend";

const NO_USAGE = { input_tokens: 0, output_tokens: 0 } as const;

/** The backend outcome that leads the service back to a recorded non-ok result. */
const recordedFailure = (
  result: Exclude<ClassifyResult | DecideResult, { readonly status: "ok" }>,
): BackendError => {
  switch (result.status) {
    case "limited":
      return new BackendLimited({
        reason: result.reason === "rate_limit" ? "rate_limit" : "usage",
        reset_at_ms: result.reset_at_ms,
        message: result.message,
      });
    case "unauthenticated":
      return new BackendUnauthenticated({ message: result.message });
    case "timeout":
      return new BackendTimeout({ message: result.message });
    case "invalid":
      return new BackendInvalid({ message: result.message, usage: NO_USAGE });
    case "failed":
      return new BackendFailed({ message: result.message });
  }
};

/**
 * Answers only from recordings, keyed by the contract's `requestHash`. It has
 * no path to a provider: a request without a recording fails with `ReplayMiss`.
 * The repair attempt of a decision hashes like its first attempt, so a
 * recorded `invalid` stays `invalid`.
 */
export const replayBackendLayer = (cases: ReadonlyArray<ReplayCase>): Layer.Layer<ModelBackend> => {
  const recordings = new Map(cases.flatMap((entry) => Object.entries(entry.recordings)));
  return Layer.succeed(ModelBackend, {
    classify: Effect.fn("Replay.classify")(function* (call) {
      const hash = yield* requestHash({ operation: "classify", request: call.request });
      const recording = recordings.get(hash);
      if (recording === undefined || recording.operation !== "classify") {
        return yield* new ReplayMiss({ operation: "classify", hash });
      }
      const { result } = recording;
      if (result.status !== "ok") return yield* recordedFailure(result);
      return { answers: result.answers, usage: result.usage };
    }),
    decide: Effect.fn("Replay.decide")(function* (call) {
      const hash = yield* requestHash({ operation: "decide", request: call.request });
      const recording = recordings.get(hash);
      if (recording === undefined || recording.operation !== "decide") {
        return yield* new ReplayMiss({ operation: "decide", hash });
      }
      const { result } = recording;
      if (result.status !== "ok") return yield* recordedFailure(result);
      return { text: JSON.stringify(result.output), usage: result.usage };
    }),
    // A recording costs nothing.
    classifyCeiling: () => NO_USAGE,
    decideCeiling: () => NO_USAGE,
  });
};
