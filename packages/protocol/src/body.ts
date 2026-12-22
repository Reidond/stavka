import { Data, Effect, Schema } from "effect";

import {
  ConnectRequest,
  ConnectResponse,
  DisconnectRequest,
  MapRequest,
  TickRequest,
  TickResponse,
} from "./messages";
import { MAX_BODY_BYTES } from "./primitives";

/**
 * The engine labels every POST `application/x-www-form-urlencoded` although the
 * bytes are JSON. Ingress must accept this media type and must never parse the
 * body as a form.
 */
export const GAME_CONTENT_TYPE = "application/x-www-form-urlencoded" as const;

/** No bytes reached the handler: HTTP 400 with code `EMPTY_REQUEST_BODY`. */
export class EmptyBody extends Data.TaggedError("EmptyBody") {}

/** More than 900,000 bytes: HTTP 413. */
export class BodyTooLarge extends Data.TaggedError("BodyTooLarge")<{
  readonly bytes: number;
}> {}

/** Not UTF-8 or not strict JSON: HTTP 400. */
export class MalformedBody extends Data.TaggedError("MalformedBody")<{
  readonly reason: string;
}> {}

/** Valid JSON that is not the expected protocol v1 message: HTTP 400. */
export class InvalidMessage extends Data.TaggedError("InvalidMessage")<{
  readonly issue: string;
}> {}

export type GameBodyError = EmptyBody | BodyTooLarge | MalformedBody | InvalidMessage;

const strict = { onExcessProperty: "error" } as const;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const encoder = new TextEncoder();

/**
 * What the schema refused, in words. The text quotes the refused value, and
 * writing out a value nested a few thousand levels deep overflows the stack:
 * the message is refused all the same, without the quote.
 */
const issueOf = (error: { readonly message: string }): string => {
  try {
    return String(error.message);
  } catch {
    return "not a protocol v1 message; a value in it is nested too deeply to quote";
  }
};

const decodeMessage =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (input: unknown): Effect.Effect<S["Type"], InvalidMessage> =>
    Schema.decodeUnknownEffect(
      schema,
      strict,
    )(input).pipe(Effect.mapError((error) => new InvalidMessage({ issue: issueOf(error) })));

/**
 * Decode the raw bytes of a game request, whatever media type they were
 * labelled with: size limit, strict UTF-8, strict JSON, then the closed
 * protocol schema (unknown keys are rejected, not stripped).
 */
export const decodeGameBody =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (body: Uint8Array | string): Effect.Effect<S["Type"], GameBodyError> =>
    Effect.gen(function* () {
      const bytes = typeof body === "string" ? encoder.encode(body) : body;
      if (bytes.byteLength === 0) return yield* new EmptyBody();
      if (bytes.byteLength > MAX_BODY_BYTES) {
        return yield* new BodyTooLarge({ bytes: bytes.byteLength });
      }
      const json = yield* Effect.try({
        try: () => JSON.parse(utf8.decode(bytes)) as unknown,
        catch: (cause) =>
          new MalformedBody({ reason: cause instanceof Error ? cause.message : "invalid body" }),
      });
      return yield* decodeMessage(schema)(json);
    });

export const decodeConnectRequest = decodeGameBody(ConnectRequest);
export const decodeMapRequest = decodeGameBody(MapRequest);
export const decodeTickRequest = decodeGameBody(TickRequest);
export const decodeDisconnectRequest = decodeGameBody(DisconnectRequest);

/**
 * Validate a reply against its schema and serialize it, refusing anything the
 * addon would reject on size.
 */
export const encodeGameReply =
  <S extends Schema.Top & { readonly DecodingServices: never }>(schema: S) =>
  (reply: S["Type"]): Effect.Effect<string, InvalidMessage | BodyTooLarge> =>
    Effect.gen(function* () {
      const valid = yield* decodeMessage(schema)(reply);
      const text = JSON.stringify(valid);
      const bytes = encoder.encode(text).byteLength;
      if (bytes > MAX_BODY_BYTES) return yield* new BodyTooLarge({ bytes });
      return text;
    });

export const encodeConnectResponse = encodeGameReply(ConnectResponse);
export const encodeTickResponse = encodeGameReply(TickResponse);
