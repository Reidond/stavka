import { availableParallelism, freemem } from "node:os";

export interface TaskCommand {
  readonly label: string;
  readonly executable: "pnpm";
  readonly arguments: ReadonlyArray<string>;
  readonly environment?: Readonly<Record<string, string>>;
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

const GIB = 1024 ** 3;

/**
 * How many models run at once. A model mostly waits for its Workers to go
 * quiet, so two per CPU still leave it time, against Tear's own default of one.
 * With its stack of Workers nine of ten take under 0.7 GB, and the largest 1.3
 * (measured on 2026-12-23). `available` is what other work on the machine
 * leaves, such as a game server; 1 GB of it stays free. The limit of 16 is for
 * a large workstation, which does other work as well.
 */
const tearJobs = (cpus: number, available: number): string =>
  String(Math.max(1, Math.min(16, 2 * cpus, Math.floor((available / GIB - 1) / 0.7))));

/**
 * How long Tear lets one step take before it calls the host hung. Its default
 * of 10 s is close for the models whose steps start two or three processes: on
 * a busy machine a sound step has taken more than 20 s. Only a step that hangs
 * gets there, so a passing run is no slower.
 */
const TEAR_STEP_LIMIT_MS = "60000";

/**
 * The Tear models in `tear/`, against the Workers as they are built: the three
 * Workers are bundled with esbuild exactly as the production task bundles them
 * (no Cloudflare tool runs), the host agent the way its image bundles it, then
 * every `*.tear.ts` runs, or only `files` when it names some. The app's client
 * assets come from `build`.
 */
const tearModels = (files: ReadonlyArray<string>): ReadonlyArray<TaskCommand> => [
  pnpm("Worker bundles", "--filter", "@stavka/tasks", "run", "bundle-workers"),
  pnpm("Host agent bundle", "--filter", "@stavka/host-agent", "run", "bundle"),
  {
    ...pnpm(
      "Tear models",
      "--filter",
      "@stavka/tear",
      "exec",
      "tear",
      "test",
      ...files,
      "--seed",
      TEAR_SEED,
      "--runs",
      TEAR_RUNS,
      "--jobs",
      tearJobs(availableParallelism(), freemem()),
    ),
    environment: { TEAR_CALL_TIMEOUT_MS: TEAR_STEP_LIMIT_MS },
  },
];

/** `pnpm test:tear`: builds what the models run against, then runs them. */
export const tearTask: ReadonlyArray<TaskCommand> = [
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  ...tearModels([]),
];

/**
 * The model files of one part of `total`, counted from 0: every `total`-th
 * one, so the parts together are all files whatever is added.
 */
export const tearPart = (
  files: ReadonlyArray<string>,
  index: number,
  total: number,
): ReadonlyArray<string> => files.filter((_file, position) => position % total === index);

/**
 * `pnpm verify`: lint, format check, Tailwind diagnostics, typecheck, operator
 * parity, build and the Tear models, in that order, stopping at the
 * first failure. It is what CI runs, with a part of the model files on each
 * runner. Never deploys and never calls a provider.
 */
export const verificationTask = (files: ReadonlyArray<string>): ReadonlyArray<TaskCommand> => [
  pnpm("lint", "exec", "vp", "lint", "--deny-warnings"),
  pnpm("format check", "exec", "vp", "fmt", "--check"),
  ...tailwindLintTask,
  pnpm("typecheck", "--recursive", "--if-present", "run", "typecheck"),
  ...operatorParityTask,
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  ...tearModels(files),
];

/**
 * Every workspace package that defines an `eval:replay` script runs it. That is
 * where a service replays its own recorded sessions; the script must fail on a
 * miss and when it has no case, and must not call a provider. Without
 * `--if-present`, pnpm fails when no package has the script.
 */
export const workspaceReplayTask: ReadonlyArray<TaskCommand> = [
  pnpm("workspace replay", "--recursive", "run", "eval:replay"),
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
