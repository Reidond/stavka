import {
  Acknowledgement,
  decodeConnectRequest,
  decodeDisconnectRequest,
  decodeMapRequest,
  decodeTickRequest,
  EMPTY_REQUEST_BODY,
  encodeConnectResponse,
  encodeGameReply,
  encodeTickResponse,
  type GameBodyError,
  MAX_BODY_BYTES,
} from "@stavka/protocol";
import { Effect, Option } from "effect";
import { type HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { HttpApiBuilder } from "effect/unstable/httpapi";

import { AppApi, CurrentIdentity, errorBody, type GameError } from "../api";
import { authorizeMachine } from "./machine";
import { type AppSettings, type Misconfigured, Settings } from "./settings";
import { Commander, describeFailure } from "./upstream";

const refuse = (error: GameError): Effect.Effect<never, GameError> => Effect.fail(error);

/**
 * The second and third locks on game ingress, after the Access gate: the JWT
 * must be a service token's, and the request must carry the machine bearer.
 * An unset bearer closes ingress with a 503, which the addon retries, rather
 * than a 4xx, which would stop the bridge over a deployment mistake.
 */
const admit = (
  request: HttpServerRequest.HttpServerRequest,
  loadSettings: Effect.Effect<AppSettings, Misconfigured>,
) =>
  Effect.gen(function* () {
    const identity = yield* CurrentIdentity;
    if (!identity.serviceToken) {
      return yield* refuse(
        errorBody("SERVICE_TOKEN_REQUIRED", "Game ingress admits Access service tokens only"),
      );
    }
    const settings = yield* loadSettings.pipe(
      Effect.mapError(() =>
        errorBody("APP_MISCONFIGURED", "The app's Access configuration is incomplete"),
      ),
    );
    if (Option.isNone(settings.gameBearer)) {
      return yield* refuse(
        errorBody("INGRESS_MISCONFIGURED", "The machine bearer is not configured"),
      );
    }
    const authorized = yield* authorizeMachine(
      request.headers["authorization"],
      settings.gameBearer.value,
    );
    if (!authorized) {
      return yield* refuse(
        errorBody("MACHINE_AUTH_REQUIRED", "Game server authorization required"),
      );
    }
  });

/** The request's bytes exactly as sent, whatever media type they were labelled with. */
const readRawBody = (request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      return yield* refuse(errorBody("BODY_TOO_LARGE", `Body exceeds ${MAX_BODY_BYTES} bytes`));
    }
    const buffer = yield* request.arrayBuffer.pipe(
      Effect.mapError(() => errorBody("MALFORMED_BODY", "The request body could not be read")),
    );
    return new Uint8Array(buffer);
  });

const bodyError = (error: GameBodyError): GameError => {
  switch (error._tag) {
    case "EmptyBody":
      return errorBody(EMPTY_REQUEST_BODY, "The request body is empty");
    case "BodyTooLarge":
      return errorBody("BODY_TOO_LARGE", `Body exceeds ${MAX_BODY_BYTES} bytes`);
    case "MalformedBody":
      return errorBody("MALFORMED_BODY", "The request body is not strict UTF-8 JSON");
    case "InvalidMessage":
      return errorBody("INVALID_MESSAGE", error.issue.slice(0, 2000));
  }
};

const hasCode = (error: unknown): error is { readonly code: string; readonly message: string } =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  typeof error.code === "string" &&
  "message" in error &&
  typeof error.message === "string";

/**
 * The Commander's contract errors keep their status and code: a 400 or a 409
 * (`STALE_EPOCH`) stops the bridge on purpose, a 500 is retried. Anything else
 * is the binding failing or answering outside the contract: 502, retried.
 */
const commanderError = (error: unknown): Effect.Effect<never, GameError> => {
  if (hasCode(error)) {
    switch (error.code) {
      case "BAD_REQUEST":
        return refuse(errorBody("BAD_REQUEST", error.message));
      case "STALE_EPOCH":
        return refuse(errorBody("STALE_EPOCH", error.message));
      case "TICK_REPLAYED":
        return refuse(errorBody("TICK_REPLAYED", error.message));
      case "GRANT_REQUIRED":
        return refuse(errorBody("GRANT_REQUIRED", error.message));
      case "INTERNAL":
        return refuse(errorBody("INTERNAL", error.message));
    }
  }
  return Effect.logError(`commander call failed: ${describeFailure(error)}`).pipe(
    Effect.andThen(
      refuse(errorBody("COMMANDER_UNAVAILABLE", "The Commander service is unavailable")),
    ),
  );
};

const replyError = (): GameError =>
  errorBody("INVALID_REPLY", "The Commander's reply is not a valid protocol message");

const reply = (body: string) =>
  HttpServerResponse.text(body, {
    contentType: "application/json",
    headers: { "cache-control": "no-store" },
  });

/** Admit, read the raw bytes, decode strictly, forward, encode the reply. */
const ingress =
  <Message, Reply>(steps: {
    readonly settings: Effect.Effect<AppSettings, Misconfigured>;
    readonly decode: (body: Uint8Array) => Effect.Effect<Message, GameBodyError>;
    readonly forward: (message: NoInfer<Message>) => Effect.Effect<Reply, unknown>;
    readonly encode: (reply: Reply) => Effect.Effect<string, unknown>;
  }) =>
  ({ request }: { readonly request: HttpServerRequest.HttpServerRequest }) =>
    Effect.gen(function* () {
      yield* admit(request, steps.settings);
      const bytes = yield* readRawBody(request);
      const message = yield* steps.decode(bytes).pipe(Effect.mapError(bodyError));
      const result = yield* steps.forward(message).pipe(Effect.catch(commanderError));
      const body = yield* steps.encode(result).pipe(Effect.mapError(replyError));
      return reply(body);
    });

const encodeAcknowledgement = encodeGameReply(Acknowledgement);

export const GameHandlersLive = HttpApiBuilder.group(AppApi, "game", (handlers) =>
  Effect.gen(function* () {
    const commander = yield* Commander;
    const settings = (yield* Settings).get;
    return handlers
      .handleRaw(
        "connect",
        ingress({
          settings,
          decode: decodeConnectRequest,
          forward: (payload) => commander.game.connect({ payload }),
          encode: encodeConnectResponse,
        }),
      )
      .handleRaw(
        "map",
        ingress({
          settings,
          decode: decodeMapRequest,
          forward: (payload) => commander.game.map({ payload }),
          encode: encodeAcknowledgement,
        }),
      )
      .handleRaw(
        "tick",
        ingress({
          settings,
          decode: decodeTickRequest,
          // The client's argument is a union per tick type, so narrow before calling.
          forward: (payload) =>
            payload.type === "full"
              ? commander.game.tick({ payload })
              : commander.game.tick({ payload }),
          encode: encodeTickResponse,
        }),
      )
      .handleRaw(
        "disconnect",
        ingress({
          settings,
          decode: decodeDisconnectRequest,
          forward: (payload) => commander.game.disconnect({ payload }),
          encode: encodeAcknowledgement,
        }),
      );
  }),
);
