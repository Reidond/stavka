import {
  HostApi,
  type InstallAddonRequest,
  type InstallAddonResult,
  type InstallState,
} from "@stavka/host-api";
import { Context, Data, Duration, Effect, Layer, Option, type Redacted, Schedule } from "effect";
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
    | "ADDON_FROM_WORKSHOP"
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
  "ADDON_FROM_WORKSHOP",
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
/** Between two reads of an install that is waited for. */
const INSTALL_POLL = Duration.seconds(2);
/** How often a read is tried again while an install is waited for. */
const INSTALL_READ_RETRIES = 5;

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

/**
 * Install a build and answer when the install has ended. The app sets no limit
 * of its own: how long an install takes depends on the host's settings, which
 * only the agent knows, and the agent ends every install. So it is started and
 * its record is read until then, and no request to the host is a long one.
 */
export const installAndWait = (
  host: HostAgentService,
  payload: InstallAddonRequest,
): Effect.Effect<InstallAddonResult, AgentError | HostUnreachable> =>
  Effect.gen(function* () {
    const started = yield* host.call((agent) => agent.server.startInstall({ payload }));
    /** One lost answer says nothing about the install, which goes on without the app. */
    const read = <A>(run: (client: HostClient) => Effect.Effect<A, unknown>) =>
      host.call(run).pipe(
        Effect.retry({
          while: (failure) => failure instanceof HostUnreachable,
          times: INSTALL_READ_RETRIES,
          schedule: Schedule.spaced(INSTALL_POLL),
        }),
        Effect.mapError((failure) =>
          failure instanceof HostUnreachable
            ? unreachable(
                failure.reason,
                `The install of build ${started.build} was started, but the app cannot read how it goes: ${failure.message}`,
              )
            : failure,
        ),
      );
    let install: InstallState = started;
    while (install.status === "running") {
      yield* Effect.sleep(INSTALL_POLL);
      const { install: recorded } = yield* read((agent) => agent.server.installState());
      if (recorded === null || recorded.started_at_ms !== started.started_at_ms) {
        return yield* Effect.fail<AgentError>({
          code: "BUSY",
          message: `The install of build ${started.build} ended, and another one has begun before the app read how; read the server status`,
        });
      }
      install = recorded;
    }
    const server = yield* read((agent) => agent.server.status());
    return {
      build: install.build,
      status: install.status,
      waited_ms: install.waited_ms ?? 0,
      server,
      message: install.message,
    };
  });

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
      if (Option.isNone(current.hostAgentBearer)) {
        return yield* unreachable(
          "HOST_NOT_CONFIGURED",
          "The HOST_AGENT_BEARER secret is not set on this deployment",
        );
      }
      return yield* makeHostClient(binding, current.hostAgentBearer.value);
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
