import {
  Acknowledgement,
  ConnectRequest,
  ConnectResponse,
  DisconnectRequest,
  MapRequest,
  TickRequest,
  TickResponse,
} from "@stavka/protocol";
import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  CommandListQuery,
  CommandPage,
  Debrief,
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
  UndecodedCall,
} from "./schemas";

/** HTTP 400: the body is not the contract's message. */
export const BadRequest = Schema.Struct({
  code: Schema.Literal("BAD_REQUEST"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(400));

/** HTTP 404: no such session and faction. */
export const SessionNotFound = Schema.Struct({
  code: Schema.Literal("SESSION_NOT_FOUND"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(404));

/** HTTP 404 of `getDecision`: no such session and faction, or no such decision in its log. */
export const DecisionNotFound = Schema.Struct({
  code: Schema.Literals(["SESSION_NOT_FOUND", "DECISION_NOT_FOUND"]),
  message: Schema.String,
}).pipe(HttpApiSchema.status(404));

/** HTTP 404 of `getMatch`: no such session and faction, or it keeps no match of that epoch. */
export const MatchNotFound = Schema.Struct({
  code: Schema.Literals(["SESSION_NOT_FOUND", "MATCH_NOT_FOUND"]),
  message: Schema.String,
}).pipe(HttpApiSchema.status(404));

/**
 * HTTP 409. `STALE_EPOCH`: a game call or a grant names a `mission_epoch` older
 * than the session's. `TICK_REPLAYED`: a `tick_id` was reused with a different
 * body in the same epoch. `GRANT_REQUIRED`: `llm` mode was requested without a
 * live grant.
 */
export const Conflict = Schema.Struct({
  code: Schema.Literals(["STALE_EPOCH", "TICK_REPLAYED", "GRANT_REQUIRED"]),
  message: Schema.String,
}).pipe(HttpApiSchema.status(409));

/** HTTP 409 of `forgetSession`: the session's game is connected. */
export const SessionConnected = Schema.Struct({
  code: Schema.Literal("SESSION_CONNECTED"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(409));

/** HTTP 500: a defect. The addon retries the identical body with backoff. */
export const InternalError = Schema.Struct({
  code: Schema.Literal("INTERNAL"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(500));

const gameErrors = [BadRequest, Conflict, InternalError] as const;
const operatorErrors = [BadRequest, SessionNotFound, Conflict, InternalError] as const;

/**
 * The app's game ingress forwards the decoded protocol body unchanged. The
 * Commander routes by the body's `session_id` and `faction`.
 */
export const GameGroup = HttpApiGroup.make("game").add(
  HttpApiEndpoint.post("connect", "/v1/game/connect", {
    payload: ConnectRequest,
    success: ConnectResponse,
    error: gameErrors,
  }),
  HttpApiEndpoint.post("map", "/v1/game/map", {
    payload: MapRequest,
    success: Acknowledgement,
    error: gameErrors,
  }),
  HttpApiEndpoint.post("tick", "/v1/game/tick", {
    payload: TickRequest,
    success: TickResponse,
    error: gameErrors,
  }),
  HttpApiEndpoint.post("disconnect", "/v1/game/disconnect", {
    payload: DisconnectRequest,
    success: Acknowledgement,
    error: gameErrors,
  }),
  /** The app refused a call it could not decode, and tells the session it names. */
  HttpApiEndpoint.post("undecoded", "/v1/game/undecoded", {
    payload: UndecodedCall,
    success: Acknowledgement,
    error: [InternalError],
  }),
);

const session = "/v1/sessions/:session_id/factions/:faction" as const;

/** What the operator UI reads and changes. */
export const OperatorGroup = HttpApiGroup.make("operator").add(
  HttpApiEndpoint.get("listSessions", "/v1/sessions", {
    success: SessionList,
    error: [InternalError],
  }),
  /** Ends every grant that can still have a model called, in every session, and says which did not answer. */
  HttpApiEndpoint.delete("stopAllAi", "/v1/sessions/grants", {
    success: StoppedAi,
    error: [InternalError],
  }),
  HttpApiEndpoint.get("getSession", session, {
    params: SessionParams,
    success: SessionDetail,
    error: operatorErrors,
  }),
  /** Removes a session that is not connected: what it stored and its row in the list. */
  HttpApiEndpoint.delete("forgetSession", session, {
    params: SessionParams,
    success: ForgottenSession,
    error: [BadRequest, SessionNotFound, SessionConnected, InternalError],
  }),
  HttpApiEndpoint.put("grantAi", `${session}/grant`, {
    params: SessionParams,
    payload: GrantRequest,
    success: SessionSummary,
    error: operatorErrors,
  }),
  HttpApiEndpoint.delete("revokeAi", `${session}/grant`, {
    params: SessionParams,
    success: SessionSummary,
    error: operatorErrors,
  }),
  HttpApiEndpoint.put("setMode", `${session}/mode`, {
    params: SessionParams,
    payload: ModeRequest,
    success: SessionSummary,
    error: operatorErrors,
  }),
  HttpApiEndpoint.get("getDebrief", `${session}/debrief`, {
    params: SessionParams,
    success: Debrief,
    error: operatorErrors,
  }),
  HttpApiEndpoint.get("listDecisions", `${session}/decisions`, {
    params: SessionParams,
    query: DecisionListQuery,
    success: DecisionPage,
    error: operatorErrors,
  }),
  HttpApiEndpoint.get("listCommands", `${session}/commands`, {
    params: SessionParams,
    query: CommandListQuery,
    success: CommandPage,
    error: operatorErrors,
  }),
  HttpApiEndpoint.get("getDecision", `${session}/decisions/:decision_id`, {
    params: DecisionParams,
    success: DecisionDetail,
    error: [BadRequest, DecisionNotFound, Conflict, InternalError],
  }),
  HttpApiEndpoint.get("listMatches", `${session}/matches`, {
    params: SessionParams,
    query: MatchListQuery,
    success: MatchPage,
    error: operatorErrors,
  }),
  HttpApiEndpoint.get("getMatch", `${session}/matches/:mission_epoch`, {
    params: MatchParams,
    success: MatchDetail,
    error: [BadRequest, MatchNotFound, Conflict, InternalError],
  }),
  HttpApiEndpoint.post("endMission", `${session}/end`, {
    params: SessionParams,
    payload: EndMissionRequest,
    success: SessionSummary,
    error: operatorErrors,
  }),
  HttpApiEndpoint.post("rewriteDebrief", `${session}/debrief/rewrite`, {
    params: SessionParams,
    payload: RewriteDebriefRequest,
    success: Debrief,
    error: operatorErrors,
  }),
);

/** The Commander service contract, as the app calls it over the service binding. */
export const CommanderApi = HttpApi.make("stavka-commander").add(GameGroup).add(OperatorGroup);
