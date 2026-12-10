import { Config, Console, Data, Effect, FileSystem, Path } from "effect";

import { captureOutput, type ProcessCommand, runSequentially } from "./run";

/** The modding loop's commands that run on the game host (`PRODUCT.md` section 9.4). */

export const MOD_CHECK_SCRIPT = "host/bin/mod-check";
const AGENT_CONTAINER = "stavka-host-agent";
/** The agent's data directory on the host, relative to the operator's home. */
const HOST_BUILDS = "stavka/agent/builds";
const ADDON_SOURCES = "mods/Stavka/";

export class ModUsageError extends Data.TaggedError("ModUsageError")<{
  readonly message: string;
}> {}

/** The SSH alias of the game host. Tailscale SSH is the developer path to it. */
const hostAlias = Config.string("STAVKA_HOST").pipe(Config.withDefault("silverblue"));

/** Quote one word for the remote shell that `ssh` hands the command line to. */
export const shellQuote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/**
 * Never prompt: a host that wants a password or a browser check fails the
 * task instead of hanging an unattended loop.
 */
const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=15"] as const;

/** Run one host agent command through its CLI in the agent's container. */
export const agentCommand = (
  host: string,
  label: string,
  args: ReadonlyArray<string>,
): ProcessCommand => ({
  label,
  executable: "ssh",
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

/** Copy the addon sources to the host as a build, then install it and wait for the bridge. */
export const modDeployTask = (
  host: string,
  build: string,
  waitSeconds: number,
): ReadonlyArray<ProcessCommand> => [
  {
    label: `Create the build directory on ${host}`,
    executable: "ssh",
    arguments: [...SSH_OPTIONS, host, `mkdir -p ${shellQuote(`${HOST_BUILDS}/${build}`)}`],
  },
  {
    label: `Copy ${ADDON_SOURCES} to ${host} as ${build}`,
    executable: "rsync",
    arguments: [
      "--archive",
      "--delete",
      "--rsh",
      `ssh ${SSH_OPTIONS.join(" ")}`,
      ADDON_SOURCES,
      `${host}:${HOST_BUILDS}/${build}/`,
    ],
  },
  agentCommand(host, `Install ${build} and wait for the bridge`, [
    "install",
    build,
    "--wait",
    String(waitSeconds),
  ]),
];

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

const forwarded = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args[0] === "--" ? args.slice(1) : args;

/**
 * `pnpm mod:check`: hand over to `host/bin/mod-check`, which owns the loop
 * (sync, compile, smoke, one JSON result), and pass its output and exit code
 * through. Without the script the result is `blocked`, on stdout like any other;
 * callers read `status`, not the exit code, to tell a pass from anything else.
 */
export const modCheck = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const script = path.join(repositoryRoot, MOD_CHECK_SCRIPT);
    if (!(yield* fs.exists(script).pipe(Effect.orElseSucceed(() => false)))) {
      const message = `${MOD_CHECK_SCRIPT} is not in this checkout yet; it is built by the host loop work (pull request 20) and lands on main with it`;
      // Exit 0: the one JSON document on stdout is the result, and its status says blocked.
      return yield* Console.log(JSON.stringify(blockedResult(message)));
    }
    yield* runSequentially(repositoryRoot, [
      { label: MOD_CHECK_SCRIPT, executable: script, arguments: forwarded(args) },
    ]);
  });

/** `pnpm mod:deploy [--wait <seconds>]`. */
export const modDeploy = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const rest = forwarded(args);
    let waitSeconds = 120;
    if (rest.length > 0) {
      const value = Number(rest[1]);
      if (
        rest.length !== 2 ||
        rest[0] !== "--wait" ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 300
      ) {
        return yield* new ModUsageError({ message: "usage: pnpm mod:deploy [-- --wait <0-300>]" });
      }
      waitSeconds = value;
    }
    const host = yield* hostAlias;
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
    const build = buildId(commit, changes !== "", Date.now());
    yield* runSequentially(repositoryRoot, modDeployTask(host, build, waitSeconds));
  });

/** `pnpm mod:logs [-- --level all --limit 200 …]`: bounded, filtered, errors only by default. */
export const modLogs = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const host = yield* hostAlias;
    yield* runSequentially(repositoryRoot, [
      agentCommand(host, `Server log from ${host}`, ["logs", ...forwarded(args)]),
    ]);
  });

/** `pnpm mod:doctor`: is the host ready. */
export const modDoctor = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const host = yield* hostAlias;
    yield* runSequentially(repositoryRoot, [agentCommand(host, `Doctor on ${host}`, ["doctor"])]);
  });
