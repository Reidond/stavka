import { Console, Data, Effect, FileSystem, Option, Path } from "effect";

// The one list of check scenarios, read from the contract package's source:
// that module imports nothing, and this package may not depend on the contract.
import {
  CHECK_SCENARIO_NAMES,
  CHECK_SCENARIOS,
  checkScenario,
} from "../../../packages/host-api/src/scenarios";
import { allowDirty, DeployNotReady, uncommitted } from "./deploy";
import { captureOutput, type ProcessCommand, runSequentially } from "./run";

/** The modding loop's commands that run on the game host (`PRODUCT.md` section 9.4). */

export const MOD_CHECK_SCRIPT = "host/bin/mod-check";
const AGENT_CONTAINER = "stavka-host-agent";
/** The agent's data directory on the host, relative to the operator's home. */
const HOST_BUILDS = "stavka/agent/builds";
/** Uploads on their way; the agent skips a name that begins with a dot. */
const HOST_INCOMING = `${HOST_BUILDS}/.incoming`;
export const ADDON_SOURCES = "mods/Stavka/";

export class ModUsageError extends Data.TaggedError("ModUsageError")<{
  readonly message: string;
}> {}

/** The build is installed and its bridge gave up, or the host went back to the build before. */
export class ModBridgeStopped extends Data.TaggedError("ModBridgeStopped")<{
  readonly message: string;
}> {}

/** Somebody is playing on the server that the install would restart. */
export class ModPlayersConnected extends Data.TaggedError("ModPlayersConnected")<{
  readonly message: string;
}> {}

/**
 * The build is installed, the host did not go back, and its bridge is not
 * connected; or nobody can say what became of the build.
 */
export class ModBridgeNotConnected extends Data.TaggedError("ModBridgeNotConnected")<{
  readonly message: string;
}> {}

/**
 * The way to the game host, for `ssh` and for rsync's `--rsh`: SSH to its name
 * (Tailscale SSH is the developer path to it), or this machine when that is
 * `local`. Every command runs from the repository root.
 */
export const HOST_SSH = "host/bin/host-ssh";

/** Where the game host is, by the same rule as the scripts: `local`, or its SSH name. */
export const findHost = (repositoryRoot: string) =>
  captureOutput(repositoryRoot, {
    label: "Find the game host",
    executable: "host/bin/game-host",
    arguments: [],
  });

/** Quote one word for the shell on the host that `host-ssh` hands the command line to. */
export const shellQuote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Never prompt: a host that wants a password or a browser check fails the
 * task instead of hanging an unattended loop. So does a link that went silent,
 * within 15 s, while a command such as an install is waited for.
 */
export const SSH_OPTIONS = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=15",
  "-o",
  "ServerAliveInterval=5",
  "-o",
  "ServerAliveCountMax=3",
] as const;

/** Run one host agent command through its CLI in the agent's container. */
export const agentCommand = (
  host: string,
  label: string,
  args: ReadonlyArray<string>,
): ProcessCommand => ({
  label,
  executable: HOST_SSH,
  arguments: [
    ...SSH_OPTIONS,
    host,
    ["podman", "exec", AGENT_CONTAINER, "host-agent", ...args].map(shellQuote).join(" "),
  ],
});

/** A build id the host agent accepts: commit, state of the tree, and time. */
export const buildId = (commit: string, dirty: boolean, nowMs: number): string => {
  const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, "").slice(0, 15);
  return `b-${stamp}-${commit.slice(0, 12)}${dirty ? "-dirty" : ""}`;
};

/** What an upload records beside the build, for the agent's list of builds. */
export interface BuildSource {
  readonly commit: string;
  readonly dirty: boolean;
  readonly label: string | null;
  readonly uploadedAtMs: number;
}

/** The file the host agent reads as `builds/.meta/<build>.json`. */
export const buildMeta = (source: BuildSource): string =>
  JSON.stringify({
    commit: source.commit,
    dirty: source.dirty,
    label: source.label,
    uploaded_at_ms: source.uploadedAtMs,
  });

/**
 * Copy the addon sources to the host as a build and record where they came
 * from. The agent lists and installs every directory of `builds` whose name is
 * a build id, so the copy goes beside them and takes its place only when it is
 * complete. What an upload that broke off left there goes a day later.
 */
export const modUploadTask = (
  host: string,
  build: string,
  source: BuildSource,
): ReadonlyArray<ProcessCommand> => [
  {
    label: `Prepare the upload on ${host}`,
    executable: HOST_SSH,
    arguments: [
      ...SSH_OPTIONS,
      host,
      [
        `mkdir -p ${shellQuote(HOST_INCOMING)} ${shellQuote(`${HOST_BUILDS}/.meta`)}`,
        `find ${shellQuote(HOST_INCOMING)} -mindepth 1 -maxdepth 1 -cmin +1440 -exec rm -rf {} +`,
      ].join(" && "),
    ],
  },
  {
    label: `Copy ${ADDON_SOURCES} to ${host} as ${build}`,
    executable: "rsync",
    arguments: [
      "--archive",
      "--delete",
      // Workbench writes its index beside the sources and Git ignores it: it is in no commit.
      "--exclude",
      "*.rdb",
      "--rsh",
      `${HOST_SSH} ${SSH_OPTIONS.join(" ")}`,
      ADDON_SOURCES,
      `${host}:${HOST_INCOMING}/${build}/`,
    ],
  },
  {
    label: `Add ${build} to the builds on ${host}`,
    executable: HOST_SSH,
    arguments: [
      ...SSH_OPTIONS,
      host,
      [
        `printf %s ${shellQuote(buildMeta(source))} > ${shellQuote(`${HOST_BUILDS}/.meta/${build}.json`)}`,
        `mv -T ${shellQuote(`${HOST_INCOMING}/${build}`)} ${shellQuote(`${HOST_BUILDS}/${build}`)}`,
      ].join(" && "),
    ],
  },
];

/** Ask the agent to install an uploaded build and wait for the bridge. */
export const modInstallCommand = (host: string, build: string, waitSeconds: number) =>
  agentCommand(host, `Install ${build} and wait for the bridge`, [
    "install",
    build,
    "--wait",
    String(waitSeconds),
  ]);

type JsonObject = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const property = (value: unknown, key: string): unknown =>
  isObject(value) ? value[key] : undefined;

/** The one JSON document of an agent's command; `null` when it did not answer with one. */
const answered = (output: string | null): JsonObject | null => {
  try {
    const value: unknown = output === null ? null : JSON.parse(output);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
};

/**
 * What became of a build when its install command failed or gave no answer. The
 * agent goes on without its caller, and it records an install it broke off as
 * `failed` though the server may run the build by then. So its record
 * (`install-state`) and what the server runs (`status`) decide, and what they
 * do not say is `not_known`.
 */
export const installFound = (
  build: string,
  progress: JsonObject | null,
  server: JsonObject | null,
): JsonObject => {
  const unknown = (why: string): JsonObject => ({
    status: "not_known",
    message: `it is not known what became of ${build}: ${why}. Look with: pnpm stavka host install-status, and pnpm stavka host status`,
  });
  if (progress === null) return unknown("the host agent does not say");
  const install = property(progress, "install");
  if (!isObject(install) || install["build"] !== build) {
    return {
      status: "not_installed",
      message: `${build} is on the host but the agent did not install it; its error is on standard error`,
    };
  }
  if (install["status"] === "running") return unknown("the host agent is still installing it");
  const runs = property(server, "addon_build");
  return install["status"] === "failed" && (typeof runs !== "string" || runs === build)
    ? unknown(`the host agent broke off (${String(install["message"])}) and may have installed it`)
    : { ...install, server };
};

/**
 * Why the bridge of an installed build stopped, from the agent's install
 * result, or `null` when it did not stop. The agent ends its wait as soon as
 * the server log says the bridge stopped and gives the reason in `message`.
 */
export const bridgeStopped = (document: unknown): string | null => {
  const bridge = property(property(document, "server"), "bridge");
  if (property(bridge, "state") !== "stopped") return null;
  const message = property(document, "message");
  if (typeof message === "string" && message !== "") return message;
  const status = property(bridge, "stopped_http_status");
  return typeof status === "number"
    ? `The bridge stopped after HTTP ${status}.`
    : "The bridge stopped; read the server log (pnpm mod:logs).";
};

/** Why the build is not what the server runs now: the host went back to the one before. */
export const takenBack = (document: unknown): string | null => {
  if (property(document, "status") !== "failed") return null;
  const message = property(document, "message");
  return typeof message === "string" ? message : "the agent gave no reason";
};

/** What the game server ran when the task began, from the agent's `status`. */
export interface ServerBefore {
  readonly state: string;
  readonly build: string | null;
  /** The state of its bridge; `null` when the server had none. */
  readonly bridge: string | null;
  /** How many are playing; `null` when the agent did not say. */
  readonly players: number | null;
}

/** The agent's `status`; `null` when the agent did not answer with a status. */
export const serverBefore = (status: JsonObject | null): ServerBefore | null => {
  const state = property(status, "state");
  if (typeof state !== "string") return null;
  const build = property(status, "addon_build");
  const bridge = property(property(status, "bridge"), "state");
  const players = property(status, "player_count");
  return {
    state,
    build: typeof build === "string" ? build : null,
    bridge: typeof bridge === "string" ? bridge : null,
    players: typeof players === "number" ? players : null,
  };
};

const isUp = (state: string): boolean => state === "running" || state === "starting";

const HOW_IT_ENDS =
  "If the new build's bridge does not connect, the host agent will not go back by itself: it has no connected bridge to compare with. The build then stays and this task ends with an error.";

/**
 * What to say before the upload when the agent will have nothing to compare
 * the new build's bridge with (`host/agent/README.md`, "The way back from a
 * build that does not work"); `null` when its bridge is connected now.
 */
export const noWayBack = (host: string, before: ServerBefore | null): string | null => {
  if (before === null) {
    return `the host agent on ${host} did not say what the game server runs now, so it is not known whether anybody is playing, nor whether it would go back from a build whose bridge does not connect.`;
  }
  if (!isUp(before.state)) {
    return `the game server on ${host} is not up now (${before.state}).${
      before.state === "missing" ? "" : " The install starts it."
    } ${HOW_IT_ENDS}`;
  }
  return before.bridge === "connected"
    ? null
    : `the bridge on ${host} is not connected now (${before.bridge ?? "no bridge"}${
        before.build === null ? "" : `, build ${before.build}`
      }). ${HOW_IT_ENDS}`;
};

/** Whom the install drops, in the words of `stavka host restart`; `null` when nobody is playing. */
export const dropped = (host: string, before: ServerBefore | null): string | null => {
  if (before === null || !isUp(before.state) || before.players === 0) return null;
  const { players } = before;
  return players === null
    ? `the host agent on ${host} does not know how many are playing. The install restarts the server: anyone connected is dropped and the running mission ends.`
    : `the install restarts the server on ${host}: ${players} connected player${
        players === 1 ? " is" : "s are"
      } dropped and the running mission ends.`;
};

/**
 * What is known of a build that is installed and whose bridge is not
 * connected, and how to put the build before it back; `null` when the agent
 * says the bridge connected. The agent answers `installed` when it had nothing
 * to compare with or was told not to wait, and does not go back then. An
 * answer that is neither is given as it is.
 */
export const notConnected = (
  document: unknown,
  build: string,
  before: ServerBefore | null,
  waitSeconds: number,
): string | null => {
  const status = property(document, "status");
  if (status === "connected") return null;
  const message = property(document, "message");
  if (status !== "installed") {
    return typeof message === "string" && message !== ""
      ? message
      : `the agent did not say what became of ${build}`;
  }
  const server = property(document, "server");
  const state = property(server, "state");
  const bridge = property(property(server, "bridge"), "state");
  return [
    `${build} is installed and its bridge is not connected: the server is ${
      typeof state === "string" ? state : "in a state the agent did not name"
    }, its bridge ${typeof bridge === "string" ? bridge : "not there"}${
      waitSeconds === 0 ? "; nothing was waited for (--wait 0)" : ""
    }.`,
    ...(typeof message === "string" && message !== "" ? [message] : []),
    before === null
      ? "What the server ran before is not known."
      : `Before the install the server was ${before.state}${
          before.build === null ? "" : ` on ${before.build}`
        }, its bridge ${before.bridge ?? "not there"}.`,
    "The host agent did not go back.",
    before !== null && before.build !== null && before.build !== build
      ? `To put that build back, with nobody on the server: pnpm stavka host install ${before.build} --wait-seconds 180`
      : "The builds that can be installed: pnpm stavka host builds",
  ].join(" ");
};

/** The result `pnpm mod:check` prints when it cannot run at all. */
export const blockedResult = (message: string) => ({
  status: "blocked" as const,
  message,
  source_hash: null,
  game_version: null,
  diagnostics: [],
  assertions: [],
  timings: [],
});

export const forwarded = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args[0] === "--" ? args.slice(1) : args;

const CHECK_USAGE = `usage: pnpm mod:check [-- --scenario <${CHECK_SCENARIO_NAMES.join("|")}>] [--timeout <seconds>] [other host/bin/mod-check options]
       pnpm mod:check -- --scenarios`;

/**
 * The arguments `host/bin/mod-check` gets for `pnpm mod:check`'s own: the
 * scenario must be one of the list, and a run with no `--timeout` gets the
 * scenario's limit, so a long scenario is not cut at the script's default.
 * `"list"` asks for the list itself; any other string is a usage error.
 */
export const checkArguments = (args: ReadonlyArray<string>): ReadonlyArray<string> | string => {
  if (args.length === 1 && args[0] === "--scenarios") return "list";
  const at = args.indexOf("--scenario");
  const name = at < 0 ? "smoke" : (args[at + 1] ?? "");
  const scenario = checkScenario(name);
  if (scenario === undefined) {
    return `${name === "" ? "--scenario needs a name" : `no scenario ${name}`}\n${CHECK_USAGE}`;
  }
  return args.includes("--timeout")
    ? args
    : [...args, "--timeout", String(scenario.timeout_seconds)];
};

/**
 * `pnpm mod:check`: hand over to `host/bin/mod-check`, which owns the loop
 * (sync, run the scenario, one JSON result), and pass its output and exit code
 * through. Without the script the result is `blocked`, on stdout like any other;
 * callers read `status`, not the exit code, to tell a pass from anything else.
 */
export const modCheck = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const forwardedArguments = checkArguments(forwarded(args));
    if (forwardedArguments === "list") {
      return yield* Console.log(JSON.stringify({ scenarios: CHECK_SCENARIOS }));
    }
    if (typeof forwardedArguments === "string") {
      return yield* new ModUsageError({ message: forwardedArguments });
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const script = path.join(repositoryRoot, MOD_CHECK_SCRIPT);
    if (!(yield* fs.exists(script).pipe(Effect.orElseSucceed(() => false)))) {
      const message = `${MOD_CHECK_SCRIPT} is missing from this checkout`;
      // Exit 0: the one JSON document on stdout is the result, and its status says blocked.
      return yield* Console.log(JSON.stringify(blockedResult(message)));
    }
    yield* runSequentially(repositoryRoot, [
      { label: MOD_CHECK_SCRIPT, executable: script, arguments: forwardedArguments },
    ]);
  });

const DEPLOY_USAGE = "usage: pnpm mod:deploy [-- --wait <0-300>] [--label <text>] [--yes]";

/** `--wait`, `--label` and `--yes` of `pnpm mod:deploy`; a string is a usage error. */
export const parseDeployArguments = (
  given: ReadonlyArray<string>,
):
  | { readonly waitSeconds: number; readonly label: string | null; readonly yes: boolean }
  | string => {
  const args = given.filter((word) => word !== "--yes");
  const yes = args.length < given.length;
  let waitSeconds = 120;
  let label: string | null = null;
  if (args.length % 2 !== 0) return DEPLOY_USAGE;
  for (let index = 0; index < args.length; index += 2) {
    const value = args[index + 1] ?? "";
    if (args[index] === "--wait") {
      const seconds = Number(value);
      if (value.trim() === "" || !Number.isInteger(seconds) || seconds < 0 || seconds > 300) {
        return DEPLOY_USAGE;
      }
      waitSeconds = seconds;
    } else if (args[index] === "--label") {
      const trimmed = value.trim();
      if (trimmed === "" || trimmed.length > 128) return DEPLOY_USAGE;
      label = trimmed;
    } else return DEPLOY_USAGE;
  }
  return { waitSeconds, label, yes };
};

/**
 * `pnpm mod:deploy [-- --wait <seconds>] [--label <text>] [--yes]`. Prints one JSON
 * document carrying the id of the build it uploaded. The agent's install
 * applies the host's retention rule to older builds. The task succeeds only
 * when the agent says the bridge connected. When the bridge of the installed
 * build stopped, or the host went back to the build before, the document is
 * printed as usual and the task then fails with the reason, without waiting
 * out `--wait`; so it does when the build is installed and its bridge is not
 * connected, with what is known and how to go back. Before the upload it says
 * when the agent would not go back by itself, and when the commit is not on
 * `origin/main`. Addon sources with uncommitted or untracked files are refused,
 * as `deploy:production` refuses its own, unless `DEPLOY_ALLOW_DIRTY=true`; so
 * is a server on which somebody plays, unless `--yes`. When the install command
 * fails, the agent is asked what became of the build before anything is said.
 */
export const modDeploy = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const options = parseDeployArguments(forwarded(args));
    if (typeof options === "string") return yield* new ModUsageError({ message: options });
    const host = yield* findHost(repositoryRoot);
    const commit = yield* captureOutput(repositoryRoot, {
      label: "Read the commit",
      executable: "git",
      arguments: ["rev-parse", "HEAD"],
    });
    const changes = yield* captureOutput(repositoryRoot, {
      label: "Read the state of the addon sources",
      executable: "git",
      arguments: ["status", "--porcelain", "--", ADDON_SOURCES],
    });
    if (changes !== "") {
      if (!(yield* allowDirty)) {
        return yield* new DeployNotReady({ problems: [uncommitted("the addon sources", changes)] });
      }
      yield* Console.error(
        `\nWARNING: DEPLOY_ALLOW_DIRTY is set and the addon sources are dirty. The game server will run an addon that is not commit ${commit.slice(0, 12)}.`,
      );
    }
    const merged = yield* captureOutput(repositoryRoot, {
      label: "Look for the commit on origin/main",
      executable: "git",
      arguments: ["merge-base", "--is-ancestor", "HEAD", "refs/remotes/origin/main"],
    }).pipe(Effect.option);
    if (Option.isNone(merged)) {
      yield* Console.error(
        `\nWARNING: commit ${commit.slice(0, 12)} is not on origin/main, as far as this checkout has fetched.`,
      );
    }
    const ask = (label: string, command: string) =>
      captureOutput(repositoryRoot, agentCommand(host, label, [command])).pipe(
        Effect.option,
        Effect.map((output) => answered(Option.getOrNull(output))),
      );
    const before = serverBefore(yield* ask(`Read what the server on ${host} runs now`, "status"));
    const drops = dropped(host, before);
    if (drops !== null) {
      if (typeof before?.players === "number" && !options.yes) {
        return yield* new ModPlayersConnected({
          message: `${drops} Nothing was uploaded. Run it again with --yes to deploy all the same`,
        });
      }
      yield* Console.error(`\nWARNING: ${drops}`);
    }
    const warning = noWayBack(host, before);
    if (warning !== null) yield* Console.error(`\nWARNING: ${warning}`);
    const now = Date.now();
    const source: BuildSource = {
      commit,
      dirty: changes !== "",
      label: options.label,
      uploadedAtMs: now,
    };
    const build = buildId(commit, source.dirty, now);
    yield* runSequentially(repositoryRoot, modUploadTask(host, build, source));
    const install = modInstallCommand(host, build, options.waitSeconds);
    yield* Console.error(`\n> ${install.label}`);
    const installed = yield* Effect.result(captureOutput(repositoryRoot, install));
    const found =
      (installed._tag === "Success" ? answered(installed.success) : null) ??
      installFound(
        build,
        yield* ask(`Ask what became of ${build}`, "install-state"),
        yield* ask(`Read what the server on ${host} runs now`, "status"),
      );
    // The one document: the build and its source, with what the agent says of the install.
    const document = { ...found, build, commit, dirty: source.dirty, label: source.label };
    yield* Console.log(JSON.stringify(document));
    if (installed._tag === "Failure" && found["status"] === "not_installed") {
      return yield* Effect.fail(installed.failure);
    }
    const back = takenBack(document);
    if (back !== null) {
      return yield* new ModBridgeStopped({ message: `${build} was not installed: ${back}` });
    }
    const stopped = bridgeStopped(document);
    if (stopped !== null) {
      return yield* new ModBridgeStopped({
        message: `${build} is installed and the server restarted on it, but ${stopped}`,
      });
    }
    const open = notConnected(document, build, before, options.waitSeconds);
    if (open !== null) return yield* new ModBridgeNotConnected({ message: open });
  });

/** `pnpm mod:logs [-- --level all --limit 200 …]`: bounded, filtered, errors only by default. */
export const modLogs = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const host = yield* findHost(repositoryRoot);
    yield* runSequentially(repositoryRoot, [
      agentCommand(host, `Server log from ${host}`, ["logs", ...forwarded(args)]),
    ]);
  });

/** `pnpm mod:doctor`: is the host ready. */
export const modDoctor = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const host = yield* findHost(repositoryRoot);
    yield* runSequentially(repositoryRoot, [agentCommand(host, `Doctor on ${host}`, ["doctor"])]);
  });
