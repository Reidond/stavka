import {
  CheckList,
  CheckRun,
  CheckRunParams,
  CheckStarted,
  DoctorReport,
  InstallAddonRequest,
  InstallAddonResult,
  LogPage,
  LogQuery,
  ServerStatus,
  StartCheckRequest,
} from "@stavka/host-api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/unstable/httpapi";

import { errorEnvelope } from "./errors";
import { OperatorBadRequest, OperatorInternal, OwnerGate } from "./operator-api";

/**
 * Why the app could not get an answer from the host agent.
 *
 * - `HOST_NOT_CONFIGURED`: the `HOST_AGENT` binding or the `HOST_AGENT_BEARER`
 *   secret is absent from this deployment.
 * - `HOST_UNREACHABLE`: the binding's `fetch` threw or timed out, or something
 *   in front of the agent answered 5xx: the tunnel or the agent is down.
 * - `HOST_REFUSED`: the agent answered 401; the two bearers do not match.
 * - `HOST_BAD_REPLY`: an answer outside the `@stavka/host-api` contract.
 */
export const HostUnreachableReason = Schema.Literals([
  "HOST_NOT_CONFIGURED",
  "HOST_UNREACHABLE",
  "HOST_REFUSED",
  "HOST_BAD_REPLY",
]);
export type HostUnreachableReason = typeof HostUnreachableReason.Type;

/**
 * What the Host page polls. An unreachable host is a state of the page, not a
 * failed request: it answers 200 with `reachable: false` and the reason.
 */
export const HostStatus = Schema.Union([
  Schema.Struct({ reachable: Schema.Literal(true), server: ServerStatus }),
  Schema.Struct({
    reachable: Schema.Literal(false),
    reason: HostUnreachableReason,
    message: Schema.String,
  }),
]);
export type HostStatus = typeof HostStatus.Type;

/** The agent's own 404, passed through. */
export const HostNotFound = errorEnvelope(404, ["RUN_NOT_FOUND", "BUILD_NOT_FOUND"]);
/** The agent's own 409, passed through: an operation is running, or there is no server container. */
export const HostConflict = errorEnvelope(409, ["BUSY", "SERVER_MISSING"]);
/** No usable answer from the host agent; see `HostUnreachableReason`. */
export const HostBadGateway = errorEnvelope(502, [
  "HOST_UNREACHABLE",
  "HOST_REFUSED",
  "HOST_BAD_REPLY",
]);
/** The deployment has no host agent configured, or the agent cannot reach Podman. */
export const HostUnavailable = errorEnvelope(503, ["HOST_NOT_CONFIGURED", "PODMAN_UNAVAILABLE"]);

/**
 * Every host endpoint declares the same errors: the agent's own, passed
 * through with their status and code, and the app's "no usable answer".
 */
const hostErrors = [
  OperatorBadRequest,
  HostNotFound,
  HostConflict,
  OperatorInternal,
  HostBadGateway,
  HostUnavailable,
] as const;

export type HostError = (typeof hostErrors)[number]["Type"];

/**
 * The game host, reached through the private `HOST_AGENT` binding. One
 * endpoint per operation of `@stavka/host-api`, with its schemas unchanged;
 * the agent's bearer never leaves the Worker.
 */
export const HostGroup = HttpApiGroup.make("host")
  .add(
    HttpApiEndpoint.get("status", "/host/status", { success: HostStatus, error: hostErrors }),
    HttpApiEndpoint.post("start", "/host/server/start", {
      success: ServerStatus,
      error: hostErrors,
    }),
    HttpApiEndpoint.post("stop", "/host/server/stop", {
      success: ServerStatus,
      error: hostErrors,
    }),
    HttpApiEndpoint.post("restart", "/host/server/restart", {
      success: ServerStatus,
      error: hostErrors,
    }),
    HttpApiEndpoint.post("installAddon", "/host/server/addon", {
      payload: InstallAddonRequest,
      success: InstallAddonResult,
      error: hostErrors,
    }),
    HttpApiEndpoint.post("startCheck", "/host/checks", {
      payload: StartCheckRequest,
      success: CheckStarted.pipe(HttpApiSchema.status(202)),
      error: hostErrors,
    }),
    HttpApiEndpoint.get("listChecks", "/host/checks", { success: CheckList, error: hostErrors }),
    HttpApiEndpoint.get("getCheck", "/host/checks/:run_id", {
      params: CheckRunParams,
      success: CheckRun,
      error: hostErrors,
    }),
    HttpApiEndpoint.get("logs", "/host/logs", {
      query: LogQuery,
      success: LogPage,
      error: hostErrors,
    }),
    HttpApiEndpoint.get("doctor", "/host/doctor", { success: DoctorReport, error: hostErrors }),
  )
  .middleware(OwnerGate)
  .prefix("/api/operator");
