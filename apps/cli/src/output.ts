import { Console, Effect } from "effect";
import { Flag, GlobalFlag, Prompt } from "effect/unstable/cli";

import { type CliFailure, failure } from "./failure";

/** `--json`: the API's answer as JSON on stdout, for a program to read. */
export const Json = GlobalFlag.setting("json")({
  flag: Flag.boolean("json").pipe(
    Flag.withDescription("Print the operator API's answer as JSON instead of text"),
  ),
});

/** `--yes`: the confirmation a dialog of the web UI asks for, given up front. */
export const Yes = GlobalFlag.setting("yes")({
  flag: Flag.boolean("yes").pipe(
    Flag.withDescription("Confirm a destructive action without being asked"),
  ),
});

/**
 * The answer of a command, on stdout: as text, or with `--json` the value the
 * operator API returned.
 */
export const emit = <A>(value: A, text: (value: A) => string) =>
  Effect.gen(function* () {
    const json = yield* Json;
    yield* Console.log(json ? JSON.stringify(value, null, 2) : text(value));
  });

/**
 * One answer of a command that follows something and prints many, on stdout:
 * with `--json`, one document per line.
 */
export const emitNext = <A>(value: A, text: (value: A) => string) =>
  Effect.gen(function* () {
    const json = yield* Json;
    yield* Console.log(json ? JSON.stringify(value) : text(value));
  });

let readerGone = false;

/** Whether whoever read stdout has closed it: a command that follows has nobody left to print to. */
export const outputClosed = (): boolean => readerGone;

/**
 * A reader may stop early (`stavka … | head -1`). That is not an error of the
 * command: the rest is not printed, and the command ends as it would have.
 */
export const allowClosedOutput = (): void => {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") throw error;
      if (stream === process.stdout) readerGone = true;
    });
  }
};

/**
 * What a dialog or a hint of the web UI says, on stderr: stdout stays the
 * answer alone. With `--json` stderr is JSON too, one document per line:
 * `{ note }` for this, `{ error }` for a failure.
 */
export const explain = (...lines: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const json = yield* Json;
    const note = lines.join("\n");
    yield* Console.error(json ? JSON.stringify({ note }) : note);
  });

/**
 * A failed command, on stderr: in words, or with `--json` as the envelope the
 * operator API itself uses, `{ error: { code, message } }`, with the kind the
 * exit code stands for.
 */
export const printFailure = (error: CliFailure, json: boolean) =>
  Console.error(
    json
      ? JSON.stringify({
          error: {
            code: error.code,
            message: error.message,
            kind: error.kind,
            ...(error.hint === undefined ? {} : { hint: error.hint }),
            ...(error.detail === undefined ? {} : { detail: error.detail }),
          },
        })
      : [
          `${error.message} (${error.code})`,
          ...(error.detail === undefined ? [] : [JSON.stringify(error.detail, null, 2)]),
          ...(error.hint === undefined ? [] : [error.hint]),
        ].join("\n"),
  );

export const reportFailure = (error: CliFailure) =>
  Effect.flatMap(Json, (json) => printFailure(error, json));

/**
 * The confirmation dialog of a destructive action: its title and text are
 * printed, then `--yes` confirms, a terminal is asked, and anything else is
 * refused without sending the request. The question is written to stdout, so
 * a stdout that is a file or a pipe is no terminal to ask on.
 */
export const confirm = (dialog: {
  readonly title: string;
  readonly description: ReadonlyArray<string>;
  /** The dialog's confirm button, as the question. */
  readonly action: string;
}) =>
  Effect.gen(function* () {
    const yes = yield* Yes;
    yield* explain(dialog.title, ...dialog.description);
    if (yes) return;
    if (process.stdin.isTTY !== true || process.stdout.isTTY !== true) {
      return yield* failure(
        "refused",
        "CONFIRMATION_REQUIRED",
        `Not confirmed, so nothing was sent: ${dialog.title}`,
        "Pass --yes to confirm without a prompt.",
      );
    }
    const confirmed = yield* Prompt.run(
      Prompt.confirm({ message: `${dialog.action}?`, initial: false }),
    ).pipe(Effect.catchTag("QuitError", () => Effect.succeed(false)));
    if (!confirmed) {
      return yield* failure("refused", "NOT_CONFIRMED", "Cancelled; nothing was sent.");
    }
  });
