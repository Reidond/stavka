// Commands as an operator or an agent types them at the root of the
// repository, as a Tear host: the root's own scripts and the scripts of
// `host/bin`, in a repository of its own per trial. Everything they could reach
// something with (`cf`, `ssh`, `podman`, `git`, …) is a stand-in that notes the
// call and fails, so nothing real is ever reached, whatever a command does.
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { REPOSITORY, taskPackage, write } from "./repository.ts";

const OUTSIDE = [
  "boat",
  "docker",
  "flock",
  "gh",
  "git",
  "podman",
  "rsync",
  "ssh",
  "steam",
  "systemctl",
];
const CALLED = "calls.txt";
const note = (root: string, name: string): string =>
  `#!/bin/sh\necho "${name} $*" >> '${join(root, CALLED)}'\nexit 1\n`;

const PNPM = execFileSync("sh", ["-c", "command -v pnpm"], { encoding: "utf8" }).trim();
/** A root script calls `pnpm --filter @stavka/tasks <task>`; what a task itself has pnpm do is noted. */
const pnpm = (root: string): string => `#!/bin/sh
case "$*" in
  *"--filter @stavka/tasks run "* | *"--filter @stavka/tasks exec "*) ;;
  "--filter @stavka/tasks "* | "--silent --filter @stavka/tasks "*) exec '${PNPM}' "$@" ;;
esac
${note(root, "pnpm").replace("#!/bin/sh\n", "")}`;

/** One command, typed as it stands and with each of the last words. */
export interface Call {
  /** `pnpm mod:deploy` or `host/bin/game-client`, and the words behind it. */
  readonly command: string;
  readonly before: ReadonlyArray<string>;
  readonly last: ReadonlyArray<string>;
}

export interface Ran {
  readonly last: string;
  /** `null` when it had not ended after `PATIENCE`. */
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface Outcome {
  readonly runs: ReadonlyArray<Ran>;
  /** What the commands called of everything that reaches something. */
  readonly calls: ReadonlyArray<string>;
  /** The files that came or went. */
  readonly files: ReadonlyArray<string>;
}

export interface Trial {
  readonly root: string;
}

const files = (root: string): ReadonlyArray<string> =>
  readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
    (path) => path !== CALLED && !/^\.|(^|\/)node_modules(\/|$)/.test(path),
  );

/** Help takes about a second. A command that acts may wait for a host that never answers. */
const PATIENCE = 20_000;

const run = (root: string, call: Call, last: string): Promise<Ran> =>
  new Promise((done, failed) => {
    const [program = "", ...words] = call.command.split(" ");
    // A credential or a host of this machine must not reach a command from here.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !/^(CLOUDFLARE|CF|DEPLOY|STAVKA|TEAR)_/.test(name),
      ),
    );
    const child = spawn(
      program === "pnpm" ? PNPM : join(root, program),
      [...words, ...call.before, last],
      {
        cwd: root,
        detached: true, // a group of its own, to end what it started with it
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...env,
          HOME: root,
          PATH: `${join(root, ".stand-ins")}:${process.env["PATH"] ?? ""}`,
          STAVKA_HOST: "host",
        },
      },
    );
    let [stdout, stderr] = ["", ""];
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", failed);
    const late = setTimeout(() => {
      if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
    }, PATIENCE);
    child.once("close", (exit) => {
      clearTimeout(late);
      done({ last, exit, stdout, stderr });
    });
  });

const type = async (root: string, call: Call): Promise<Outcome> => {
  const before = files(root);
  rmSync(join(root, CALLED), { force: true });
  const runs = await Promise.all(call.last.map((last) => run(root, call, last)));
  const after = files(root);
  return {
    runs,
    calls: existsSync(join(root, CALLED))
      ? readFileSync(join(root, CALLED), "utf8").trim().split("\n")
      : [],
    files: [
      ...after.filter((path) => !before.includes(path)),
      ...before.filter((path) => !after.includes(path)),
    ],
  };
};

/** The repository is the same before each command, and after it if all is well: each distinct one is typed once per test process. */
const typedBefore = new Map<string, Promise<Outcome>>();

export const typed = () =>
  host<Trial, Call, Outcome, null>({
    open() {
      const root = mkdtempSync(join(tmpdir(), "tear-help-"));
      taskPackage(root);
      const { scripts } = JSON.parse(readFileSync(join(REPOSITORY, "package.json"), "utf8")) as {
        readonly scripts: unknown;
      };
      write(root, "package.json", JSON.stringify({ name: "trial", private: true, scripts }));
      cpSync(join(REPOSITORY, "host"), join(root, "host"), {
        recursive: true,
        filter: (path) => !/node_modules|captures|\/dist/.test(path),
      });
      // Without its sources a check of the addon stops before it reaches anything.
      for (const addon of ["Stavka", "StavkaTools"]) write(root, `mods/${addon}/addon.gproj`, "");
      const commands = {
        ...Object.fromEntries(OUTSIDE.map((name) => [name, note(root, name)])),
        pnpm: pnpm(root),
      };
      for (const [name, text] of Object.entries(commands)) {
        write(root, `.stand-ins/${name}`, text);
        chmodSync(join(root, ".stand-ins", name), 0o755);
      }
      const cf = "tools/tasks/node_modules/.bin/cf";
      write(root, cf, note(root, "cf"));
      chmodSync(join(root, cf), 0o755);
      return { root };
    },
    act({ root }, call) {
      const key = JSON.stringify([call.command, call.before]);
      const outcome = typedBefore.get(key) ?? type(root, call);
      typedBefore.set(key, outcome);
      return outcome;
    },
    observe: () => null,
    close: ({ root }) => rmSync(root, { recursive: true, force: true }),
  });
