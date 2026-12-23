import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
  HttpApiSecurity,
} from "effect/unstable/httpapi";

import {
  BuildList,
  CheckList,
  CheckRun,
  CheckRunParams,
  CheckStarted,
  DoctorReport,
  InstallAddonRequest,
  InstallAddonResult,
  InstallProgress,
  InstallState,
  LogPage,
  LogQuery,
  ServerStatus,
  StartCheckRequest,
} from "./schemas";

/** HTTP 400: the request does not match the contract. */
export const BadRequest = Schema.Struct({
  code: Schema.Literal("BAD_REQUEST"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(400));

/** HTTP 401: the machine bearer is missing or wrong. */
export const Unauthorized = Schema.Struct({
  code: Schema.Literal("UNAUTHORIZED"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(401));

/** HTTP 404: no such check run, or no such build on the host. */
export const NotFound = Schema.Struct({
  code: Schema.Literals(["RUN_NOT_FOUND", "BUILD_NOT_FOUND"]),
  message: Schema.String,
}).pipe(HttpApiSchema.status(404));

/**
 * HTTP 409. `BUSY`: another operation on the same container, or another check
 * run, holds the host lock. `SERVER_MISSING`: the `reforger-server` container
 * has not been created on the host, so there is nothing to start or stop.
 * `ADDON_FROM_WORKSHOP`, for an install only: the server loads the published
 * addon and would not run an installed build, so nothing was changed.
 */
export const Conflict = Schema.Struct({
  code: Schema.Literals(["BUSY", "SERVER_MISSING", "ADDON_FROM_WORKSHOP"]),
  message: Schema.String,
}).pipe(HttpApiSchema.status(409));

/** HTTP 503: the agent cannot reach Podman's API socket. */
export const Unavailable = Schema.Struct({
  code: Schema.Literal("PODMAN_UNAVAILABLE"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(503));

/** HTTP 500: a defect in the agent. */
export const InternalError = Schema.Struct({
  code: Schema.Literal("INTERNAL"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(500));

/**
 * Every endpoint needs `Authorization: Bearer <machine bearer>`. The agent
 * compares it in constant time; the app sends it from a Worker secret.
 */
export class HostAgentAuth extends HttpApiMiddleware.Service<HostAgentAuth>()(
  "@stavka/host-api/HostAgentAuth",
  { error: Unauthorized, security: { bearer: HttpApiSecurity.bearer } },
) {}

/**
 * A request whose path, query or body the contract refuses is answered 400
 * `BAD_REQUEST`, and an answer of the agent's own that the contract refuses 500
 * `INTERNAL`; `HttpApi` alone answers both with an empty 400. The schemas are
 * applied inside `HostAgentAuth`, so a caller without the bearer still gets 401.
 */
export class HostAgentRefusedRequest extends HttpApiMiddleware.Service<HostAgentRefusedRequest>()(
  "@stavka/host-api/HostAgentRefusedRequest",
  { error: [BadRequest, InternalError] },
) {}

const errors = [BadRequest, Unavailable, InternalError] as const;
const lifecycleErrors = [...errors, Conflict] as const;

/** The public game server: status and lifecycle. */
export const ServerGroup = HttpApiGroup.make("server").add(
  HttpApiEndpoint.get("status", "/v1/server", { success: ServerStatus, error: errors }),
  HttpApiEndpoint.post("start", "/v1/server/start", {
    success: ServerStatus,
    error: lifecycleErrors,
  }),
  HttpApiEndpoint.post("stop", "/v1/server/stop", {
    success: ServerStatus,
    error: lifecycleErrors,
  }),
  HttpApiEndpoint.post("restart", "/v1/server/restart", {
    success: ServerStatus,
    error: lifecycleErrors,
  }),
  HttpApiEndpoint.post("installAddon", "/v1/server/addon", {
    payload: InstallAddonRequest,
    success: InstallAddonResult,
    error: [...lifecycleErrors, NotFound],
  }),
  // The same install, not awaited: it answers as soon as the install is
  // recorded as `running`, and `installState` is read until it ends.
  HttpApiEndpoint.post("startInstall", "/v1/server/addon/start", {
    payload: InstallAddonRequest,
    success: InstallState.pipe(HttpApiSchema.status(202)),
    error: [...lifecycleErrors, NotFound],
  }),
  HttpApiEndpoint.get("installState", "/v1/server/addon", {
    success: InstallProgress,
    error: errors,
  }),
);

/** The addon builds on the host. Uploading one is `pnpm mod:deploy`'s, over SSH. */
export const BuildsGroup = HttpApiGroup.make("builds").add(
  HttpApiEndpoint.get("listBuilds", "/v1/builds", { success: BuildList, error: errors }),
);

/** Check runs on a throwaway `reforger-test` container. */
export const ChecksGroup = HttpApiGroup.make("checks").add(
  HttpApiEndpoint.post("startCheck", "/v1/checks", {
    payload: StartCheckRequest,
    success: CheckStarted.pipe(HttpApiSchema.status(202)),
    error: [...lifecycleErrors, NotFound],
  }),
  HttpApiEndpoint.get("listChecks", "/v1/checks", { success: CheckList, error: errors }),
  HttpApiEndpoint.get("getCheck", "/v1/checks/:run_id", {
    params: CheckRunParams,
    success: CheckRun,
    error: [...errors, NotFound],
  }),
);

/** Read-only observation of the host. */
export const ObserveGroup = HttpApiGroup.make("observe").add(
  HttpApiEndpoint.get("logs", "/v1/logs", {
    query: LogQuery,
    success: LogPage,
    error: [...errors, NotFound],
  }),
  HttpApiEndpoint.get("doctor", "/v1/doctor", { success: DoctorReport, error: errors }),
);

/**
 * The host agent contract, as the app calls it through the tunnel binding and
 * as the agent's own CLI calls it in process. These thirteen operations are
 * the whole surface: there is no shell, no arbitrary container and no file access.
 */
export const HostApi = HttpApi.make("stavka-host")
  .add(ServerGroup)
  .add(BuildsGroup)
  .add(ChecksGroup)
  .add(ObserveGroup)
  .middleware(HostAgentRefusedRequest)
  .middleware(HostAgentAuth);
