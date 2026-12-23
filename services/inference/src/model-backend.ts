import type {
  Answer,
  ClassifyRequest,
  DecideRequest,
  FailureKind,
  Usage,
} from "@stavka/inference-api";
import { Context, Data, type Effect } from "effect";

/** One classify call to an exact model. The backend never resolves a tier. */
export interface ClassifyCall {
  readonly model: string;
  readonly request: ClassifyRequest;
}

/** The most characters of a repair's `problems` that are sent: the first few correct a reply. */
export const REPAIR_PROBLEMS_LIMIT = 2_000;

/**
 * One decide call to an exact model. `repair` is set on the single repair
 * attempt and carries the output that failed and why.
 */
export interface DecideCall {
  readonly model: string;
  readonly request: DecideRequest;
  readonly repair?: {
    readonly previous: string;
    readonly problems: ReadonlyArray<string>;
  };
}

/**
 * What a reply was billed for. `input_tokens` counts every input token; the
 * two cache counts say how many of them were read from the provider's prompt
 * cache or written to it, which have prices of their own.
 */
export interface Billed extends Usage {
  readonly cache_read_tokens?: number;
  readonly cache_write_tokens?: number;
}

export interface ClassifyOutput {
  readonly answers: Readonly<Record<string, Answer>>;
  readonly usage: Billed;
}

export interface DecideOutput {
  /** The model's text, expected to be one JSON value. The service parses it. */
  readonly text: string;
  readonly usage: Billed;
}

/** Rate limit or exhausted allowance reported by the backend: `limited`. */
export class BackendLimited extends Data.TaggedError("BackendLimited")<{
  readonly reason: "rate_limit" | "usage";
  readonly reset_at_ms: number | null;
  readonly message: string;
}> {}

/** The provider key was rejected or is missing: `unauthenticated`. */
export class BackendUnauthenticated extends Data.TaggedError("BackendUnauthenticated")<{
  readonly message: string;
}> {}

/** The backend gave up on its own clock: `timeout`. */
export class BackendTimeout extends Data.TaggedError("BackendTimeout")<{
  readonly message: string;
}> {}

/**
 * The backend answered, but not in the shape the operation requires: `invalid`.
 * `final` marks an answer that asking again is not expected to change (the
 * model refused the request), so a decision is not repaired after it.
 */
export class BackendInvalid extends Data.TaggedError("BackendInvalid")<{
  readonly message: string;
  readonly usage: Billed;
  readonly final?: true;
}> {}

/**
 * Provider or platform error: `failed`. `failure` names the few causes the
 * backend can tell apart. `sent: false` marks a call that never left the
 * service, which therefore says nothing about the provider. `answered: false`
 * marks one whose connection was lost before the whole answer had come: the
 * provider may charge for it.
 */
export class BackendFailed extends Data.TaggedError("BackendFailed")<{
  readonly message: string;
  readonly failure?: FailureKind;
  readonly sent?: false;
  readonly answered?: false;
  /** Set when the provider answered and charged for it. */
  readonly usage?: Billed;
}> {}

/**
 * Replay has no recording for this request. It is not a model outcome: it
 * fails the request (HTTP 500) so an evaluation cannot pass on a miss.
 */
export class ReplayMiss extends Data.TaggedError("ReplayMiss")<{
  readonly operation: "classify" | "decide";
  readonly hash: string;
}> {}

export type BackendError =
  | BackendLimited
  | BackendUnauthenticated
  | BackendTimeout
  | BackendInvalid
  | BackendFailed
  | ReplayMiss;

/**
 * The only way the service reaches a model. Both operations are one turn with
 * no tools, and both must stop when the calling fiber is interrupted. `started`
 * is called when the request is sent, which a call can wait for and end before.
 */
export interface ModelBackendShape {
  readonly classify: (
    call: ClassifyCall,
    started: () => void,
  ) => Effect.Effect<ClassifyOutput, BackendError>;
  readonly decide: (
    call: DecideCall,
    started: () => void,
  ) => Effect.Effect<DecideOutput, BackendError>;
  /** The most tokens the call can be charged with, known before it is made. */
  readonly classifyCeiling: (call: ClassifyCall) => Usage;
  readonly decideCeiling: (call: DecideCall) => Usage;
}

export class ModelBackend extends Context.Service<ModelBackend, ModelBackendShape>()(
  "stavka/inference/ModelBackend",
) {}
