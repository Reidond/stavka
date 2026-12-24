import { Effect, Schema } from "effect";
import { Command, type GlobalFlag } from "effect/cli";

import type { Operator } from "./client";
import { CliFailure } from "./failure";
import { reportFailure } from "./output";

/** The pages of the web UI, in the order of its navigation; `Shell` is what surrounds them. */
export const PAGES = ["Sessions", "Session", "Models", "Host", "Shell"] as const;
export type Page = (typeof PAGES)[number];

export const PAGE_TITLES: Record<Page, string> = {
  Sessions: "Sessions page",
  Session: "Session page (the war room)",
  Models: "Models page",
  Host: "Host page",
  Shell: "Every page (the shell around the pages)",
};

/** What a command's handler may use. */
export type CommandServices =
  | Operator
  | GlobalFlag.Setting.Identifier<"json">
  | GlobalFlag.Setting.Identifier<"yes">
  | Command.Environment;

/** One command of the CLI and the part of the web UI it stands for. */
export interface OperatorCommand {
  /** `["session", "grant"]` is `stavka session grant`. */
  readonly path: readonly [string] | readonly [string, string];
  readonly page: Page;
  /** The panel, tab, button or dialog of that page the command matches. */
  readonly control: string;
  /** One line for the command lists. */
  readonly summary: string;
  /** More for the command's own help: what it confirms, how it exits. */
  readonly details: ReadonlyArray<string>;
  /** Whether it prints its dialog and asks, or in which case it does. */
  readonly confirms: boolean | string;
  /** The command with its handler, given its full help text. */
  readonly make: (description: string) => Command.Command.Any;
}

/** The session a command was given. */
const OfSession = Schema.Struct({ session: Schema.String, faction: Schema.String });
export type OfSession = typeof OfSession.Type;
const isOfSession = Schema.is(OfSession);

/** A word as a shell must be given it: an id may hold a space or a quote. */
const word = (text: string): string =>
  /^[\w.:-]+$/.test(text) ? text : `'${text.replaceAll("'", String.raw`'\''`)}'`;

const sessionWords = ({ session, faction }: OfSession): string =>
  `${word(session)} ${word(faction)}`;

/** `stavka session rewrite arland OPFOR --epoch 2`: a command of that session, complete. */
export const sessionCommand = (
  name: string,
  of: OfSession,
  ...flags: ReadonlyArray<string>
): string => [`stavka session ${name}`, sessionWords(of), ...flags].join(" ");

/** The failure with the session the command was given, where its hint has `<session> <faction>`. */
const hintOfSession =
  (input: unknown) =>
  (error: CliFailure): CliFailure => {
    const { kind, code, message, hint, detail } = error;
    if (hint === undefined || !isOfSession(input)) return error;
    const words = sessionWords(input);
    return new CliFailure({
      kind,
      code,
      message,
      hint: hint.replaceAll("<session> <faction>", () => words),
      ...(detail === undefined ? {} : { detail }),
    });
  };

export const define = <const Config extends Command.Command.Config>(spec: {
  readonly path: OperatorCommand["path"];
  readonly page: Page;
  readonly control: string;
  readonly summary: string;
  readonly details?: ReadonlyArray<string>;
  readonly confirms?: true | string;
  readonly config: Config;
  readonly run: (
    input: Command.Command.Config.Infer<Config>,
  ) => Effect.Effect<void, CliFailure, CommandServices>;
}): OperatorCommand => ({
  path: spec.path,
  page: spec.page,
  control: spec.control,
  summary: spec.summary,
  details: spec.details ?? [],
  confirms: spec.confirms ?? false,
  make: (description) =>
    Command.make(spec.path[spec.path.length - 1] ?? "", spec.config, (input) =>
      spec.run(input).pipe(Effect.mapError(hintOfSession(input)), Effect.tapError(reportFailure)),
    ).pipe(Command.withDescription(description), Command.withShortDescription(spec.summary)),
});

/** `stavka session grant`, as the user types it. */
export const invocation = (command: Pick<OperatorCommand, "path">): string =>
  `stavka ${command.path.join(" ")}`;
