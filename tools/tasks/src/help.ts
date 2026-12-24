import { CHECK_SCENARIO_NAMES } from "../../../packages/host-api/src/scenarios";

/** What `--help` says about one task. */
interface TaskHelp {
  /** The command from the root of the repository, without its options. */
  readonly command: string;
  readonly purpose: string;
  /** Every option, as `--flag` or `--flag <value>`, with what it does. The task takes no other. */
  readonly options: Readonly<Record<string, string>>;
  /** What running it changes in production, on the game host's server or in a match; `null` for nothing. */
  readonly live: string | null;
}

/**
 * Every task of this package. `cli.ts` takes the names from here, so a task
 * without help does not exist.
 */
export const TASKS = {
  verify: {
    command: "pnpm verify",
    purpose:
      "What CI runs: lint, format, Tailwind, typecheck, operator parity, build and the Tear models, up to the first failure. TEAR_PART=<index>/<total> takes a part of the models.",
    options: {},
    live: null,
  },
  eval: {
    command: "pnpm eval",
    purpose:
      "Replay recorded sessions through the services in this checkout. A miss fails; no provider is called.",
    options: {
      "--replay": "required: replay is the only mode there is",
      "--fixtures <directory>": "also replay the cases of this directory",
    },
    live: null,
  },
  "test-tear": {
    command: "pnpm test:tear",
    purpose: "Bundle the Workers and the host agent and run every Tear model with CI's seed.",
    options: {},
    live: null,
  },
  "lint-tailwind": {
    command: "pnpm lint:tailwind",
    purpose: "Check the Tailwind classes of the Stavka app against its design tokens.",
    options: {},
    live: null,
  },
  parity: {
    command: "pnpm --filter @stavka/tasks parity",
    purpose: "Check that the web UI and the stavka CLI both cover every operator endpoint.",
    options: {},
    live: null,
  },
  "bundle-workers": {
    command: "pnpm --filter @stavka/tasks bundle-workers",
    purpose: "Bundle the three Workers into their dist directories, as a deployment does.",
    options: {},
    live: null,
  },
  "deploy-production": {
    command: "pnpm run deploy:production",
    purpose:
      "Build inference, Commander and the Stavka app from this commit and upload them to Cloudflare in that order. It refuses a commit that is not on origin/main (DEPLOY_ALLOW_UNMERGED=true), uncommitted sources (DEPLOY_ALLOW_DIRTY=true) and another Cloudflare account, and uploads nothing when the checkout changed while it was built.",
    options: {
      "--dry-run": "build and let cf validate all three, on any branch; upload nothing",
    },
    live: "without --dry-run it replaces the three production services",
  },
  "mod-check": {
    command: "pnpm mod:check",
    purpose:
      "Check mods/Stavka on a throwaway game server on the game host (host/bin/mod-check). Prints one JSON document.",
    options: {
      "--scenario <name>": `${CHECK_SCENARIO_NAMES.join(", ")}; default smoke`,
      "--scenarios": "only list the scenarios with their time limits",
      "--timeout <seconds>": "default: the scenario's own limit",
      "--addon <directory>": "a pack of pnpm mod:pack in the place of mods/Stavka",
      "--host <name>": "the game host's SSH name, or local; default: what host/bin/game-host finds",
      "--fail": "make the smoke runner fail on purpose",
      "--groups <n>": "scenario stats: how many squads",
      "--duration <seconds>": "scenario stats: for how long",
      "--ai-limit <n>": "the server's limit of AI characters",
    },
    live: null,
  },
  "mod-deploy": {
    command: "pnpm mod:deploy",
    purpose:
      "Copy mods/Stavka as it is in this checkout to the game host as a build, install it there and wait for its bridge. It refuses uncommitted sources (DEPLOY_ALLOW_DIRTY=true) and a server on which somebody plays (--yes). Prints one JSON document with the build's id. Exits 0 only when the bridge connected; otherwise it says what is known and how to go back. Warns before the upload when the bridge is not connected now, and when the commit is not on origin/main.",
    options: {
      "--wait <seconds>": "0 to 300, how long to wait for the bridge; default 120",
      "--label <text>": "a note of at most 128 characters in the list of builds",
      "--yes": "deploy although somebody is playing: they are dropped",
    },
    live: "it restarts the live game server on the new build, which ends the running match, and starts one that was stopped",
  },
  "mod-logs": {
    command: "pnpm mod:logs",
    purpose:
      "Read logs from the host agent on the game host; errors only unless --level says more.",
    options: {
      "--source <server|check|agent>": "whose log; default server",
      "--level <error|warning|all>": "default error",
      "--limit <n>": "at most this many lines",
      "--since-ms <ms>": "only lines after this Unix time in milliseconds",
      "--contains <text>": "only lines with this text",
      "--run-id <run>": "the check run, with --source check",
    },
    live: null,
  },
  "mod-doctor": {
    command: "pnpm mod:doctor",
    purpose: "Ask the host agent whether the game host is ready.",
    options: {},
    live: null,
  },
  "mod-pack": {
    command: "pnpm mod:pack",
    purpose:
      "Pack mods/Stavka of this commit with Workbench, in the game client on the game host, and check the pack against the commit. Steam has to be signed in there. Publishes nothing.",
    options: {
      "--out <directory>": "a new directory that Git does not take in; default out/pack/<commit>",
    },
    live: null,
  },
  "session-replay": {
    command: "pnpm session:replay",
    purpose:
      'Play a captured engine session against the deployment as the addon would, with the game server\'s credentials from the environment or the files it names (host/README.md, "Session replay"). Prints one JSON document.',
    options: {
      "--capture <name or directory>": "default arma-1.9.0.47, a directory under host/captures",
      "--faction <name>": "the faction to play when the capture holds more than one",
      "--pace <capture|hint|fast>": "default capture: each body at its own time",
      "--session-id replay-<id>": "default: a new one",
      "--origin <url>": "default STAVKA_ORIGIN, or https://stavka.sands.red",
      "--timeout <seconds>": "for each request, at most 120; default 20",
      "--retries <count>": "of one body, 0 to 6; default 3",
    },
    live: "it adds a session called replay-<id> to the deployment; no game takes part",
  },
} as const satisfies Readonly<Record<string, TaskHelp>>;

export type TaskName = keyof typeof TASKS;
const names = Object.keys(TASKS) as ReadonlyArray<TaskName>;

export const isTask = (name: string | undefined): name is TaskName =>
  names.some((task) => task === name);

/** `--help` wins wherever it stands, also in the place of an option's value. */
export const asksForHelp = (args: ReadonlyArray<string>): boolean =>
  args.includes("--help") || args.includes("-h");

const columns = (rows: ReadonlyArray<readonly [string, string]>): ReadonlyArray<string> => {
  const width = Math.max(...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`);
};

export const taskHelp = (name: TaskName): string => {
  const { command, purpose, options, live }: TaskHelp = TASKS[name];
  const rows = [...Object.entries(options), ["--help", "print this and do nothing"] as const];
  return [
    `usage: ${command}${Object.keys(options).length > 0 ? " [options]" : ""}`,
    "",
    purpose,
    "",
    ...columns(rows),
    "",
    `Changes something live: ${live === null ? "no." : `YES: ${live}.`}`,
  ].join("\n");
};

/** Every task in one line, for a call that names none. */
export const overview = (): string =>
  [
    "The tasks of this repository; each explains itself with --help.",
    "",
    ...columns(
      names.map((name) => [TASKS[name].command, TASKS[name].live === null ? "" : "LIVE"] as const),
    ),
  ].join("\n");

/** Why these arguments do not fit the task's options, or `null` when they do. */
export const misfit = (name: TaskName, args: ReadonlyArray<string>): string | null => {
  const takesValue = new Map(
    Object.keys(TASKS[name].options).map((option) => {
      const [flag = "", value] = option.split(" ");
      return [flag, value !== undefined] as const;
    }),
  );
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index] ?? "";
    if (flag === "--") continue;
    const valued = takesValue.get(flag);
    if (valued === undefined) return `there is no option ${flag}`;
    if (!valued) continue;
    index += 1;
    // `--label --dry-run` is a flag somebody hoped for, not a label.
    if (/^(--[a-z].*)?$/.test(args[index] ?? "")) return `${flag} needs a value`;
  }
  return null;
};
