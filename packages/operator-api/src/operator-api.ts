import {
  Debrief,
  CommandListQuery,
  CommandPage,
  DecisionDetail,
  DecisionListQuery,
  DecisionPage,
  DecisionParams,
  EndMissionRequest,
  ForgottenSession,
  GrantRequest,
  MatchDetail,
  MatchListQuery,
  MatchPage,
  MatchParams,
  ModeRequest,
  RewriteDebriefRequest,
  SessionDetail,
  SessionList,
  SessionParams,
  SessionSummary,
  StoppedAi,
} from "@stavka/commander-api";
import {
  Day,
  ProbeRequest,
  ProbeResult,
  TierMapping,
  TierSave,
  UsageReport,
} from "@stavka/inference-api";
import { Context, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema } from "effect/http-api";

import { AccessRequired, AppUnavailable, errorEnvelope } from "./errors";

export const OperatorBadRequest = errorEnvelope(400, ["BAD_REQUEST"]);
/** A verified Access identity that is not on the owner allow-list, or a cross-site write. */
export const OperatorForbidden = errorEnvelope(403, ["OWNER_REQUIRED", "CROSS_ORIGIN"]);
export const OperatorNotFound = errorEnvelope(404, [
  "SESSION_NOT_FOUND",
  "DECISION_NOT_FOUND",
  "MATCH_NOT_FOUND",
]);
export const OperatorConflict = errorEnvelope(409, [
  "STALE_EPOCH",
  "TICK_REPLAYED",
  "GRANT_REQUIRED",
  "DEBRIEF_NOT_READY",
]);
/** `DELETE` of a session: its game is connected. */
export const OperatorSessionConnected = errorEnvelope(409, ["SESSION_CONNECTED"]);
/** `PUT /models/tiers` saved nothing: these exact models failed their probe. */
export const OperatorProbeRejected = Schema.Struct({
  error: Schema.Struct({
    code: Schema.Literal("PROBE_REJECTED"),
    message: Schema.String,
    probes: Schema.Array(ProbeResult),
  }),
}).pipe(HttpApiSchema.status(409));
/**
 * `PUT /models/tiers` saved nothing: the mapping was saved again, from
 * somewhere else, after the one this save was made from.
 */
export const OperatorMappingChanged = errorEnvelope(409, ["MAPPING_CHANGED"]);
export const OperatorInternal = errorEnvelope(500, ["INTERNAL"]);
/** Commander or inference could not be reached, or answered outside its contract. */
export const OperatorBadGateway = errorEnvelope(502, ["UPSTREAM_UNAVAILABLE"]);

const gateErrors = [AccessRequired, OperatorForbidden, AppUnavailable] as const;
const upstreamErrors = [OperatorBadRequest, OperatorInternal, OperatorBadGateway] as const;
const sessionErrors = [...upstreamErrors, OperatorNotFound, OperatorConflict] as const;
const forgetErrors = [...upstreamErrors, OperatorNotFound, OperatorSessionConnected] as const;
const modelErrors = [...upstreamErrors, OperatorProbeRejected, OperatorMappingChanged] as const;

export type GateError = (typeof gateErrors)[number]["Type"];
export type SessionError = (typeof sessionErrors)[number]["Type"];
export type ForgetError = (typeof forgetErrors)[number]["Type"];
export type ModelError = (typeof modelErrors)[number]["Type"];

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

/**
 * A request whose path, query, headers or body the contract refuses is
 * answered 400 `BAD_REQUEST` in the error envelope, and an answer of the app's
 * own that the contract refuses 500 `INTERNAL`; `HttpApi` alone answers both
 * with an empty 400. Every operator group carries it. The schemas are applied
 * inside `OwnerGate`, so anyone but the owner is still answered by the gate.
 */
export class RefusedRequest extends HttpApiMiddleware.Service<RefusedRequest>()(
  "stavka/app/RefusedRequest",
  { error: [OperatorBadRequest, OperatorInternal] },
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
  later_missions: GrantRequest.fields.later_missions,
  hq_squads: GrantRequest.fields.hq_squads,
  hq_construction: GrantRequest.fields.hq_construction,
});
export type OperatorGrant = typeof OperatorGrant.Type;

/**
 * "End mission" as the UI sends it: the epoch the owner was looking at. The app
 * adds `ended_by` from the verified Access identity.
 */
export const OperatorEndMission = Schema.Struct({
  mission_epoch: EndMissionRequest.fields.mission_epoch,
});
export type OperatorEndMission = typeof OperatorEndMission.Type;

/**
 * "Rewrite the debrief with the model" as the UI sends it: the epoch the
 * debrief is of. The app adds `requested_by` from the verified Access identity.
 */
export const OperatorRewriteDebrief = Schema.Struct({
  mission_epoch: RewriteDebriefRequest.fields.mission_epoch,
});
export type OperatorRewriteDebrief = typeof OperatorRewriteDebrief.Type;

const session = "/sessions/:session_id/factions/:faction" as const;

export const MeGroup = HttpApiGroup.make("me")
  .add(HttpApiEndpoint.get("get", "/me", { success: Me }))
  .middleware(OwnerGate)
  .middleware(RefusedRequest)
  .prefix("/api/operator");

/** Sessions and the war room, served by the Commander over `COMMANDER`. */
export const SessionsGroup = HttpApiGroup.make("sessions")
  .add(
    HttpApiEndpoint.get("list", "/sessions", { success: SessionList, error: sessionErrors }),
    /**
     * "Stop all AI": revokes every live grant of every session at once. The
     * answer names each session that stopped, and each that did not.
     */
    HttpApiEndpoint.delete("stopAll", "/sessions/grants", {
      success: StoppedAi,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("get", session, {
      params: SessionParams,
      success: SessionDetail,
      error: sessionErrors,
    }),
    /**
     * "Forget session": removes a session whose game is not connected, with
     * everything the Commander stored of it and its row in the list.
     */
    HttpApiEndpoint.delete("forget", session, {
      params: SessionParams,
      success: ForgottenSession,
      error: forgetErrors,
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
    /** The whole log of decisions and of commands, a page at a time: `get` holds only the newest. */
    HttpApiEndpoint.get("decisions", `${session}/decisions`, {
      params: SessionParams,
      query: DecisionListQuery,
      success: DecisionPage,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("commands", `${session}/commands`, {
      params: SessionParams,
      query: CommandListQuery,
      success: CommandPage,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("decision", `${session}/decisions/:decision_id`, {
      params: DecisionParams,
      success: DecisionDetail,
      error: sessionErrors,
    }),
    /** The matches that are over, a page at a time, and one of them: result, timeline, log and debrief. */
    HttpApiEndpoint.get("matches", `${session}/matches`, {
      params: SessionParams,
      query: MatchListQuery,
      success: MatchPage,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("match", `${session}/matches/:mission_epoch`, {
      params: MatchParams,
      success: MatchDetail,
      error: sessionErrors,
    }),
    HttpApiEndpoint.post("endMission", `${session}/end`, {
      params: SessionParams,
      payload: OperatorEndMission,
      success: SessionSummary,
      error: sessionErrors,
    }),
    HttpApiEndpoint.get("debrief", `${session}/debrief`, {
      params: SessionParams,
      success: Debrief,
      error: sessionErrors,
    }),
    HttpApiEndpoint.post("rewriteDebrief", `${session}/debrief/rewrite`, {
      params: SessionParams,
      payload: OperatorRewriteDebrief,
      success: Debrief,
      error: sessionErrors,
    }),
    /** Of the match of `mission_epoch`; without one, the debrief `debrief` answers. */
    HttpApiEndpoint.get("exportDebrief", `${session}/debrief/export`, {
      params: SessionParams,
      query: { mission_epoch: Schema.optionalKey(MatchParams.mission_epoch) },
      success: Schema.String.pipe(HttpApiSchema.asText({ contentType: "text/markdown" })),
      error: sessionErrors,
    }),
  )
  .middleware(OwnerGate)
  .middleware(RefusedRequest)
  .prefix("/api/operator");

/** Tier mapping, probes, usage and spend caps, served by inference over `INFERENCE`. */
export const ModelsGroup = HttpApiGroup.make("models")
  .add(
    HttpApiEndpoint.get("tiers", "/models/tiers", { success: TierMapping, error: modelErrors }),
    HttpApiEndpoint.put("putTiers", "/models/tiers", {
      payload: TierSave,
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
  .middleware(RefusedRequest)
  .prefix("/api/operator");
