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
 * How many models run at once. A model waits for its Workers and its processes
 * about as long as it computes, so five on two CPUs keep them busy, against
 * Tear's own default of one per CPU. Nine at once need 0.55 GB each with their
 * stacks of Workers (measured on 2026-12-23). `available` is what other work on
 * the machine leaves, such as a game server; 1 GB of it stays free. The limit
 * of 16 is for a large workstation, which does other work as well.
 */
const tearJobs = (cpus: number, available: number): string =>
  String(
    Math.max(1, Math.min(16, Math.floor(2.5 * cpus), Math.floor((available / GIB - 1) / 0.65))),
  );

/**
 * How long Tear lets one step take before it calls the host hung. Its default
 * of 10 s is close for the CLI's models, whose steps start two processes: on a
 * busy machine a sound step takes longer.
 */
const TEAR_STEP_LIMIT_MS = "30000";

/**
 * The Tear models in `tear/`, against the Workers as they are built: the three
 * Workers are bundled with esbuild exactly as the production task bundles them
 * (no Cloudflare tool runs), the host agent the way its image bundles it, then
 * `files` run, started in that order. The app's client assets come from `build`.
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
export const tearTask = (files: ReadonlyArray<string>): ReadonlyArray<TaskCommand> => [
  pnpm("build", "--recursive", "--if-present", "run", "build"),
  ...tearModels(files),
];

/**
 * The seconds of the models that take much longer than the rest, measured on
 * Boat on 2026-12-24. They say which runner takes a model and when, never
 * whether it runs: an old or a missing number only makes a run longer.
 */
const LONG_MODELS: Readonly<Record<string, number>> = {
  "commander/keeps-playing": 260,
  "app/install-goes-back": 170,
  "app/stop-all-ai": 170,
  "app/live-updates": 160,
  "app/bridge-sides": 160,
  "cli/follow-decisions": 130,
  "app/long-lists": 120,
  "app/script-errors": 110,
  "tasks/replay-notices": 110,
  "app/owner-forms": 110,
  "commander/sergeants-after-stop": 110,
  "player/player": 110,
  "tasks/deploy-settings": 110,
  "tasks/help": 90,
  "app/page-facts": 90,
  "app/lost-answers": 90,
  "tasks/pack": 90,
  "commander/sergeants": 90,
  "app/seat-told": 80,
  "cli/asks-first": 80,
  "app/matches-shown": 80,
  "app/refusal-told": 80,
  "tasks/deploy": 80,
};
const USUAL_SECONDS = 35;

const seconds = (file: string): number =>
  LONG_MODELS[file.replace(/\.tear\.ts$/, "")] ?? USUAL_SECONDS;

/**
 * The model files of one part of `total`, counted from 0, the longest first,
 * so that none of them is left to run alone at the end. Each file goes to the
 * part with the least to do so far: the parts together are all files whatever
 * is added.
 */
export const tearPart = (
  files: ReadonlyArray<string>,
  index: number,
  total: number,
): ReadonlyArray<string> => {
  if (!(total >= 1)) return [];
  const parts = Array.from({ length: total }, () => ({ load: 0, files: [] as Array<string> }));
  for (const file of [...files].sort((a, b) => seconds(b) - seconds(a))) {
    const least = parts.reduce((least, part) => (part.load < least.load ? part : least));
    least.load += seconds(file);
    least.files.push(file);
  }
  return parts[index]?.files ?? [];
};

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
