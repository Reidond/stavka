import { Cause, Duration, Effect, Exit, Option } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";
import { HttpApiClient } from "effect/http-api";

import { OperatorApi } from "../api";
import { heardAt } from "./format";
import { DEPLOYMENT_DOWN, OUTAGE_NEXT, outageText } from "./outage-view";

const makeClient = HttpApiClient.make(OperatorApi, {
  baseUrl: window.location.origin,
  transformClient: HttpClient.tap((response) =>
    Effect.sync(() => heardAt(response.headers["date"])),
  ),
}).pipe(Effect.provide(FetchHttpClient.layer));

/** The typed client of the operator API, derived from the contract the Worker implements. */
export type OperatorClient = Effect.Success<typeof makeClient>;

export interface Failure {
  readonly code: string;
  readonly message: string;
  /** What is known to have happened, when it is less than the failed call's own title would say. */
  readonly title?: string;
}

export type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: Failure };

/**
 * The network, or an Access session that expired and redirected the request
 * to the login page, which a reload fixes.
 */
export const BROKEN: Failure = {
  code: "REQUEST_FAILED",
  message: "The request did not complete. If this persists, reload to sign in again.",
};

/** A read that did not answer in time; its fetch was aborted. */
export const TIMED_OUT: Failure = {
  code: "REQUEST_TIMEOUT",
  message: "No answer in time; the request was cancelled.",
};

/** A request the page itself cancelled, to start a fresh one. */
export const ABORTED: Failure = { code: "ABORTED", message: "The request was cancelled." };

const isEnvelope = (error: unknown): error is { readonly error: Failure } =>
  typeof error === "object" &&
  error !== null &&
  "error" in error &&
  typeof error.error === "object" &&
  error.error !== null &&
  "code" in error.error &&
  typeof error.error.code === "string" &&
  "message" in error.error &&
  typeof error.error.message === "string";

/**
 * A declared error keeps its code and message. Anything else is Cloudflare in
 * the deployment's place, the network or Access.
 */
export const toFailure = (error: unknown): Failure => {
  if (isEnvelope(error)) return { code: error.error.code, message: error.error.message };
  const status = HttpClientError.isHttpClientError(error) ? error.response?.status : undefined;
  const outage = status === undefined ? null : outageText(status);
  return outage === null ? BROKEN : { code: DEPLOYMENT_DOWN, message: `${outage} ${OUTAGE_NEXT}` };
};

export interface RequestOptions {
  /** Give up after this long: the fetch is aborted and the outcome is `REQUEST_TIMEOUT`. */
  readonly timeoutMs?: number;
  /** Cancels the call and its fetch; the outcome is `ABORTED`. */
  readonly signal?: AbortSignal;
}

let client: Promise<OperatorClient> | undefined;

/**
 * Run one operator API call. This is the UI's only boundary into Effect. The
 * promise always resolves, whatever happens to the call: a declared error, a
 * network failure, a timeout, a cancellation or a defect is an outcome, so a
 * caller that schedules its next read from it is never left waiting.
 */
export const request = <A>(
  call: (api: OperatorClient) => Effect.Effect<A, unknown>,
  options: RequestOptions = {},
): Promise<Outcome<A>> => {
  client ??= Effect.runPromise(makeClient);
  const { timeoutMs, signal } = options;
  return client
    .then((api) => {
      const outcome = call(api).pipe(
        Effect.match({
          onSuccess: (value): Outcome<A> => ({ ok: true, value }),
          onFailure: (error): Outcome<A> => ({ ok: false, error: toFailure(error) }),
        }),
      );
      // Interrupting the call when the time is up aborts its fetch.
      const bounded =
        timeoutMs === undefined
          ? outcome
          : outcome.pipe(
              Effect.timeoutOption(Duration.millis(timeoutMs)),
              Effect.map(Option.getOrElse((): Outcome<A> => ({ ok: false, error: TIMED_OUT }))),
            );
      return Effect.runPromiseExit(bounded, signal === undefined ? undefined : { signal });
    })
    .then(
      (exit): Outcome<A> =>
        Exit.isSuccess(exit)
          ? exit.value
          : { ok: false, error: Cause.hasInterruptsOnly(exit.cause) ? ABORTED : BROKEN },
      (): Outcome<A> => ({ ok: false, error: BROKEN }),
    );
};
