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
 * What a dialog or a hint of the web UI says, on stderr: stdout stays the
 * answer alone, so `--json` output is always one JSON document.
 */
export const explain = (...lines: ReadonlyArray<string>) => Console.error(lines.join("\n"));

/**
 * A failed command, on stderr: in words, or with `--json` as the envelope the
 * operator API itself uses, `{ error: { code, message } }`, with the kind the
 * exit code stands for.
 */
export const reportFailure = (error: CliFailure) =>
  Effect.gen(function* () {
    const json = yield* Json;
    if (json) {
      return yield* Console.error(
        JSON.stringify(
          {
            error: {
              code: error.code,
              message: error.message,
              kind: error.kind,
              ...(error.hint === undefined ? {} : { hint: error.hint }),
              ...(error.detail === undefined ? {} : { detail: error.detail }),
            },
          },
          null,
          2,
        ),
      );
    }
    yield* Console.error(
      [
        `${error.message} (${error.code})`,
        ...(error.detail === undefined ? [] : [JSON.stringify(error.detail, null, 2)]),
        ...(error.hint === undefined ? [] : [error.hint]),
      ].join("\n"),
    );
  });

/**
 * The confirmation dialog of a destructive action: its title and text are
 * printed, then `--yes` confirms, a terminal is asked, and anything else is
 * refused without sending the request.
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
    if (process.stdin.isTTY !== true) {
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
