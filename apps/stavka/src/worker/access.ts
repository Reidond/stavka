import { errorBody } from "@stavka/operator-api";
import { Context, Data, Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";

import { type AccessIdentity, CurrentIdentity } from "../api/identity";
import { type AppSettings, Settings } from "./settings";

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

/** No JWT, or one that fails signature, issuer, audience or time checks. */
export class AccessDenied extends Data.TaggedError("AccessDenied")<{
  readonly reason: "missing" | "invalid";
}> {}

/**
 * The team's signing keys could not be fetched, or do not hold the token's key
 * yet, as just after a rotation: the token cannot be verified for now. It is a
 * 503, which the addon retries; a 401 would stop its bridge.
 */
export class AccessKeysUnavailable extends Data.TaggedError("AccessKeysUnavailable") {}

/** Where the signing keys of an Access team come from. */
export class AccessKeys extends Context.Service<
  AccessKeys,
  { readonly forTeam: (teamDomain: string) => JWTVerifyGetKey }
>()("stavka/app/AccessKeys") {}

/**
 * The team's JWKS at `/cdn-cgi/access/certs`, cached by jose between requests.
 * After a rotation Access signs with the new key at once, so a token whose key
 * is not in the cache reads the JWKS again however recent the cache is. By
 * default jose refuses such a token for 30 s after the last read.
 */
export const AccessKeysRemote = Layer.sync(AccessKeys, () => {
  const resolvers = new Map<string, JWTVerifyGetKey>();
  return {
    forTeam: (teamDomain) => {
      const cached = resolvers.get(teamDomain);
      if (cached !== undefined) return cached;
      const resolver = createRemoteJWKSet(new URL(`${teamDomain}/cdn-cgi/access/certs`), {
        cooldownDuration: 0,
      });
      resolvers.set(teamDomain, resolver);
      return resolver;
    },
  };
});

const rejectedToken = (cause: unknown): boolean =>
  cause instanceof errors.JWTExpired ||
  cause instanceof errors.JWTClaimValidationFailed ||
  cause instanceof errors.JWTInvalid ||
  cause instanceof errors.JWSInvalid ||
  cause instanceof errors.JWSSignatureVerificationFailed ||
  cause instanceof errors.JWKSMultipleMatchingKeys ||
  cause instanceof errors.JOSEAlgNotAllowed ||
  cause instanceof errors.JOSENotSupported;

/**
 * A service token's JWT has an empty `sub` and carries the token's client id
 * in `common_name`; a person's JWT has `sub` and `email`.
 */
const identityFromPayload = (payload: JWTPayload): AccessIdentity => {
  const subject = typeof payload.sub === "string" ? payload.sub : "";
  const commonName = typeof payload["common_name"] === "string" ? payload["common_name"] : "";
  const email = typeof payload["email"] === "string" ? payload["email"].toLowerCase() : null;
  if (subject === "" && commonName !== "") {
    return { subject: commonName, email: null, serviceToken: true };
  }
  return { subject, email, serviceToken: false };
};

/** Verify one Access JWT: RS256 signature by the team's keys, issuer, audience, expiry. */
export const verifyAccessJwt = (
  token: string | undefined,
  settings: Pick<AppSettings, "teamDomain" | "audience">,
  keys: JWTVerifyGetKey,
): Effect.Effect<AccessIdentity, AccessDenied | AccessKeysUnavailable> => {
  if (token === undefined || token === "") {
    return Effect.fail(new AccessDenied({ reason: "missing" }));
  }
  return Effect.tryPromise({
    try: () =>
      jwtVerify(token, keys, {
        issuer: settings.teamDomain,
        audience: settings.audience,
        algorithms: ["RS256"],
        // Without this a token that names no expiry would be valid for ever.
        requiredClaims: ["exp"],
      }),
    catch: (cause) =>
      rejectedToken(cause) ? new AccessDenied({ reason: "invalid" }) : new AccessKeysUnavailable(),
  }).pipe(
    Effect.map(({ payload }) => identityFromPayload(payload)),
    Effect.filterOrFail(
      (identity) => identity.subject !== "",
      () => new AccessDenied({ reason: "invalid" }),
    ),
  );
};

const noStore = { "cache-control": "no-store" } as const;

const refusal = (status: number, code: string, message: string) =>
  HttpServerResponse.jsonUnsafe(errorBody(code, message), { status, headers: noStore });

/**
 * Every answer is the owner's or the game's alone, so none is stored by a
 * browser or a cache unless its route says how, as the static files do.
 */
const guarded = (response: HttpServerResponse.HttpServerResponse) =>
  HttpServerResponse.setHeaders(response, {
    "x-content-type-options": "nosniff",
    ...(response.headers["cache-control"] === undefined ? noStore : {}),
  });

/**
 * Global middleware: every HTTP request and WebSocket upgrade, whatever the
 * route, is answered only after its `Cf-Access-Jwt-Assertion` verifies. Routes
 * read the identity from `CurrentIdentity`. Cloudflare Access at the edge is
 * the first check; this is the second, so a request that reaches the Worker
 * some other way gets nothing.
 */
export const AccessGate = HttpRouter.middleware<{ provides: CurrentIdentity }>()(
  Effect.gen(function* () {
    const settings = yield* Settings;
    const keys = yield* AccessKeys;
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const current = yield* settings.get;
        const identity = yield* verifyAccessJwt(
          request.headers[ACCESS_JWT_HEADER],
          current,
          keys.forTeam(current.teamDomain),
        );
        return yield* Effect.provideService(httpEffect, CurrentIdentity, identity);
      }).pipe(
        Effect.catchTag("Misconfigured", () =>
          Effect.succeed(
            refusal(503, "APP_MISCONFIGURED", "The app's Access configuration is incomplete"),
          ),
        ),
        Effect.catchTag("AccessDenied", () =>
          Effect.succeed(refusal(401, "ACCESS_REQUIRED", "Cloudflare Access identity required")),
        ),
        Effect.catchTag("AccessKeysUnavailable", () =>
          Effect.succeed(
            refusal(503, "ACCESS_UNAVAILABLE", "Cloudflare Access keys are unavailable"),
          ),
        ),
        Effect.map(guarded),
      );
  }),
  { global: true },
);
