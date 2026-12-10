import { Effect } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";

import { OperatorApi } from "../api";

const makeClient = HttpApiClient.make(OperatorApi, { baseUrl: window.location.origin }).pipe(
  Effect.provide(FetchHttpClient.layer),
);

/** The typed client of the operator API, derived from the contract the Worker implements. */
export type OperatorClient = Effect.Success<typeof makeClient>;

export interface Failure {
  readonly code: string;
  readonly message: string;
}

export type Outcome<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: Failure };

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
 * A declared error keeps its code and message. Anything else is the network,
 * or an Access session that expired and redirected the request to the login
 * page, which a reload fixes.
 */
export const toFailure = (error: unknown): Failure =>
  isEnvelope(error)
    ? { code: error.error.code, message: error.error.message }
    : {
        code: "REQUEST_FAILED",
        message: "The request did not complete. If this persists, reload to sign in again.",
      };

let client: Promise<OperatorClient> | undefined;

/** Run one operator API call. This is the UI's only boundary into Effect. */
export const request = <A>(
  call: (api: OperatorClient) => Effect.Effect<A, unknown>,
): Promise<Outcome<A>> => {
  client ??= Effect.runPromise(makeClient);
  return client.then((api) =>
    Effect.runPromise(
      call(api).pipe(
        Effect.match({
          onSuccess: (value): Outcome<A> => ({ ok: true, value }),
          onFailure: (error): Outcome<A> => ({ ok: false, error: toFailure(error) }),
        }),
      ),
    ),
  );
};
