import { AccessRequired, AppUnavailable, errorEnvelope } from "@stavka/operator-api";
import {
  Acknowledgement,
  ConnectResponse,
  GAME_CONTENT_TYPE,
  TickResponse,
} from "@stavka/protocol";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

/**
 * The engine posts JSON bytes labelled `application/x-www-form-urlencoded`.
 * The contract takes the bytes as they are; the handlers read them raw and
 * decode with `decodeGameBody`, so nothing ever parses the body as a form.
 */
export const RawGameBody = Schema.Uint8Array.pipe(
  HttpApiSchema.asUint8Array({ contentType: GAME_CONTENT_TYPE }),
);

/**
 * What the addon does with each status: 5xx, 408 and 429 are retried with the
 * identical body; any other 4xx stops the bridge until the operator fixes
 * configuration, except a 400 `EMPTY_REQUEST_BODY` or `MALFORMED_BODY`, retried
 * up to three times (a tick the Commander may already have, until it arrives),
 * the terrain map, without which the match goes on after a 4xx or three tries,
 * a 401 or 403 for keys accepted before in the same server process, retried for
 * ten minutes first, and any other tick that is still refused as
 * `MALFORMED_BODY`, or as `INVALID_MESSAGE`: the addon builds that tick again.
 */
export const GameBadRequest = errorEnvelope(400, [
  "EMPTY_REQUEST_BODY",
  "MALFORMED_BODY",
  "INVALID_MESSAGE",
  "BAD_REQUEST",
]);
export const GameUnauthorized = errorEnvelope(401, ["MACHINE_AUTH_REQUIRED"]);
export const GameForbidden = errorEnvelope(403, ["SERVICE_TOKEN_REQUIRED"]);
export const GameConflict = errorEnvelope(409, ["STALE_EPOCH", "TICK_REPLAYED", "GRANT_REQUIRED"]);
export const GameBodyTooLarge = errorEnvelope(413, ["BODY_TOO_LARGE"]);
export const GameInternal = errorEnvelope(500, ["INTERNAL", "INVALID_REPLY"]);
export const GameBadGateway = errorEnvelope(502, ["COMMANDER_UNAVAILABLE"]);
export const GameUnavailable = errorEnvelope(503, ["INGRESS_MISCONFIGURED"]);

const errors = [
  GameBadRequest,
  AccessRequired,
  GameUnauthorized,
  GameForbidden,
  GameConflict,
  GameBodyTooLarge,
  GameInternal,
  GameBadGateway,
  GameUnavailable,
  AppUnavailable,
] as const;

export type GameError = (typeof errors)[number]["Type"];

/** Game ingress: the four calls of protocol v1, on the public origin. */
export const GameIngressGroup = HttpApiGroup.make("game").add(
  HttpApiEndpoint.post("connect", "/api/connect", {
    payload: RawGameBody,
    success: ConnectResponse,
    error: errors,
  }),
  HttpApiEndpoint.post("map", "/api/map", {
    payload: RawGameBody,
    success: Acknowledgement,
    error: errors,
  }),
  HttpApiEndpoint.post("tick", "/api/tick", {
    payload: RawGameBody,
    success: TickResponse,
    error: errors,
  }),
  HttpApiEndpoint.post("disconnect", "/api/disconnect", {
    payload: RawGameBody,
    success: Acknowledgement,
    error: errors,
  }),
);
