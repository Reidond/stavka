import { Console, Effect } from "effect";
import { CliError, CliOutput } from "effect/cli";

import { type CliFailure, failure } from "./failure";
import { printFailure } from "./output";

/** The parser's message on one line, its "Did you mean this?" included. */
const oneLine = (message: string): string => message.replace(/\s*\n\s*/g, " ");

const usageFailure = (error: CliError.CliError): CliFailure => {
  if (error._tag !== "ShowHelp") return failure("usage", "USAGE", oneLine(error.message));
  const { errors } = error;
  const command = error.commandPath.join(" ");
  // The game server's settings choose the ids, so what reads as an unknown flag may be one.
  const mayBeAnId =
    error.commandPath[1] === "session" && errors.some(({ _tag }) => _tag === "UnrecognizedOption");
  return failure(
    "usage",
    "USAGE",
    errors.map((mistake) => oneLine(mistake.message)).join(" "),
    mayBeAnId
      ? `See: ${command} --help\nIf a session id starts with -, put -- before it: ${command} [flags] -- <session> <faction>`
      : `See: ${command} --help`,
  );
};

/**
 * Runs the command line with its mistakes reported like any other failure.
 *
 * On a line it does not understand, the parser prints the whole help on stdout
 * and the mistake on stderr, `--json` or not. Stdout is for answers, so the
 * help is held back here: it is printed when it was asked for (`--help`, or a
 * group with no command), and a mistake is one failure on stderr that names
 * the help to read.
 */
export const reportUsage = <E, R>(
  run: Effect.Effect<void, E | CliError.CliError, R>,
  json: boolean,
) =>
  Effect.suspend(() => {
    const printer = CliOutput.defaultFormatter();
    let help: string | undefined;
    const printHelp = Effect.suspend(() => (help === undefined ? Effect.void : Console.log(help)));
    return run.pipe(
      Effect.provideService(CliOutput.Formatter, {
        ...printer,
        formatHelpDoc: (doc) => (help = printer.formatHelpDoc(doc)),
        formatErrors: () => "",
      }),
      Effect.provideService(Console.Console, {
        ...globalThis.console,
        log: (...parts: ReadonlyArray<unknown>) => {
          if (help === undefined || parts[0] !== help) globalThis.console.log(...parts);
        },
        error: (...parts: ReadonlyArray<unknown>) => {
          if (parts[0] !== "") globalThis.console.error(...parts);
        },
      }),
      Effect.andThen(printHelp),
      Effect.catchIf(CliError.isCliError, (error) => {
        if (error._tag === "ShowHelp" && error.errors.length === 0) return printHelp;
        const mistake = usageFailure(error);
        return Effect.andThen(printFailure(mistake, json), Effect.fail(mistake));
      }),
    );
  });
