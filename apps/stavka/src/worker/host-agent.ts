import { HostApi } from "@stavka/host-api";
import { Context, Data, Duration, Effect, Layer, Option, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";

import type { HostUnreachableReason } from "../api";
import { Settings } from "./settings";
import { Bindings, describeFailure, type HostAgentBinding } from "./upstream";

/**
 * The binding routes by the VPC service, not by the URL: this host is only
 * the `Host` header the agent sees.
 */
export const HOST_AGENT_ORIGIN = "http://host-agent";

/** No usable answer from the host agent. The Host page shows this as a state. */
export class HostUnreachable extends Data.TaggedError("HostUnreachable")<{
  readonly reason: HostUnreachableReason;
  readonly message: string;
}> {}

/** One of the agent's own contract errors, to be passed through with its status. */
export interface AgentError {
  readonly code:
    | "BAD_REQUEST"
    | "RUN_NOT_FOUND"
    | "BUILD_NOT_FOUND"
    | "BUSY"
    | "SERVER_MISSING"
    | "PODMAN_UNAVAILABLE"
    | "INTERNAL";
  readonly message: string;
}

const agentCodes: ReadonlySet<string> = new Set<AgentError["code"]>([
  "BAD_REQUEST",
  "RUN_NOT_FOUND",
  "BUILD_NOT_FOUND",
  "BUSY",
  "SERVER_MISSING",
  "PODMAN_UNAVAILABLE",
  "INTERNAL",
]);

const isAgentError = (error: { readonly code: string }): error is AgentError =>
  agentCodes.has(error.code);

const makeHostClient = (binding: HostAgentBinding, bearer: Redacted.Redacted<string>) =>
  HttpApiClient.make(HostApi, {
    baseUrl: HOST_AGENT_ORIGIN,
    transformClient: (client) =>
      HttpClient.transform(
        HttpClient.mapRequest(client, HttpClientRequest.bearerToken(bearer)),
        (effect) =>
          Effect.provideService(effect, FetchHttpClient.Fetch, (input, init) =>
            input instanceof Request ? binding.fetch(input) : binding.fetch(input.toString(), init),
          ),
      ),
  });

export type HostClient = Effect.Success<ReturnType<typeof makeHostClient>>;

const unreachable = (reason: HostUnreachableReason, message: string) =>
  new HostUnreachable({ reason, message });

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && key in value
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;

/** The HTTP status of a reply the client could not decode, if there was a reply. */
const statusOf = (error: unknown): number | undefined => {
  const status = field(field(field(error, "reason"), "response"), "status");
  return typeof status === "number" ? status : undefined;
};

/**
 * Sort a failed call into "the agent answered with one of its errors" and "no
 * usable answer". The binding has not carried a request yet, so everything
 * that is not plainly the agent's own answer is treated as the host being
 * unreachable rather than as a defect of the app.
 */
export const classifyHostFailure = (error: unknown): AgentError | HostUnreachable => {
  if (error instanceof HostUnreachable) return error;
  const code = field(error, "code");
  const message = field(error, "message");
  if (typeof code === "string" && typeof message === "string") {
    if (code === "UNAUTHORIZED") {
      return unreachable(
        "HOST_REFUSED",
        "The host agent refused the app's bearer; HOST_AGENT_BEARER does not match the host's",
      );
    }
    const known = { code, message };
    if (isAgentError(known)) return known;
  }
  const status = statusOf(error);
  if (status === 401) {
    return unreachable(
      "HOST_REFUSED",
      "The host agent refused the app's bearer; HOST_AGENT_BEARER does not match the host's",
    );
  }
  if (field(field(error, "reason"), "_tag") === "TransportError") {
    return unreachable(
      "HOST_UNREACHABLE",
      "The tunnel to the game host did not carry the request; the tunnel or the host agent is down",
    );
  }
  if (status !== undefined && status >= 500) {
    return unreachable(
      "HOST_UNREACHABLE",
      `Something in front of the host agent answered HTTP ${status}; the tunnel or the host agent is down`,
    );
  }
  return unreachable("HOST_BAD_REPLY", "The host agent answered outside its contract");
};

/** How long the app waits for the agent before calling the host unreachable. */
export const HOST_READ_TIMEOUT = Duration.seconds(15);
/** Stop waits for the game to exit and restart does both, so these get longer. */
export const HOST_LIFECYCLE_TIMEOUT = Duration.seconds(120);
/** The agent's own default wait for the bridge after an install, in seconds. */
export const DEFAULT_INSTALL_WAIT_SECONDS = 90;
/** Added to the install's wait: the stop, the copy and the start around it. */
export const HOST_INSTALL_MARGIN = Duration.seconds(60);

export interface HostAgentService {
  /**
   * Run one call of the host agent's contract. Fails with the agent's own
   * error, or with `HostUnreachable`: a missing binding or bearer, a thrown
   * `fetch`, no answer within `timeout` (the request is then aborted), a 401,
   * or an answer outside the contract.
   */
  readonly call: <A>(
    run: (client: HostClient) => Effect.Effect<A, unknown>,
    timeout?: Duration.Duration,
  ) => Effect.Effect<A, AgentError | HostUnreachable>;
}

/** The host agent, called through the `HOST_AGENT` binding with its own contract. */
export class HostAgent extends Context.Service<HostAgent, HostAgentService>()(
  "stavka/app/HostAgent",
) {}

export const HostAgentLive = Layer.effect(
  HostAgent,
  Effect.gen(function* () {
    const bindings = yield* Bindings;
    const settings = yield* Settings;
    // Built once. A deployment without the binding or the secret keeps the
    // reason, and every call answers with it instead of failing the Worker.
    const client = yield* Effect.gen(function* () {
      const binding = bindings.HOST_AGENT;
      if (binding === undefined || typeof binding.fetch !== "function") {
        return yield* unreachable(
          "HOST_NOT_CONFIGURED",
          "The HOST_AGENT binding is not part of this deployment",
        );
      }
      const current = yield* settings.get.pipe(
        Effect.mapError(() =>
          unreachable("HOST_NOT_CONFIGURED", "The app's configuration is incomplete"),
        ),
      );
      // A secret piped from a file often ends in a newline; the agent trims its copy too.
      const bearer = Option.map(current.hostAgentBearer, (secret) => Redacted.value(secret).trim());
      if (Option.isNone(bearer) || bearer.value === "") {
        return yield* unreachable(
          "HOST_NOT_CONFIGURED",
          "The HOST_AGENT_BEARER secret is not set on this deployment",
        );
      }
      return yield* makeHostClient(binding, Redacted.make(bearer.value));
    }).pipe(Effect.result);

    const call: HostAgentService["call"] = (run, timeout = HOST_READ_TIMEOUT) =>
      Effect.fromResult(client).pipe(
        Effect.flatMap((ready) =>
          run(ready).pipe(
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  unreachable(
                    "HOST_TIMEOUT",
                    `The host agent did not answer within ${Duration.toSeconds(timeout)} s; the app stopped waiting`,
                  ),
                ),
            }),
          ),
        ),
        Effect.catch((error): Effect.Effect<never, AgentError | HostUnreachable> => {
          const failure = classifyHostFailure(error);
          if (!(failure instanceof HostUnreachable) || failure.reason === "HOST_NOT_CONFIGURED") {
            return Effect.fail(failure);
          }
          // The kind of failure goes to the log; never the request or its headers.
          return Effect.logWarning(
            `host agent call failed: ${failure.reason} (${describeFailure(error)})`,
          ).pipe(Effect.andThen(Effect.fail(failure)));
        }),
      );
    return { call };
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
