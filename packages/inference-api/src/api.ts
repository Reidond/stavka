import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";

import {
  ClassifyRequest,
  ClassifyResult,
  Day,
  DecideRequest,
  DecideResult,
  ProbeRequest,
  ProbeResult,
  TierMapping,
  TierSave,
  UsageReport,
} from "./schemas";

/** HTTP 400: the request does not match the contract. */
export const BadRequest = Schema.Struct({
  code: Schema.Literal("BAD_REQUEST"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(400));

/**
 * HTTP 409 from `PUT /v1/tiers`: a mapping is saved only after a probe of that
 * exact model succeeds. `probes` holds the failing ones; nothing was saved.
 */
export const ProbeRejected = Schema.Struct({
  code: Schema.Literal("PROBE_REJECTED"),
  message: Schema.String,
  probes: Schema.Array(ProbeResult),
}).pipe(HttpApiSchema.status(409));

/**
 * HTTP 409 from `PUT /v1/tiers`: another mapping has been saved since the one
 * the save was made from, also while it was probing. Nothing was saved.
 */
export const MappingChanged = Schema.Struct({
  code: Schema.Literal("MAPPING_CHANGED"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(409));

/** HTTP 500: a defect in the service itself, not a model outcome. */
export const InternalError = Schema.Struct({
  code: Schema.Literal("INTERNAL"),
  message: Schema.String,
}).pipe(HttpApiSchema.status(500));

const errors = [BadRequest, InternalError] as const;

export const InferenceGroup = HttpApiGroup.make("inference").add(
  HttpApiEndpoint.post("classify", "/v1/classify", {
    payload: ClassifyRequest,
    success: ClassifyResult,
    error: errors,
  }),
  HttpApiEndpoint.post("decide", "/v1/decide", {
    payload: DecideRequest,
    success: DecideResult,
    error: errors,
  }),
  HttpApiEndpoint.post("probe", "/v1/probe", {
    payload: ProbeRequest,
    success: ProbeResult,
    error: errors,
  }),
  HttpApiEndpoint.get("getTiers", "/v1/tiers", { success: TierMapping, error: errors }),
  HttpApiEndpoint.put("putTiers", "/v1/tiers", {
    payload: TierSave,
    success: TierMapping,
    error: [...errors, ProbeRejected, MappingChanged],
  }),
  HttpApiEndpoint.get("usage", "/v1/usage", {
    query: { from: Schema.optionalKey(Day), to: Schema.optionalKey(Day) },
    success: UsageReport,
    error: errors,
  }),
);

/** The inference service contract. Implement with `HttpApiBuilder`, call with `HttpApiClient`. */
export const InferenceApi = HttpApi.make("stavka-inference").add(InferenceGroup);
