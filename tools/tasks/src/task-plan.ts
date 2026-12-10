export interface TaskCommand {
  readonly label: string;
  readonly executable: "pnpm";
  readonly arguments: ReadonlyArray<string>;
}

const pnpm = (label: string, ...args: ReadonlyArray<string>): TaskCommand => ({
  label,
  executable: "pnpm",
  arguments: args,
});

/**
 * The `better-tailwindcss` checks against the Stavka app's stylesheet. The
 * rules and the stylesheet entry point live with the app, in
 * `apps/stavka/tailwind.oxlintrc.json`.
 */
export const tailwindLintTask: ReadonlyArray<TaskCommand> = [
  pnpm("Stavka app Tailwind diagnostics", "--filter", "@stavka/app", "run", "lint:tailwind"),
];

/**
 * `pnpm verify`: lint, format check, Tailwind diagnostics, typecheck, build and
 * deterministic unit tests, in that order, stopping at the first failure. It is
 * what CI runs. Never deploys and never calls a provider.
 */
export const verificationTask: ReadonlyArray<TaskCommand> = [
  pnpm("lint", "exec", "vp", "lint", "--deny-warnings"),
  pnpm("format check", "exec", "vp", "fmt", "--check"),
  ...tailwindLintTask,
  pnpm("typecheck", "--recursive", "--if-present", "run", "typecheck"),
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  pnpm("unit tests", "exec", "vp", "test", "--run"),
];

/**
 * After the fixture corpus is checked, every workspace package that defines an
 * `eval:replay` script runs it. That is where a service replays its own
 * recorded sessions; the script must fail on a miss and must not call a
 * provider.
 */
export const workspaceReplayTask: ReadonlyArray<TaskCommand> = [
  pnpm("workspace replay", "--recursive", "--if-present", "run", "eval:replay"),
];

export interface EvalOptions {
  readonly replay: boolean;
  readonly fixtures: string | undefined;
}

export const parseEvalArguments = (args: ReadonlyArray<string>): EvalOptions | string => {
  let replay = false;
  let fixtures: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--") continue;
    if (argument === "--replay") replay = true;
    else if (argument === "--fixtures") {
      fixtures = args[index + 1];
      index += 1;
      if (fixtures === undefined) return "--fixtures needs a directory";
    } else return `unknown eval argument: ${argument}`;
  }
  return { replay, fixtures };
};
