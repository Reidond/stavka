import { Console, Data, Effect, FileSystem, Path } from "effect";

// The one list of check scenarios, read from the contract package's source:
// that module imports nothing, and this package may not depend on the contract.
import {
  CHECK_SCENARIO_NAMES,
  CHECK_SCENARIOS,
  checkScenario,
} from "../../../packages/host-api/src/scenarios";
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
 * task instead of hanging an unattended loop.
 */
export const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"] as const;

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

/**
 * The one document `pnpm mod:deploy` prints once the build is on the host:
 * the build id and its source, with the agent's install result, or with
 * `not_installed` when the agent did not install it.
 */
export const deployDocument = (
  build: string,
  source: BuildSource,
  installOutput: string | null,
) => {
  const uploaded = { build, commit: source.commit, dirty: source.dirty, label: source.label };
  let result: unknown = null;
  try {
    result = installOutput === null ? null : JSON.parse(installOutput);
  } catch {
    result = null;
  }
  return typeof result === "object" && result !== null && !Array.isArray(result)
    ? { ...result, ...uploaded }
    : {
        ...uploaded,
        status: "not_installed" as const,
        message: `${build} is on the host but the agent did not install it; its error is on standard error`,
      };
};

const property = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)[key]
    : undefined;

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
      const message = `${MOD_CHECK_SCRIPT} is not in this checkout yet; it is built by the host loop work (pull request 20) and lands on main with it`;
      // Exit 0: the one JSON document on stdout is the result, and its status says blocked.
      return yield* Console.log(JSON.stringify(blockedResult(message)));
    }
    yield* runSequentially(repositoryRoot, [
      { label: MOD_CHECK_SCRIPT, executable: script, arguments: forwardedArguments },
    ]);
  });

const DEPLOY_USAGE = "usage: pnpm mod:deploy [-- --wait <0-300>] [--label <text>]";

/** `--wait` and `--label` of `pnpm mod:deploy`; a string is a usage error. */
export const parseDeployArguments = (
  args: ReadonlyArray<string>,
): { readonly waitSeconds: number; readonly label: string | null } | string => {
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
  return { waitSeconds, label };
};

/**
 * `pnpm mod:deploy [-- --wait <seconds>] [--label <text>]`. Prints one JSON
 * document carrying the id of the build it uploaded. The agent's install
 * applies the host's retention rule to older builds. When the bridge of the
 * installed build stopped, or the host went back to the build before, the
 * document is printed as usual and the task then fails with the reason,
 * without waiting out `--wait`.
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
    const output = installed._tag === "Success" ? installed.success : null;
    const document = deployDocument(build, source, output);
    yield* Console.log(JSON.stringify(document));
    if (installed._tag === "Failure") return yield* Effect.fail(installed.failure);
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
