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
 * The operator API, the web UI and the `stavka` CLI cover the same endpoints:
 * `src/parity.ts`. It runs after the typecheck, which is where a missing entry
 * of the CLI's command table fails first.
 */
export const operatorParityTask: ReadonlyArray<TaskCommand> = [
  pnpm("operator parity", "--filter", "@stavka/tasks", "run", "parity"),
];

/**
 * The seed and the number of trials of every Tear model in `pnpm verify` and
 * CI. Fixed, so a run is the same trials on every machine; a failure prints a
 * replay token.
 */
export const TEAR_SEED = "20261211";
export const TEAR_RUNS = "10";

/**
 * The Tear models in `tear/`, against the Workers as they are built: the app
 * Worker is bundled the way a deploy bundles it (a dry run, nothing uploaded),
 * the host agent the way its image bundles it, then every `*.tear.ts` runs.
 * The service Workers come from `build`.
 */
const tearModels: ReadonlyArray<TaskCommand> = [
  pnpm("Stavka app Worker bundle", "--filter", "@stavka/app", "run", "bundle"),
  pnpm("Host agent bundle", "--filter", "@stavka/host-agent", "run", "bundle"),
  pnpm(
    "Tear models",
    "--filter",
    "@stavka/tear",
    "exec",
    "tear",
    "test",
    "--seed",
    TEAR_SEED,
    "--runs",
    TEAR_RUNS,
  ),
];

/** `pnpm test:tear`: builds what the models run against, then runs them. */
export const tearTask: ReadonlyArray<TaskCommand> = [
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  ...tearModels,
];

/**
 * `pnpm verify`: lint, format check, Tailwind diagnostics, typecheck, operator
 * parity, build, deterministic unit tests and the Tear models, in that order, stopping at the
 * first failure. It is what CI runs. Never deploys and never calls a provider.
 */
export const verificationTask: ReadonlyArray<TaskCommand> = [
  pnpm("lint", "exec", "vp", "lint", "--deny-warnings"),
  pnpm("format check", "exec", "vp", "fmt", "--check"),
  ...tailwindLintTask,
  pnpm("typecheck", "--recursive", "--if-present", "run", "typecheck"),
  ...operatorParityTask,
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  pnpm("unit tests", "exec", "vp", "test", "--run"),
  ...tearModels,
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
