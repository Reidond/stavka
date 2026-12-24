import { ProbeResult } from "@stavka/inference-api";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";

import {
  AppApi,
  CurrentIdentity,
  errorBody,
  type ForgetError,
  type ModelError,
  Owner,
  OwnerGate,
  RefusedRequest,
  type SessionError,
} from "../api";
import { debriefWriterText } from "../ui/session-view";
import { Settings } from "./settings";
import { Commander, describeFailure, Inference } from "./upstream";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * The debrief as a file. A model wrote it, or the names on a map did, and the
 * file is read in whatever opens Markdown, which would load an image and show
 * a link as its words. A backslash leaves each the characters it is written
 * as: after the `]` that a link, an image or a link's definition goes on from,
 * and before a `<` that could open HTML or an address, unless one is there
 * already. The characters that turn the direction of the text after them, and
 * so show a line in another order than it has, are left out. No word is.
 */
const followsNothing = (markdown: string): string =>
  markdown
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\](?=[([:])/g, "]\\")
    .replace(/(\\*)<(?=\S)/g, (found: string, slashes: string) =>
      slashes.length % 2 === 0 ? `${slashes}\\<` : found,
    );

/**
 * Owner-only, by the `OWNER_EMAILS` allow-list. A write whose `Origin` is not
 * this origin is refused, so another site cannot ride the owner's Access cookie.
 */
export const OwnerGateLive = Layer.effect(
  OwnerGate,
  Effect.gen(function* () {
    const settings = yield* Settings;
    return (httpEffect) =>
      Effect.gen(function* () {
        // The Access gate provides the identity to every request. Read it as
        // optional so that a route wired without the gate refuses, not crashes.
        const verified = yield* Effect.serviceOption(CurrentIdentity);
        if (Option.isNone(verified)) {
          return yield* Effect.fail(
            errorBody("ACCESS_REQUIRED", "Cloudflare Access identity required"),
          );
        }
        const identity = verified.value;
        const current = yield* settings.get.pipe(
          Effect.mapError(() =>
            errorBody("APP_MISCONFIGURED", "The app's Access configuration is incomplete"),
          ),
        );
        const email = identity.email;
        if (identity.serviceToken || email === null || !current.ownerEmails.has(email)) {
          return yield* Effect.fail(
            errorBody("OWNER_REQUIRED", "This page is limited to the deployment's owner"),
          );
        }
        const request = yield* HttpServerRequest.HttpServerRequest;
        const origin = request.headers["origin"];
        if (!SAFE_METHODS.has(request.method) && origin !== undefined) {
          const own = yield* HttpServerRequest.toWeb(request).pipe(
            Effect.map((web) => new URL(web.url).origin),
            Effect.orElseSucceed(() => null),
          );
          if (own !== origin) {
            return yield* Effect.fail(
              errorBody("CROSS_ORIGIN", "Writes are accepted from this origin only"),
            );
          }
        }
        return yield* Effect.provideService(httpEffect, Owner, { email });
      });
  }),
);

const REFUSED_PART = {
  Params: "path",
  Query: "query",
  Headers: "headers",
  Payload: "body",
} as const;

/**
 * Where `HttpApi` turns a schema failure into a response: a request the
 * contract refuses is 400 `BAD_REQUEST` with the schema's reason, and the
 * app's own answer that the contract refuses is 500 `INTERNAL`.
 */
export const RefusedRequestLive = HttpApiMiddleware.layerSchemaErrorTransform(
  RefusedRequest,
  (error) =>
    error.kind === "Body" || error.kind === "ResponseHeaders"
      ? Effect.logError(`an answer does not match the contract: ${error.cause.message}`).pipe(
          Effect.andThen(
            Effect.fail(errorBody("INTERNAL", "The app's answer does not match the contract")),
          ),
        )
      : Effect.fail(
          errorBody(
            "BAD_REQUEST",
            `The request's ${REFUSED_PART[error.kind]} does not match the contract: ${error.cause.message}`.slice(
              0,
              2000,
            ),
          ),
        ),
);

const codeOf = (error: unknown): { readonly code: string; readonly message: string } | null =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  "message" in error &&
  typeof error.message === "string"
    ? { code: error.code, message: error.message }
    : null;

const unavailable = (service: "commander" | "inference", error: unknown) =>
  Effect.logError(`${service} call failed: ${describeFailure(error)}`).pipe(
    Effect.andThen(
      Effect.fail(errorBody("UPSTREAM_UNAVAILABLE", `The ${service} service is unavailable`)),
    ),
  );

/**
 * A contract error of the Commander keeps its status and code. Anything else
 * (a missing binding, a transport failure, an answer outside the contract) is
 * a 502.
 */
const fromCommander = (error: unknown): Effect.Effect<never, SessionError> => {
  const known = codeOf(error);
  switch (known?.code) {
    case "BAD_REQUEST":
      return Effect.fail(errorBody("BAD_REQUEST", known.message));
    case "SESSION_NOT_FOUND":
      return Effect.fail(errorBody("SESSION_NOT_FOUND", known.message));
    case "DECISION_NOT_FOUND":
      return Effect.fail(errorBody("DECISION_NOT_FOUND", known.message));
    case "MATCH_NOT_FOUND":
      return Effect.fail(errorBody("MATCH_NOT_FOUND", known.message));
    case "STALE_EPOCH":
      return Effect.fail(errorBody("STALE_EPOCH", known.message));
    case "TICK_REPLAYED":
      return Effect.fail(errorBody("TICK_REPLAYED", known.message));
    case "GRANT_REQUIRED":
      return Effect.fail(errorBody("GRANT_REQUIRED", known.message));
    case "INTERNAL":
      return Effect.fail(errorBody("INTERNAL", known.message));
    default:
      return unavailable("commander", error);
  }
};

/** The same for a forget, whose 409 is the connected game. */
const fromForget = (error: unknown): Effect.Effect<never, ForgetError> => {
  const known = codeOf(error);
  switch (known?.code) {
    case "BAD_REQUEST":
      return Effect.fail(errorBody("BAD_REQUEST", known.message));
    case "SESSION_NOT_FOUND":
      return Effect.fail(errorBody("SESSION_NOT_FOUND", known.message));
    case "SESSION_CONNECTED":
      return Effect.fail(errorBody("SESSION_CONNECTED", known.message));
    case "INTERNAL":
      return Effect.fail(errorBody("INTERNAL", known.message));
    default:
      return unavailable("commander", error);
  }
};

const ProbeRejectedUpstream = Schema.Struct({
  code: Schema.Literal("PROBE_REJECTED"),
  message: Schema.String,
  probes: Schema.Array(ProbeResult),
});
const isProbeRejected = Schema.is(ProbeRejectedUpstream);

/** The same for inference, whose 409 carries the failing probes. */
const fromInference = (error: unknown): Effect.Effect<never, ModelError> => {
  if (isProbeRejected(error)) {
    return Effect.fail({
      error: { code: "PROBE_REJECTED", message: error.message, probes: error.probes },
    });
  }
  const known = codeOf(error);
  switch (known?.code) {
    case "BAD_REQUEST":
      return Effect.fail(errorBody("BAD_REQUEST", known.message));
    case "MAPPING_CHANGED":
      return Effect.fail(errorBody("MAPPING_CHANGED", known.message));
    case "INTERNAL":
      return Effect.fail(errorBody("INTERNAL", known.message));
    default:
      return unavailable("inference", error);
  }
};

export const MeHandlersLive = HttpApiBuilder.group(AppApi, "me", (handlers) =>
  handlers.handle("get", () =>
    Effect.gen(function* () {
      const owner = yield* Owner;
      return { email: owner.email, role: "owner" as const };
    }),
  ),
);

export const SessionsHandlersLive = HttpApiBuilder.group(AppApi, "sessions", (handlers) =>
  Effect.gen(function* () {
    const commander = yield* Commander;
    const failed = fromCommander;
    return handlers
      .handle("list", () => commander.operator.listSessions().pipe(Effect.catch(failed)))
      .handle("stopAll", () => commander.operator.stopAllAi().pipe(Effect.catch(failed)))
      .handle("get", ({ params }) =>
        commander.operator.getSession({ params }).pipe(Effect.catch(failed)),
      )
      .handle("forget", ({ params }) =>
        commander.operator.forgetSession({ params }).pipe(Effect.catch(fromForget)),
      )
      .handle("grant", ({ params, payload }) =>
        Effect.gen(function* () {
          const owner = yield* Owner;
          return yield* commander.operator
            .grantAi({ params, payload: { ...payload, granted_by: owner.email } })
            .pipe(Effect.catch(failed));
        }),
      )
      .handle("revoke", ({ params }) =>
        commander.operator.revokeAi({ params }).pipe(Effect.catch(failed)),
      )
      .handle("setMode", ({ params, payload }) =>
        commander.operator.setMode({ params, payload }).pipe(Effect.catch(failed)),
      )
      .handle("decisions", ({ params, query }) =>
        commander.operator.listDecisions({ params, query }).pipe(Effect.catch(failed)),
      )
      .handle("commands", ({ params, query }) =>
        commander.operator.listCommands({ params, query }).pipe(Effect.catch(failed)),
      )
      .handle("decision", ({ params }) =>
        commander.operator.getDecision({ params }).pipe(Effect.catch(failed)),
      )
      .handle("endMission", ({ params, payload }) =>
        Effect.gen(function* () {
          const owner = yield* Owner;
          return yield* commander.operator
            .endMission({ params, payload: { ...payload, ended_by: owner.email } })
            .pipe(Effect.catch(failed));
        }),
      )
      .handle("debrief", ({ params }) =>
        commander.operator.getDebrief({ params }).pipe(Effect.catch(failed)),
      )
      .handle("matches", ({ params, query }) =>
        commander.operator.listMatches({ params, query }).pipe(Effect.catch(failed)),
      )
      .handle("match", ({ params }) =>
        commander.operator.getMatch({ params }).pipe(Effect.catch(failed)),
      )
      .handle("rewriteDebrief", ({ params, payload }) =>
        Effect.gen(function* () {
          const owner = yield* Owner;
          return yield* commander.operator
            .rewriteDebrief({ params, payload: { ...payload, requested_by: owner.email } })
            .pipe(Effect.catch(failed));
        }),
      )
      .handle("exportDebrief", ({ params, query: { mission_epoch } }) =>
        Effect.gen(function* () {
          const debrief = yield* (
            mission_epoch === undefined
              ? commander.operator.getDebrief({ params })
              : commander.operator
                  .getMatch({ params: { ...params, mission_epoch } })
                  .pipe(Effect.map((match) => match.debrief))
          ).pipe(Effect.catch(failed));
          const { status, markdown } = debrief;
          if ((status !== "ready" && status !== "failed") || markdown === null) {
            return yield* Effect.fail(errorBody("DEBRIEF_NOT_READY", `The debrief is ${status}`));
          }
          // The decision log in place of the text the model did not write: the file says why, as the page does.
          const text =
            status === "failed" ? `${debriefWriterText(debrief)}\n\n${markdown}` : markdown;
          const name =
            `stavka-debrief-${params.session_id}-${params.faction}-epoch-${debrief.mission_epoch}`.replace(
              /[^A-Za-z0-9._-]+/g,
              "_",
            );
          return HttpServerResponse.text(followsNothing(text), {
            contentType: "text/markdown; charset=utf-8",
            headers: {
              "content-disposition": `attachment; filename="${name}.md"`,
              "cache-control": "no-store",
            },
          });
        }),
      );
  }),
);

export const ModelsHandlersLive = HttpApiBuilder.group(AppApi, "models", (handlers) =>
  Effect.gen(function* () {
    const inference = yield* Inference;
    const failed = fromInference;
    return handlers
      .handle("tiers", () => inference.inference.getTiers().pipe(Effect.catch(failed)))
      .handle("putTiers", ({ payload }) =>
        inference.inference.putTiers({ payload }).pipe(Effect.catch(failed)),
      )
      .handle("probe", ({ payload }) =>
        inference.inference.probe({ payload }).pipe(Effect.catch(failed)),
      )
      .handle("usage", ({ query }) =>
        inference.inference.usage({ query }).pipe(Effect.catch(failed)),
      );
  }),
);
