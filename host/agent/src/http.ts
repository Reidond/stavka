import { HostAgentRefusedRequest, HostApi } from "@stavka/host-api";
import { Effect, Fiber, Layer } from "effect";
import { HttpApiBuilder, HttpApiMiddleware } from "effect/unstable/httpapi";

import {
  type AddonFromWorkshop,
  type BadInput,
  type BuildNotFound,
  type Busy,
  Host,
  type RunNotFound,
  type ServerMissing,
} from "./host";
import type { PodmanFailed, PodmanUnavailable } from "./podman";
import type { StoreError } from "./store";

/** One wire error per operation error. Internals never reach the caller's message. */
const wire = {
  Busy: (error: Busy) => ({ code: "BUSY" as const, message: error.message }),
  ServerMissing: (error: ServerMissing) => ({
    code: "SERVER_MISSING" as const,
    message: error.message,
  }),
  AddonFromWorkshop: (error: AddonFromWorkshop) => ({
    code: "ADDON_FROM_WORKSHOP" as const,
    message: error.message,
  }),
  RunNotFound: (error: RunNotFound) => ({ code: "RUN_NOT_FOUND" as const, message: error.message }),
  BuildNotFound: (error: BuildNotFound) => ({
    code: "BUILD_NOT_FOUND" as const,
    message: error.message,
  }),
  BadInput: (error: BadInput) => ({ code: "BAD_REQUEST" as const, message: error.message }),
  PodmanUnavailable: (_error: PodmanUnavailable) => ({
    code: "PODMAN_UNAVAILABLE" as const,
    message: "the agent cannot reach the Podman API socket",
  }),
  PodmanFailed: (error: PodmanFailed) => ({
    code: "INTERNAL" as const,
    message: `Podman answered ${error.status}`,
  }),
  StoreError: (_error: StoreError) => ({
    code: "INTERNAL" as const,
    message: "the agent could not read or write its data directory",
  }),
};

type Tag = keyof typeof wire;
type Wire<E extends { readonly _tag: Tag }> = ReturnType<(typeof wire)[E["_tag"]]>;

const respond = <A, E extends { readonly _tag: Tag }, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, Wire<E>, R> =>
  effect.pipe(
    Effect.tapError((error) => Effect.logWarning("operation failed", error)),
    Effect.mapError((error) =>
      (wire[error._tag] as (error: { readonly _tag: Tag }) => Wire<E>)(error),
    ),
  );

const use = <A, E extends { readonly _tag: Tag }>(
  select: (host: Host["Service"]) => Effect.Effect<A, E>,
) =>
  respond(
    Effect.gen(function* () {
      return yield* select(yield* Host);
    }),
  );

const ServerHandlers = HttpApiBuilder.group(HostApi, "server", (handlers) =>
  handlers
    .handle("status", () => use((host) => host.status))
    .handle("start", () => use((host) => host.start))
    .handle("stop", () => use((host) => host.stop))
    .handle("restart", () => use((host) => host.restart))
    .handle("installAddon", ({ payload }) =>
      // A caller that gives up ends its own wait, not the install, which may have to go back.
      use((host) => host.installAddon(payload).pipe(Effect.forkDetach, Effect.flatMap(Fiber.join))),
    )
    .handle("startInstall", ({ payload }) => use((host) => host.startInstall(payload)))
    .handle("installState", () => use((host) => host.installState)),
);

const BuildsHandlers = HttpApiBuilder.group(HostApi, "builds", (handlers) =>
  handlers.handle("listBuilds", () => use((host) => host.listBuilds)),
);

const ChecksHandlers = HttpApiBuilder.group(HostApi, "checks", (handlers) =>
  handlers
    .handle("startCheck", ({ payload }) => use((host) => host.startCheck(payload)))
    .handle("listChecks", () => use((host) => Effect.map(host.listChecks, (runs) => ({ runs }))))
    .handle("getCheck", ({ params }) => use((host) => host.getCheck(params.run_id))),
);

const ObserveHandlers = HttpApiBuilder.group(HostApi, "observe", (handlers) =>
  handlers
    .handle("logs", ({ query }) => use((host) => host.logs(query)))
    .handle("doctor", () =>
      Effect.gen(function* () {
        return yield* (yield* Host).doctor;
      }),
    ),
);

const REFUSED_PART = {
  Params: "path",
  Query: "query",
  Headers: "headers",
  Payload: "body",
} as const;

const RefusedRequestLive = HttpApiMiddleware.layerSchemaErrorTransform(
  HostAgentRefusedRequest,
  (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.logError(`an answer does not match the contract: ${error.cause.message}`).pipe(
          Effect.andThen(
            Effect.fail({
              code: "INTERNAL" as const,
              message: "the agent's answer does not match the contract",
            }),
          ),
        )
      : Effect.fail({
          code: "BAD_REQUEST" as const,
          message:
            `the request's ${REFUSED_PART[error.kind]} does not match the contract: ${error.cause.message}`.slice(
              0,
              2000,
            ),
        }),
);

/** The contract, implemented. Needs `Host` and the `HostAgentAuth` layer. */
export const HostApiLive = HttpApiBuilder.layer(HostApi).pipe(
  Layer.provide([ServerHandlers, BuildsHandlers, ChecksHandlers, ObserveHandlers]),
  Layer.provide(RefusedRequestLive),
);
