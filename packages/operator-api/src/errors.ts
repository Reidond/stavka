import { Schema } from "effect";
import { HttpApiSchema } from "effect/unstable/httpapi";

/**
 * Every non-2xx reply of the app is `{ error: { code, message } }`, the shape
 * of the protocol's `ErrorEnvelope`. The addon reads only `error.code`.
 */
export const errorEnvelope = <const Codes extends readonly [string, ...Array<string>]>(
  status: number,
  codes: Codes,
) =>
  Schema.Struct({
    error: Schema.Struct({ code: Schema.Literals(codes), message: Schema.String }),
  }).pipe(HttpApiSchema.status(status));

/** No valid Cloudflare Access JWT. Answered by the Access gate before any route runs. */
export const AccessRequired = errorEnvelope(401, ["ACCESS_REQUIRED"]);

/** The app's own configuration is incomplete, or the Access keys cannot be fetched. */
export const AppUnavailable = errorEnvelope(503, ["APP_MISCONFIGURED", "ACCESS_UNAVAILABLE"]);

export const errorBody = <const Code extends string>(code: Code, message: string) => ({
  error: { code, message },
});
