import { Console, Effect } from "effect";
import { Flag, GlobalFlag, Prompt } from "effect/cli";

import { type CliFailure, failure } from "./failure";

/** `--json`: the API's answer as JSON on stdout, for a program to read. */
export const Json = GlobalFlag.Setting("json")({
  flag: Flag.Boolean("json").pipe(
    Flag.withDescription("Print the operator API's answer as JSON instead of text"),
    Flag.withDefault(false),
  ),
});

/** `--yes`: the confirmation a dialog of the web UI asks for, given up front. */
export const Yes = GlobalFlag.Setting("yes")({
  flag: Flag.Boolean("yes").pipe(
    Flag.withDescription("Confirm a destructive action without being asked"),
    Flag.withDefault(false),
  ),
});

/**
 * What is printed holds text the CLI did not write: lines of the game server's
 * log, ids and names from the game, what a model answered. A terminal obeys
 * the control characters in it (an escape sequence retitles the window, clears
 * the screen, writes the clipboard, or writes over lines already shown), so
 * each one but the line feed and the tab is printed as its escape instead. So
 * are the characters that turn the direction of the text after them (U+202A to
 * U+202E, U+2066 to U+2069), which show a line in another order than it has.
 * Words in a right-to-left script need none of them.
 */
const escaped = (text: string, escape: (code: number) => string): string =>
  text.replaceAll(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (character) =>
    character === "\n" || character === "\t" ? character : escape(character.charCodeAt(0)),
  );

const unicodeEscape = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;

/** Text for a person: `\x1b` where an escape character was, `\u202e` for one above U+00FF. */
const shown = (text: string): string =>
  escaped(text, (code) =>
    code > 0xff ? unicodeEscape(code) : `\\x${code.toString(16).padStart(2, "0")}`,
  );

/**
 * A JSON document: `JSON.stringify` leaves the delete character, U+0080 to
 * U+009F and those of direction as they are. They are only ever inside its
 * strings, where `\u009b` reads back as the same character.
 */
const asJson = (value: unknown, space?: number): string =>
  escaped(JSON.stringify(value, null, space), unicodeEscape);

/**
 * The answer of a command, on stdout: as text, or with `--json` the value the
 * operator API returned.
 */
export const emit = <A>(value: A, text: (value: A) => string) =>
  Effect.gen(function* () {
    const json = yield* Json;
    yield* Console.log(json ? asJson(value, 2) : shown(text(value)));
  });

/**
 * One answer of a command that follows something and prints many, on stdout:
 * with `--json`, one document per line.
 */
export const emitNext = <A>(value: A, text: (value: A) => string) =>
  Effect.gen(function* () {
    const json = yield* Json;
    yield* Console.log(json ? asJson(value) : shown(text(value)));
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
    yield* Console.error(json ? asJson({ note }) : shown(note));
  });

/**
 * A failed command, on stderr: in words, or with `--json` as the envelope the
 * operator API itself uses, `{ error: { code, message } }`, with the kind the
 * exit code stands for.
 */
export const printFailure = (error: CliFailure, json: boolean) =>
  Console.error(
    json
      ? asJson({
          error: {
            code: error.code,
            message: error.message,
            kind: error.kind,
            ...(error.hint === undefined ? {} : { hint: error.hint }),
            ...(error.detail === undefined ? {} : { detail: error.detail }),
          },
        })
      : shown(
          [
            `${error.message} (${error.code})`,
            ...(error.detail === undefined ? [] : [JSON.stringify(error.detail, null, 2)]),
            ...(error.hint === undefined ? [] : [error.hint]),
          ].join("\n"),
        ),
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
      Prompt.Confirm({ message: `${dialog.action}?`, initial: false }),
    ).pipe(Effect.catchTag("QuitError", () => Effect.succeed(false)));
    if (!confirmed) {
      return yield* failure("refused", "NOT_CONFIRMED", "Cancelled; nothing was sent.");
    }
  });
