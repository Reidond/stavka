// `pnpm player up` and `down` as a Tear host: the real command line and the
// real `host/bin/test-slot`, on a host that is never quiet enough for a test
// server (`STAVKA_SLOT_QUIET`), so an `up` waits for its slot for as long as it
// is left. Podman is a stand-in that knows no container, and `setsid` one that
// takes a moment to start, as on a busy host.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const REPOSITORY = fileURLToPath(new URL("../../../", import.meta.url));

export type Call =
  | { readonly as: "up"; readonly run: string }
  /** An `up` that somebody ends the moment its server waits, before it has said so. */
  | { readonly as: "up-cut-short"; readonly run: string }
  /** Somebody ends the `up` that waits, as with Ctrl-C. */
  | { readonly as: "interrupt" }
  | { readonly as: "down" };

export interface Trial {
  readonly root: string;
  /** Somebody else's command that waits for a slot. */
  readonly other: ChildProcess;
  /** The `up` that waits, until somebody ends it or its session. */
  up: ChildProcess | null;
  interrupted: boolean;
  /** The runs `up` was asked for, in order. */
  readonly runs: Array<string>;
  down: { readonly code: number | null; readonly said: string } | null;
}

export interface Snap {
  readonly runs: ReadonlyArray<string>;
  readonly interrupted: boolean;
  /** The `up` ended while its server still waited, and nobody had asked it to. */
  readonly gaveUp: boolean;
  /** The runs whose server waits for a slot. */
  readonly waiting: ReadonlyArray<string>;
  readonly otherWaits: boolean;
  /** Of the last action, when that was a `down`. */
  readonly down: Trial["down"];
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const environment = (root: string) => ({
  ...process.env,
  HOME: root,
  PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`,
  STAVKA_SLOT_QUIET: "9999999 16 1",
});

/** Every process that waits with `test-slot` in this trial, by what it waits for. */
const waiting = (root: string): Array<string> => {
  const found = readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .flatMap((pid) => {
      try {
        const words = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
        if (words[0] !== "bash" || !words[1]?.endsWith("/host/bin/test-slot")) return [];
        const home = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
        // A `sleep` of its loop is another program; a subshell of it has its words too.
        return home.includes(`HOME=${root}`) ? [words[words.indexOf("--wait") + 3] ?? ""] : [];
      } catch {
        return [];
      }
    });
  return [...new Set(found)];
};

const cli = (root: string, args: ReadonlyArray<string>) =>
  spawn("node", ["--import", "tsx", "src/cli.ts", ...args], {
    cwd: join(REPOSITORY, "tools/player"),
    env: environment(root),
    stdio: ["ignore", "ignore", "pipe"],
  });

/** When a wait ends without what it waits for: under the 30 s the suite gives a step. */
const LIMIT_MS = 25_000;

const until = async (so: () => boolean, limitMs = LIMIT_MS): Promise<void> => {
  const deadline = Date.now() + limitMs;
  while (!so() && Date.now() < deadline) await sleep(100);
};

const over = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** The shell `up` starts its server with ends a moment later than it might, as on a busy host. */
const SLOW_BASH = `#!/usr/bin/bash
[ "$1" = -c ] || exec -a bash /usr/bin/bash "$@"
/usr/bin/bash "$@"
code=$?
sleep 1
exit $code
`;

export const session = ({ slowBash = false } = {}) =>
  host<Trial, Call, null, Snap>({
    async open() {
      const root = mkdtempSync(join(tmpdir(), "tear-player-session-"));
      mkdirSync(join(root, "bin"));
      mkdirSync(join(root, "stavka/client/run"), { recursive: true });
      writeFileSync(join(root, "bin/podman"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const setsid = '#!/bin/sh\nsleep 0.3\nexec /usr/bin/setsid "$@"\n';
      writeFileSync(join(root, "bin/setsid"), setsid, { mode: 0o755 });
      if (slowBash) writeFileSync(join(root, "bin/bash"), SLOW_BASH, { mode: 0o755 });
      const slot = join(REPOSITORY, "host/bin/test-slot");
      const other = spawn("bash", [slot, "--wait", "600", "true", "other"], {
        env: environment(root),
        stdio: "ignore",
      });
      await until(() => waiting(root).includes("other"));
      return { root, other, up: null, interrupted: false, runs: [], down: null };
    },
    async act(trial, call) {
      trial.down = null;
      if (call.as === "up") {
        trial.runs.push(call.run);
        trial.interrupted = false;
        trial.up = cli(trial.root, ["up", call.run]);
        const { up } = trial;
        let said = "";
        up.stderr?.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
        // It writes down what it started before it says so: an `up` that is
        // interrupted earlier is `session-early.tear.ts`.
        const waits = () =>
          said.includes(`'${call.run}'`) && waiting(trial.root).includes(call.run);
        await until(() => waits() || over(up));
        // Long enough for one that would not wait to have ended.
        await sleep(500);
      } else if (call.as === "up-cut-short") {
        trial.runs.push(call.run);
        trial.interrupted = true;
        trial.up = cli(trial.root, ["up", call.run]);
        const { up } = trial;
        await until(() => waiting(trial.root).includes(call.run) || over(up));
        up.kill("SIGINT");
        await until(() => over(up));
      } else if (call.as === "interrupt") {
        const { up } = trial;
        trial.interrupted = true;
        up?.kill("SIGINT");
        await until(() => up === null || over(up));
      } else {
        const child = cli(trial.root, ["down"]);
        let said = "";
        child.stderr.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
        const code = await new Promise<number | null>((done) => child.once("close", done));
        const { up } = trial;
        // An `up` that still waited has nothing to wait for now.
        await until(() => up === null || over(up), 3000);
        trial.down = { code, said: said.trim() };
        up?.kill("SIGKILL");
        trial.up = null;
      }
      return null;
    },
    settle: () => Promise.resolve(),
    observe: ({ root, runs, up, interrupted, down, other }) =>
      Promise.resolve({
        runs: [...runs],
        interrupted,
        gaveUp: up !== null && over(up) && !interrupted,
        waiting: waiting(root).filter((run) => run !== "other"),
        otherWaits: !over(other) && waiting(root).includes("other"),
        down,
      }),
    async close(trial) {
      trial.up?.kill("SIGKILL");
      trial.other.kill("SIGKILL");
      // What a failed trial left waiting; every one of them has this trial's home.
      for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
        try {
          const home = readFileSync(`/proc/${pid}/environ`, "utf8").split("\0");
          if (home.includes(`HOME=${trial.root}`)) process.kill(Number(pid), "SIGKILL");
        } catch {
          // It has ended, or is not ours to look at.
        }
      }
      await sleep(50);
      rmSync(trial.root, { recursive: true, force: true });
    },
  });
