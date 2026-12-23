import { Duration, Effect } from "effect";
import { HttpApiBuilder } from "effect/unstable/httpapi";

import { AppApi, errorBody, type HostError, type HostStatus } from "../api";
import {
  type AgentError,
  DEFAULT_INSTALL_WAIT_SECONDS,
  HOST_INSTALL_MARGIN,
  HOST_LIFECYCLE_TIMEOUT,
  HostAgent,
  HostUnreachable,
} from "./host-agent";

/**
 * The agent's own errors keep their status and code. "No usable answer" is a
 * 503 when this deployment has no host configured, a 504 when the host did
 * not answer in time and a 502 otherwise; it is never a crash, never a hang
 * and never an HTML error page.
 */
const refuse = (failure: AgentError | HostUnreachable): Effect.Effect<never, HostError> => {
  if (failure instanceof HostUnreachable) {
    switch (failure.reason) {
      case "HOST_NOT_CONFIGURED":
        return Effect.fail(errorBody("HOST_NOT_CONFIGURED", failure.message));
      case "HOST_UNREACHABLE":
        return Effect.fail(errorBody("HOST_UNREACHABLE", failure.message));
      case "HOST_TIMEOUT":
        return Effect.fail(errorBody("HOST_TIMEOUT", failure.message));
      case "HOST_REFUSED":
        return Effect.fail(errorBody("HOST_REFUSED", failure.message));
      case "HOST_BAD_REPLY":
        return Effect.fail(errorBody("HOST_BAD_REPLY", failure.message));
    }
  }
  switch (failure.code) {
    case "BAD_REQUEST":
      return Effect.fail(errorBody("BAD_REQUEST", failure.message));
    case "RUN_NOT_FOUND":
      return Effect.fail(errorBody("RUN_NOT_FOUND", failure.message));
    case "BUILD_NOT_FOUND":
      return Effect.fail(errorBody("BUILD_NOT_FOUND", failure.message));
    case "BUSY":
      return Effect.fail(errorBody("BUSY", failure.message));
    case "SERVER_MISSING":
      return Effect.fail(errorBody("SERVER_MISSING", failure.message));
    case "ADDON_FROM_WORKSHOP":
      return Effect.fail(errorBody("ADDON_FROM_WORKSHOP", failure.message));
    case "PODMAN_UNAVAILABLE":
      return Effect.fail(errorBody("PODMAN_UNAVAILABLE", failure.message));
    case "INTERNAL":
      return Effect.fail(errorBody("INTERNAL", failure.message));
  }
};

/**
 * The Host page's endpoints: each one is the same operation of
 * `@stavka/host-api`, called through the `HOST_AGENT` binding with the bearer
 * from the Worker's secrets. Owner-only by the group's `OwnerGate`.
 */
export const HostHandlersLive = HttpApiBuilder.group(AppApi, "host", (handlers) =>
  Effect.gen(function* () {
    const host = yield* HostAgent;
    return handlers
      .handle("status", () =>
        host
          .call((agent) => agent.server.status())
          .pipe(
            Effect.map((server): HostStatus => ({ reachable: true, server })),
            // The page polls this: an unreachable host is an answer, not a failure.
            Effect.catch((failure) =>
              failure instanceof HostUnreachable
                ? Effect.succeed<HostStatus>({
                    reachable: false,
                    reason: failure.reason,
                    message: failure.message,
                  })
                : refuse(failure),
            ),
          ),
      )
      .handle("start", () =>
        host
          .call((agent) => agent.server.start(), HOST_LIFECYCLE_TIMEOUT)
          .pipe(Effect.catch(refuse)),
      )
      .handle("stop", () =>
        host
          .call((agent) => agent.server.stop(), HOST_LIFECYCLE_TIMEOUT)
          .pipe(Effect.catch(refuse)),
      )
      .handle("restart", () =>
        host
          .call((agent) => agent.server.restart(), HOST_LIFECYCLE_TIMEOUT)
          .pipe(Effect.catch(refuse)),
      )
      .handle("installAddon", ({ payload }) =>
        host
          .call(
            (agent) => agent.server.installAddon({ payload }),
            Duration.sum(
              Duration.seconds(payload.wait_seconds ?? DEFAULT_INSTALL_WAIT_SECONDS),
              HOST_INSTALL_MARGIN,
            ),
          )
          .pipe(Effect.catch(refuse)),
      )
      .handle("startInstall", ({ payload }) =>
        host.call((agent) => agent.server.startInstall({ payload })).pipe(Effect.catch(refuse)),
      )
      .handle("installState", () =>
        host.call((agent) => agent.server.installState()).pipe(Effect.catch(refuse)),
      )
      .handle("listBuilds", () =>
        host.call((agent) => agent.builds.listBuilds()).pipe(Effect.catch(refuse)),
      )
      .handle("startCheck", ({ payload }) =>
        host.call((agent) => agent.checks.startCheck({ payload })).pipe(Effect.catch(refuse)),
      )
      .handle("listChecks", () =>
        host.call((agent) => agent.checks.listChecks()).pipe(Effect.catch(refuse)),
      )
      .handle("getCheck", ({ params }) =>
        host.call((agent) => agent.checks.getCheck({ params })).pipe(Effect.catch(refuse)),
      )
      .handle("logs", ({ query }) =>
        host.call((agent) => agent.observe.logs({ query })).pipe(Effect.catch(refuse)),
      )
      .handle("doctor", () =>
        host.call((agent) => agent.observe.doctor()).pipe(Effect.catch(refuse)),
      );
  }),
);
