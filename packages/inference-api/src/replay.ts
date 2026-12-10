import { Effect, Schema } from "effect";

import { ClassifyRequest, ClassifyResult, DecideRequest, DecideResult } from "./schemas";

/** JSON with object keys sorted, so equal requests have equal bytes. */
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
};

export const ReplayRequest = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("classify"), request: ClassifyRequest }),
  Schema.Struct({ operation: Schema.Literal("decide"), request: DecideRequest }),
]);
export type ReplayRequest = typeof ReplayRequest.Type;

/**
 * SHA-256 over the canonical request without `request_id` and `deadline_ms`,
 * which change between a recording and its replay.
 */
export const requestHash = (entry: ReplayRequest): Effect.Effect<string> => {
  const { request_id: _id, deadline_ms: _deadline, ...content } = entry.request;
  const bytes = new TextEncoder().encode(
    canonicalJson({ operation: entry.operation, request: content }),
  );
  return Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );
};

const Hash = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export const ReplayRecording = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("classify"), result: ClassifyResult }),
  Schema.Struct({ operation: Schema.Literal("decide"), result: DecideResult }),
]);

/**
 * One recorded session slice: the model requests it made, in order, and the
 * recorded result for each request hash. A request with no recording is a
 * replay miss and fails the evaluation; no provider is called.
 */
export const ReplayCase = Schema.Struct({
  version: Schema.Literal(1),
  name: Schema.String.check(Schema.isNonEmpty()),
  requests: Schema.Array(ReplayRequest),
  recordings: Schema.Record(Hash, ReplayRecording),
});
export type ReplayCase = typeof ReplayCase.Type;
