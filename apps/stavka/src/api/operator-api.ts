import {
  Debrief,
  GrantRequest,
  ModeRequest,
  SessionDetail,
  SessionList,
  SessionParams,
  SessionSummary,
} from "@stavka/commander-api";
import {
  Day,
  ProbeRequest,
  ProbeResult,
  TierMapping,
  TierSettings,
  UsageReport,
} from "@stavka/inference-api";
import { Context, Schema } from "effect";
import {
  HttpApiEndpoint,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSchema,
} from "effect/unstable/httpapi";

import { AccessRequired, AppUnavailable, errorEnvelope } from "./errors";

export const OperatorBadRequest = errorEnvelope(400, ["BAD_REQUEST"]);
/** A verified Access identity that is not on the owner allow-list, or a cross-site write. */
export const OperatorForbidden = errorEnvelope(403, ["OWNER_REQUIRED", "CROSS_ORIGIN"]);
export const OperatorNotFound = errorEnvelope(404, ["SESSION_NOT_FOUND"]);
export const OperatorConflict = errorEnvelope(409, [
  "STALE_EPOCH",
  "TICK_REPLAYED",
  "GRANT_REQUIRED",
  "DEBRIEF_NOT_READY",
]);
/** `PUT /models/tiers` saved nothing: these exact models failed their probe. */
export const OperatorProbeRejected = Schema.Struct({
  error: Schema.Struct({
    code: Schema.Literal("PROBE_REJECTED"),
    message: Schema.String,
    probes: Schema.Array(ProbeResult),
  }),
}).pipe(HttpApiSchema.status(409));
export const OperatorInternal = errorEnvelope(500, ["INTERNAL"]);
/** The host agent binding is not part of this deployment yet. */
export const OperatorNotImplemented = errorEnvelope(501, ["HOST_AGENT_UNAVAILABLE"]);
/** Commander or inference could not be reached, or answered outside its contract. */
export const OperatorBadGateway = errorEnvelope(502, ["UPSTREAM_UNAVAILABLE"]);

const gateErrors = [AccessRequired, OperatorForbidden, AppUnavailable] as const;
const upstreamErrors = [OperatorBadRequest, OperatorInternal, OperatorBadGateway] as const;
const sessionErrors = [...upstreamErrors, OperatorNotFound, OperatorConflict] as const;
const modelErrors = [...upstreamErrors, OperatorProbeRejected] as const;

export type GateError = (typeof gateErrors)[number]["Type"];
export type SessionError = (typeof sessionErrors)[number]["Type"];
export type ModelError = (typeof modelErrors)[number]["Type"];

export type OperatorError =
  | GateError
  | SessionError
  | ModelError
  | typeof OperatorNotImplemented.Type;

/** The owner on whose behalf an operator route runs. */
export class Owner extends Context.Service<Owner, { readonly email: string }>()(
  "stavka/app/Owner",
) {}

/**
 * Operator routes are owner-only: the Access identity's email must be on the
 * `OWNER_EMAILS` allow-list. A service token never passes.
 */
export class OwnerGate extends HttpApiMiddleware.Service<OwnerGate, { provides: Owner }>()(
  "stavka/app/OwnerGate",
  { error: gateErrors },
) {}

export const Me = Schema.Struct({ email: Schema.String, role: Schema.Literal("owner") });
export type Me = typeof Me.Type;

/**
 * The owner's grant as the UI sends it. The app adds `granted_by` from the
 * verified Access identity; the browser cannot choose it.
 */
export const OperatorGrant = Schema.Struct({
  mission_epoch: GrantRequest.fields.mission_epoch,
  request_budget: GrantRequest.fields.request_budget,
  expires_at_ms: GrantRequest.fields.expires_at_ms,
});
export type OperatorGrant = typeof OperatorGrant.Type;

/** The fixed operations the host agent accepts (`PRODUCT.md` section 9.3). */
export const HostAction = Schema.Literals(["start", "stop", "restart", "install", "logs"]);
export type HostAction = typeof HostAction.Type;

/**
 * Host status as the Host page reads it. Until the `HOST_AGENT` binding is
 * configured this is always `{ available: false }` with the reason.
 */
export const HostStatus = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
});
export type HostStatus = typeof HostStatus.Type;

export const HostActionResult = Schema.Struct({ accepted: Schema.Boolean });

const session = "/sessions/:session_id/factions/:faction" as const;

export const MeGroup = HttpApiGroup.make("me")
  .add(HttpApiEndpoint.get("get", "/me", { success: Me }))
  .middleware(OwnerGate)
  .prefix("/api/operator");

/** Sessions and the war room, served by the Commander over `COMMANDER`. */
export const SessionsGroup = HttpApiGroup.make("sessions")
  .add(
    HttpApiEndpoint.get("list", "/sessions", { success: SessionList, error: sessionErrors }),
    HttpApiEndpoint.get("get", session, {
      params: SessionParams,
      success: SessionDetail,
      error: sessionErrors,
    }),
    HttpApiEndpoint.put("grant", `${session}/grant`, {
      params: SessionParams,
      payload: OperatorGrant,
      success: SessionSummary,
      error: sessionErrors,
    }),
    HttpApiEndpoint.delete("revoke", `${session}/grant`, {
      params: SessionParams,
      success: SessionSummary,
      error: sessionErrors,
    }),
    HttpApiEndpoint.put("setMode", `${session}/mode`, {
      params: SessionParams,
      payload: ModeRequest,
      success: SessionSummary,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("debrief", `${session}/debrief`, {
      params: SessionParams,
      success: Debrief,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("exportDebrief", `${session}/debrief/export`, {
      params: SessionParams,
      success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/markdown" })),
      error: sessionErrors,
    }),
  )
  .middleware(OwnerGate)
  .prefix("/api/operator");

/** Tier mapping, probes, usage and spend caps, served by inference over `INFERENCE`. */
export const ModelsGroup = HttpApiGroup.make("models")
  .add(
    HttpApiEndpoint.get("tiers", "/models/tiers", { success: TierMapping, error: modelErrors }),
    HttpApiEndpoint.put("putTiers", "/models/tiers", {
      payload: TierSettings,
      success: TierMapping,
      error: modelErrors,
    }),
    HttpApiEndpoint.post("probe", "/models/probe", {
      payload: ProbeRequest,
      success: ProbeResult,
      error: modelErrors,
    }),
    HttpApiEndpoint.get("usage", "/models/usage", {
      query: { from: Schema.optionalKey(Day), to: Schema.optionalKey(Day) },
      success: UsageReport,
      error: modelErrors,
    }),
  )
  .middleware(OwnerGate)
  .prefix("/api/operator");

/** The game host, reached through the private `HOST_AGENT` binding. */
export const HostGroup = HttpApiGroup.make("host")
  .add(
    HttpApiEndpoint.get("status", "/host/status", { success: HostStatus }),
    HttpApiEndpoint.post("action", "/host/actions/:action", {
      params: { action: HostAction },
      success: HostActionResult,
      error: [OperatorNotImplemented, OperatorBadGateway],
    }),
  )
  .middleware(OwnerGate)
  .prefix("/api/operator");
