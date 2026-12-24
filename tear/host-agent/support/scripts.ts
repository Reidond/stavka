// The operator's host scripts (`host/bin`, `host/reforger/run-check.sh`) as a
// Tear host: each action runs one as a process, with a `PATH` whose `ssh` runs
// the remote command line here, in a home directory of the trial's own, whose
// `rsync` copies through the command it is given for that, as the real one
// does, and whose `podman` is a stand-in that keeps its containers in a file.
// The link `ssh` stands for can drop, and an operator on the game host has
// none. Nothing is imported from the repository.
import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const HOST = fileURLToPath(new URL("../../../host", import.meta.url));

/**
 * Where the operator is (`host/README.md` "Where the commands run"): at a
 * developer machine whose `STAVKA_HOST` names the game host; on the game host,
 * which has the host agent's unit and where `ssh` reaches nothing; on a new
 * host, which has no unit yet and says `local`; or at a machine that is not the
 * host and does not say where it is.
 */
export type Desk = "away" | "on-the-host" | "new-host" | "nowhere";

/**
 * The link while `mod-check` runs its check: it holds; it drops, so the check
 * finishes on the host with nobody to print to; it is gone before the check
 * starts; there is none, because the operator is on the host; or nobody said
 * where the host is.
 */
export type Link = "holds" | "drops" | "is-gone" | "none" | "nowhere";

/**
 * What somebody else has on the host when the script starts: a container that
 * runs, or a `mod-check` that holds the host lock and whose container is not
 * there yet.
 */
export type Other = "none" | "server" | "agent-check" | "mod-check" | "mod-check-begins";

export type Script =
  | {
      readonly script: "mod-check";
      readonly link: Link;
      readonly verdict: "passed" | "failed";
      /** Whether it is given a pack to check (`--addon`) in the place of the checkout's addon. */
      readonly pack: boolean;
      readonly other: Other;
    }
  | {
      readonly script: "install-game";
      readonly link: "holds" | "none" | "nowhere";
      readonly other: Other;
    };

export interface Ran {
  readonly exit: number | null;
  /** The JSON document on standard output; `null` when there is not exactly one. */
  readonly document: { readonly status?: unknown; readonly reason?: unknown } | null;
  /** The containers there were before the script and are not there after it. */
  readonly removed: ReadonlyArray<string>;
  /** The containers that used the game volume while the game was installed; `null` when it was not. */
  readonly installedUnder: ReadonlyArray<string> | null;
  /** What the script asked of the host's units, one `systemctl` command a line. */
  readonly units: ReadonlyArray<string>;
  /** The run directories on the host after the script. */
  readonly runs: ReadonlyArray<string>;
  /**
   * Whether the sources the host agent had when the script began are still as
   * they were, under whatever name: a check of the agent has them mounted.
   */
  readonly mountedStay: boolean;
  /** What the agent's `sources` and `tools` are now: this checkout's addons, or those of yesterday. */
  readonly agentHas: "checkout" | "yesterday" | "another";
  /** Which playable addon the check's container had; `null` when none ran. */
  readonly checked: "pack" | "checkout" | "another" | null;
}

/** The runs on the host before the first script: this many finished ones, newer than two others. */
const FINISHED = 21;
/** A run of another caller that has no result yet: it waits for its turn. */
export const WAITING = "waiting";
/** A run that ended two days ago without a result. */
export const ABANDONED = "abandoned";

/** Runs the remote command line, or loses the link to it (`TEAR_LINK`). The game host runs no SSH server. */
export const SSH = `#!/usr/bin/env node
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
while (args[0]?.startsWith("-")) args.splice(0, args[0] === "-o" || args[0] === "-O" ? 2 : 1);
const command = args.slice(1).join(" ");
const link = command.includes("bin/run-check --run-id") ? process.env.TEAR_LINK : "holds";
if (link === "is-gone" || args[0] !== "host") process.exit(255);
const child = spawn("bash", ["-c", command], {
  cwd: process.env.HOME, stdio: ["inherit", link === "drops" ? "pipe" : "inherit", "inherit"],
});
child.stdout?.destroy();
child.on("close", (code) => process.exit(link === "drops" ? 255 : (code ?? 1)));
`;

/**
 * Copies a directory or a file to the path after `host:`, through the command
 * `-e` or `--rsh` names, without what `--exclude` names. `TEAR_UPLOAD=breaks`
 * loses the link after the first file.
 */
export const RSYNC = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { statSync } = require("node:fs");
const { basename, dirname } = require("node:path");
const args = process.argv.slice(2);
const flag = args.findIndex((word) => word === "-e" || word === "--rsh");
const [shell, ...options] = flag < 0 ? ["ssh"] : args[flag + 1].split(" ");
const [from, to] = args.slice(-2);
const [host, path] = to.split(/:(.*)/s);
const breaks = process.env.TEAR_UPLOAD === "breaks";
const without = args.flatMap((word, at) => (args[at - 1] === "--exclude" ? ["--exclude=" + word] : []));
const tree = from.endsWith("/");
const packed = execFileSync("tar", tree
  ? ["-C", from, ...without, "-c", breaks ? "addon.gproj" : "."]
  : ["-C", dirname(from), "-c", basename(from)], { maxBuffer: 2 ** 30 });
const unpack = tree
  ? "mkdir -p " + path + " && tar -x -C " + path
  : "tar -x -O > " + path + " && chmod " + (statSync(from).mode & 0o777).toString(8) + " " + path;
try {
  execFileSync(shell, [...options, host, unpack], { input: packed, stdio: ["pipe", "inherit", "inherit"] });
} catch (error) {
  process.exit(error.status ?? 12);
}
process.exit(breaks ? 12 : 0);
`;

/** The commands of Podman the scripts use, over the containers in \`TEAR_PODMAN\`. */
const PODMAN = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const file = process.env.TEAR_PODMAN;
const state = JSON.parse(readFileSync(file, "utf8"));
const save = () => writeFileSync(file, JSON.stringify(state));
const args = process.argv.slice(2);
const after = (flag) => args.flatMap((word, index) => (word === flag ? [args[index + 1]] : []));
const [first, second] = args;
if (first === "container" && second === "exists") {
  process.exit(state.containers.some((entry) => entry.name === args[2]) ? 0 : 1);
}
if (first === "rm") {
  const gone = args.slice(1).filter((word, index, all) => !word.startsWith("-") && all[index - 1] !== "-t");
  state.containers = state.containers.filter((entry) => !gone.includes(entry.name));
  save();
}
if (first === "ps") {
  const filters = after("--filter").map((filter) => filter.split(/=(.*)/s));
  for (const entry of state.containers) {
    const shown = filters.every(([key, value]) =>
      key === "label" ? "stavka.run=" + entry.run === value : entry.volume === value);
    if (shown) console.log(entry.name);
  }
}
if (first === "run" && args.includes("-d")) {
  const mount = after("-v").find((volume) => volume.includes(":/run/stavka"));
  const run = after("--label").find((label) => label.startsWith("stavka.run=")).slice("stavka.run=".length);
  state.containers.push({ name: after("--name")[0], run, volume: "stavka-reforger-server" });
  state.addons = after("-v").find((volume) => volume.includes(":/addons:")).split(":")[0];
  save();
  writeFileSync(mount.split(":")[0] + "/out/report.json", JSON.stringify({
    run_id: run, status: process.env.TEAR_VERDICT, timings_ms: { total: "__TOTAL_MS__" },
  }, null, 2));
}
if (first === "run" && args.at(-1) === "install") {
  state.installedUnder = state.containers.map((entry) => entry.name);
  save();
}
`;

/** Writes down what it was asked and does nothing. */
const SYSTEMCTL = `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.TEAR_UNITS, process.argv.slice(2).join(" ") + "\\n");
`;

const OTHERS: Partial<Record<Other, { name: string; run: string }>> = {
  server: { name: "reforger-server", run: "" },
  "agent-check": { name: "reforger-test-r-1796000000-0000aa", run: "r-1796000000-0000aa" },
  "mod-check": { name: "reforger-test", run: "20261201T100000Z-1" },
};

export interface Bench {
  readonly dir: string;
}

const RUNS = join("home", "stavka", "runs");
const AGENT = join("home", "stavka", "agent");
/** A packed addon on the operator's machine. */
const PACK = join("packed", "Stavka");

/** Puts the stand-ins on the trial's own `PATH` and makes the operator's home. */
export const makeBench = (prefix: string, commands: Readonly<Record<string, string>>): Bench => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "home"));
  for (const [name, text] of Object.entries(commands)) {
    writeFileSync(join(dir, "bin", name), text);
    chmodSync(join(dir, "bin", name), 0o755);
  }
  return { dir };
};

const UNITS = join("home", ".config", "containers", "systemd");

/** What a script finds in its environment: the stand-ins first, the trial's home, and what says where the host is. */
export const benchVariables = (bench: Bench, desk: Desk): Record<string, string> => {
  const unit = join(bench.dir, UNITS, "stavka-host-agent.container");
  rmSync(unit, { force: true });
  if (desk === "on-the-host") {
    mkdirSync(join(bench.dir, UNITS), { recursive: true });
    writeFileSync(unit, "[Container]\n");
  }
  return {
    PATH: `${join(bench.dir, "bin")}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
    HOME: join(bench.dir, "home"),
    TMPDIR: bench.dir,
    ...(desk === "away" ? { STAVKA_HOST: "host" } : {}),
    ...(desk === "new-host" ? { STAVKA_HOST: "local" } : {}),
  };
};

/** Every file below a directory with what it holds. */
export const treeOf = (directory: string): Readonly<Record<string, string>> =>
  Object.fromEntries(
    readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .sort()
      .map((path) => [path.slice(directory.length + 1), readFileSync(path, "base64")]),
  );
export const sameTree = (one: string, other: string): boolean =>
  JSON.stringify(treeOf(one)) === JSON.stringify(treeOf(other));

/** What the agent had from an earlier check, before the trial. */
const YESTERDAY = "synced yesterday\n";
const isOfYesterday = (tree: string): boolean =>
  readdirSync(tree).join() === "addon.gproj" &&
  readFileSync(join(tree, "addon.gproj"), "utf8") === YESTERDAY;

const seedRun = (dir: string, name: string, hoursOld: number, finished: boolean): void => {
  const path = join(dir, RUNS, name);
  mkdirSync(path, { recursive: true });
  if (finished) writeFileSync(join(path, "result.json"), "{}");
  const at = Date.now() / 1000 - hoursOld * 3600;
  utimesSync(path, at, at);
};

const DESKS = { none: "on-the-host", nowhere: "nowhere" } as const;

/** Holds the host lock as a `mod-check` does, until it is told to let go. */
const holdHost = async (bench: Bench): Promise<() => void> => {
  const lock = join(bench.dir, "home", "stavka", "lock");
  const child = spawn("flock", [lock, "bash", "-c", "echo held; read -r _"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  await new Promise<void>((held, fail) => {
    child.stdout.once("data", () => held());
    child.once("error", fail);
  });
  return () => child.stdin.end("\n");
};

const run = async (bench: Bench, script: Script): Promise<Ran> => {
  const letGo = script.other === "mod-check-begins" ? await holdHost(bench) : () => {};
  try {
    return await runScript(bench, script);
  } finally {
    letGo();
  }
};

const runScript = (bench: Bench, script: Script): Promise<Ran> => {
  const state = join(bench.dir, "podman.json");
  const units = join(bench.dir, "units");
  rmSync(units, { force: true });
  const other = OTHERS[script.other];
  const others = other === undefined ? [] : [{ ...other, volume: "stavka-reforger-server" }];
  writeFileSync(state, JSON.stringify({ containers: others, installedUnder: null, addons: null }));
  const agent = join(bench.dir, AGENT);
  // A mount follows the directory, not its name.
  const mounted = statSync(join(agent, "sources")).ino;
  const before = JSON.stringify(treeOf(join(agent, "sources")));
  const [program, args] =
    script.script === "mod-check"
      ? [
          "mod-check",
          ["--scenario", "compile", ...(script.pack ? ["--addon", join(bench.dir, PACK)] : [])],
        ]
      : ["host-setup", ["--install-game"]];
  return new Promise((done, fail) => {
    const child = spawn(join(HOST, "bin", program), args, {
      env: {
        ...benchVariables(
          bench,
          script.link === "none" || script.link === "nowhere" ? DESKS[script.link] : "away",
        ),
        // A test slot is given out on a quiet host only, which this one need not be.
        STAVKA_SLOT_QUIET: "0 100000 101",
        TEAR_PODMAN: state,
        TEAR_UNITS: units,
        TEAR_LINK: script.link,
        TEAR_VERDICT: script.script === "mod-check" ? script.verdict : "",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.once("error", fail);
    child.once("close", (exit) => {
      let document: Ran["document"] = null;
      try {
        document = JSON.parse(stdout) as Ran["document"];
      } catch {
        // Not one JSON document.
      }
      const left = JSON.parse(readFileSync(state, "utf8")) as {
        containers: ReadonlyArray<{ name: string }>;
        installedUnder: ReadonlyArray<string> | null;
        addons: string | null;
      };
      const had = (addon: string): boolean =>
        left.addons !== null && sameTree(join(left.addons, "Stavka"), addon);
      done({
        exit,
        document:
          document === null ? null : { status: document.status, reason: document.reason ?? null },
        removed: others
          .map((entry) => entry.name)
          .filter((name) => !left.containers.some((entry) => entry.name === name)),
        installedUnder: left.installedUnder,
        units: existsSync(units) ? readFileSync(units, "utf8").trim().split("\n") : [],
        runs: readdirSync(join(bench.dir, RUNS)),
        mountedStay: readdirSync(agent).some(
          (name) =>
            statSync(join(agent, name)).ino === mounted &&
            JSON.stringify(treeOf(join(agent, name))) === before,
        ),
        agentHas:
          sameTree(join(agent, "sources"), join(HOST, "..", "mods", "Stavka")) &&
          sameTree(join(agent, "tools"), join(HOST, "..", "mods", "StavkaTools"))
            ? "checkout"
            : ["sources", "tools"].every((tree) => isOfYesterday(join(agent, tree)))
              ? "yesterday"
              : "another",
        checked:
          left.addons === null
            ? null
            : had(join(bench.dir, PACK))
              ? "pack"
              : had(join(HOST, "..", "mods", "Stavka"))
                ? "checkout"
                : "another",
      });
    });
  });
};

export const hostScripts = () =>
  host<Bench, Script, Ran, null>({
    async open() {
      const { dir } = makeBench("tear-scripts-", {
        ssh: SSH,
        rsync: RSYNC,
        podman: PODMAN,
        systemctl: SYSTEMCTL,
      });
      for (const tree of ["sources", "tools"]) {
        mkdirSync(join(dir, AGENT, tree), { recursive: true });
        writeFileSync(join(dir, AGENT, tree, "addon.gproj"), YESTERDAY);
      }
      mkdirSync(join(dir, PACK), { recursive: true });
      for (const file of ["addon.gproj", "data.pak", "resourceDatabase.rdb"]) {
        writeFileSync(join(dir, PACK, file), `packed ${file}\n`);
      }
      for (let run = 0; run < FINISHED; run++) seedRun(dir, `finished-${run}`, 1, true);
      seedRun(dir, WAITING, 2, false);
      seedRun(dir, ABANDONED, 48, false);
      return { dir };
    },
    act: run,
    settle: async () => {},
    observe: async () => null,
    close: async (bench) => rmSync(bench.dir, { recursive: true, force: true }),
  });
