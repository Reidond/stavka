import { CommanderApi } from "@stavka/commander-api";
import { readRevision, revisionRoutes } from "@stavka/inference-api";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { type CallError, type SessionAddress, type SessionCall, Sessions } from "./sessions";

/**
 * Narrows what a session answered to what the endpoint's contract allows.
 * Anything else is a defect on our side, and the contract's word for that is
 * `INTERNAL` — a 5xx, which the addon retries with the same body.
 */
const only =
  <const Codes extends ReadonlyArray<CallError["code"]>>(...codes: Codes) =>
  (error: CallError): Extract<CallError, { readonly code: Codes[number] | "INTERNAL" }> =>
    ((codes as ReadonlyArray<string>).includes(error.code) || error.code === "INTERNAL"
      ? error
      : {
          code: "INTERNAL",
          message: `unexpected ${error.code}: ${error.message}`,
        }) as Extract<CallError, { readonly code: Codes[number] | "INTERNAL" }>;

const gameErrors = only("BAD_REQUEST", "STALE_EPOCH", "TICK_REPLAYED", "GRANT_REQUIRED");
const operatorErrors = only(
  "BAD_REQUEST",
  "SESSION_NOT_FOUND",
  "STALE_EPOCH",
  "TICK_REPLAYED",
  "GRANT_REQUIRED",
);

const forgetErrors = only("BAD_REQUEST", "SESSION_NOT_FOUND", "SESSION_CONNECTED");

const decisionErrors = only(
  "BAD_REQUEST",
  "SESSION_NOT_FOUND",
  "DECISION_NOT_FOUND",
  "STALE_EPOCH",
  "TICK_REPLAYED",
  "GRANT_REQUIRED",
);

const matchErrors = only(
  "BAD_REQUEST",
  "SESSION_NOT_FOUND",
  "MATCH_NOT_FOUND",
  "STALE_EPOCH",
  "TICK_REPLAYED",
  "GRANT_REQUIRED",
);

const game = <Call extends Extract<SessionCall, { readonly body: SessionAddress }>>(call: Call) =>
  Effect.gen(function* () {
    const sessions = yield* Sessions;
    return yield* sessions.call(call.body, call);
  }).pipe(Effect.mapError(gameErrors));

const operator = <Call extends SessionCall>(address: SessionAddress, call: Call) =>
  Effect.gen(function* () {
    const sessions = yield* Sessions;
    return yield* sessions.call(address, call);
  }).pipe(Effect.mapError(operatorErrors));

const GameLive = HttpApiBuilder.group(CommanderApi, "game", (handlers) =>
  handlers
    .handle("connect", ({ payload }) => game({ op: "connect", body: payload }))
    .handle("map", ({ payload }) => game({ op: "map", body: payload }))
    .handle("tick", ({ payload }) => game({ op: "tick", body: payload }))
    .handle("disconnect", ({ payload }) => game({ op: "disconnect", body: payload }))
    .handle("undecoded", ({ payload }) =>
      game({ op: "undecoded", body: payload }).pipe(Effect.mapError(only())),
    ),
);

const OperatorLive = HttpApiBuilder.group(CommanderApi, "operator", (handlers) =>
  handlers
    .handle("listSessions", () =>
      Effect.gen(function* () {
        const sessions = yield* Sessions;
        return yield* sessions.list;
      }).pipe(Effect.mapError(only())),
    )
    .handle("stopAllAi", () =>
      Effect.gen(function* () {
        const sessions = yield* Sessions;
        return yield* sessions.stopAll;
      }).pipe(Effect.mapError(only())),
    )
    .handle("getSession", ({ params }) => operator(params, { op: "getSession" }))
    .handle("forgetSession", ({ params }) =>
      Effect.gen(function* () {
        const sessions = yield* Sessions;
        return yield* sessions.forget(params);
      }).pipe(Effect.mapError(forgetErrors)),
    )
    .handle("grantAi", ({ params, payload }) => operator(params, { op: "grantAi", body: payload }))
    .handle("revokeAi", ({ params }) => operator(params, { op: "revokeAi" }))
    .handle("setMode", ({ params, payload }) =>
      operator(params, { op: "setMode", mode: payload.mode }),
    )
    .handle("getDebrief", ({ params }) => operator(params, { op: "getDebrief" }))
    .handle("listDecisions", ({ params, query }) =>
      operator(params, { op: "listDecisions", page: query }),
    )
    .handle("listCommands", ({ params, query }) =>
      operator(params, { op: "listCommands", page: query }),
    )
    .handle("getDecision", ({ params }) =>
      Effect.gen(function* () {
        const sessions = yield* Sessions;
        return yield* sessions.call(params, { op: "getDecision", decision_id: params.decision_id });
      }).pipe(Effect.mapError(decisionErrors)),
    )
    .handle("listMatches", ({ params, query }) =>
      operator(params, { op: "listMatches", page: query }),
    )
    .handle("getMatch", ({ params }) =>
      Effect.gen(function* () {
        const sessions = yield* Sessions;
        return yield* sessions.call(params, {
          op: "getMatch",
          mission_epoch: params.mission_epoch,
        });
      }).pipe(Effect.mapError(matchErrors)),
    )
    .handle("endMission", ({ params, payload }) =>
      operator(params, { op: "endMission", body: payload }),
    )
    .handle("rewriteDebrief", ({ params, payload }) =>
      operator(params, { op: "rewriteDebrief", body: payload }),
    ),
);

/** `CommanderApi`, implemented. Needs only a `Sessions` service per request. */
export const CommanderRoutes = HttpApiBuilder.layer(CommanderApi).pipe(
  Layer.provide(GameLive),
  Layer.provide(OperatorLive),
  Layer.provide(HttpServer.layerServices),
);

/**
 * `GET /v1/revision`: which commit this Worker was deployed from. It reads the
 * deploy task's variables from the `ConfigProvider` supplied with the request.
 */
export const RevisionRoutes = revisionRoutes(readRevision);

/**
 * One web handler for the whole API; `Sessions` is supplied with each request,
 * and so is the `ConfigProvider` over the Worker's variables.
 */
export const makeWebHandler = () =>
  HttpRouter.toWebHandler(Layer.mergeAll(CommanderRoutes, RevisionRoutes), {
    disableLogger: true,
  });
