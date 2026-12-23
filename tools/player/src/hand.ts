import { connect, type Socket } from "node:net";

import { Effect, Schema, type Scope } from "effect";

import { HandFailed, NotReady } from "./failure";

/** `client-hand`'s answer to one line of steps (`host/client/hand.py`). */
const Answer = Schema.Struct({
  ok: Schema.Boolean,
  refused: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  done: Schema.optional(
    Schema.Array(
      Schema.Struct({ step: Schema.String, at_utc_ns: Schema.Number, took_ms: Schema.Number }),
    ),
  ),
});

export interface DoneStep {
  readonly step: string;
  readonly at_utc_ns: number;
  readonly took_ms: number;
}

/**
 * The client's keyboard and mouse for as long as the scope lives. What one
 * `act` leaves held (`down w`) stays held for the next; `client-hand` lets go
 * of everything when the connection closes, however this process ends.
 */
export interface Hand {
  readonly act: (
    steps: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<DoneStep>, HandFailed | NotReady>;
}

const gone = (message: string) => new NotReady({ message: `the client's hand: ${message}` });

const opened = (path: string) =>
  Effect.callback<Socket, NotReady>((resume) => {
    const socket = connect(path);
    const refuse = (error: Error) => resume(Effect.fail(gone(error.message)));
    socket.once("error", refuse);
    socket.once("connect", () => {
      socket.off("error", refuse);
      // A later error also closes the socket, and that is what `line` reports.
      socket.on("error", () => {});
      resume(Effect.succeed(socket));
    });
    return Effect.sync(() => socket.destroy());
  });

/** Sends one line and waits for one; interrupted, it hangs up, which stops the steps. */
const line = (socket: Socket, text: string) =>
  Effect.callback<string, NotReady>((resume) => {
    let received = "";
    const read = (chunk: Buffer) => {
      received += chunk.toString("utf8");
      if (!received.includes("\n")) return;
      forget();
      resume(Effect.succeed(received));
    };
    const closed = () => {
      forget();
      resume(Effect.fail(gone("the connection closed")));
    };
    const forget = () => {
      socket.off("data", read);
      socket.off("close", closed);
    };
    if (socket.destroyed) return closed();
    socket.on("data", read);
    socket.on("close", closed);
    socket.write(`${text}\n`);
    return Effect.sync(() => {
      forget();
      socket.destroy();
    });
  });

export type HandFailedOrNotReady = HandFailed | NotReady;

export const openHand = (path: string): Effect.Effect<Hand, NotReady, Scope.Scope> =>
  Effect.acquireRelease(opened(path), (socket) => Effect.sync(() => socket.destroy())).pipe(
    Effect.map((socket) => ({
      act: (steps) =>
        line(socket, JSON.stringify({ steps })).pipe(
          Effect.flatMap((text) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(Answer))(text).pipe(
              Effect.mapError(() => gone(`an answer it does not know: ${text.trim()}`)),
            ),
          ),
          Effect.flatMap((answer) =>
            answer.ok
              ? Effect.succeed(answer.done ?? [])
              : Effect.fail(
                  new HandFailed({
                    message:
                      answer.refused === undefined
                        ? (answer.error ?? "failed")
                        : `${answer.refused}; nothing was done`,
                  }),
                ),
          ),
        ),
    })),
  );
