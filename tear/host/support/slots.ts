// `host/bin/test-slot` as a Tear host: a scratch `~/stavka` per trial, and jobs
// on it that run until the trial ends them. A `test` runs through the script; an
// `alone` job takes the host's lock with plain `flock`, as an install does.
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const SCRIPT = fileURLToPath(new URL("../../../host/bin/test-slot", import.meta.url));

/** A waiting script sleeps a second between two looks at the locks; here a tenth of it. */
const SLEEP = `#!/bin/sh
exec ${execFileSync("sh", ["-c", "command -v sleep"], { encoding: "utf8" }).trim()} 0.1
`;
/** Longer than that and the look. */
const LOOK_MS = 700;
const EXIT = 7;

/** What a job does once it may run: name its slot, then wait to be ended. */
const JOB = ["sh", "-c", 'echo "${STAVKA_TEST_SLOT:-alone}"; read -r code; exit "$code"'];

export type Kind = "test" | "alone";
export type Call =
  /** Start this many jobs at the same moment. */
  | { readonly as: "start"; readonly kind: Kind; readonly count: number }
  /** Start a test on a host that has less memory free than a test needs, and wait until it has given up. */
  | { readonly as: "start-busy" }
  /** End the job that runs in this slot, or the one that runs `alone`. */
  | { readonly as: "end"; readonly slot: string };

export interface Job {
  readonly kind: Kind;
  readonly child: ChildProcessWithoutNullStreams;
  slot: string | null;
}

export interface Trial {
  readonly root: string;
  readonly jobs: Array<Job>;
  /** Whether a test ever started while a job that wants the host alone was waiting. */
  overtaken: boolean;
  changedAt: number;
}

export interface Snap {
  /** The slots of the running jobs; `alone` for one that has the host to itself. */
  readonly running: ReadonlyArray<string>;
  readonly waiting: Readonly<Record<Kind, number>>;
  readonly overtaken: boolean;
  /** Ended jobs whose exit code was not the one the job ended with. */
  readonly wrongExits: ReadonlyArray<number | null>;
}

const ended = (job: Job): boolean => job.child.exitCode !== null || job.child.signalCode !== null;
const waiting = (trial: Trial, kind: Kind): ReadonlyArray<Job> =>
  trial.jobs.filter((job) => job.kind === kind && job.slot === null && !ended(job));
const running = (trial: Trial): ReadonlyArray<Job> =>
  trial.jobs.filter((job) => job.slot !== null && !ended(job));

/**
 * What a job is started with. The suite itself may run in a slot of the real
 * host, whose number is not this job's.
 */
const environment = (trial: Trial, quiet: string): NodeJS.ProcessEnv => ({
  ...process.env,
  PATH: `${join(trial.root, "bin")}:${process.env["PATH"]}`,
  STAVKA_TEST_SLOT: undefined,
  STAVKA_HOST_ROOT: trial.root,
  STAVKA_SLOT_QUIET: quiet,
});

/** How a test ended that found the host busy, and whether its command ran. */
export interface GaveUp {
  readonly exit: number | null;
  readonly ran: boolean;
}

const startBusy = (trial: Trial): Promise<GaveUp> =>
  new Promise((done, fail) => {
    const child = spawn(SCRIPT, ["--wait", "0", "echo", "ran"], {
      // More GiB than any machine has available.
      env: environment(trial, "1000000 100000 101"),
      stdio: ["ignore", "pipe", "ignore"],
    });
    let said = "";
    child.stdout.on("data", (chunk: Buffer) => (said += chunk.toString("utf8")));
    child.once("error", fail);
    child.once("close", (exit) => done({ exit, ran: said !== "" }));
  });

const start = (trial: Trial, kind: Kind): void => {
  const [command, args] =
    kind === "test"
      ? [SCRIPT, ["--wait", "60", ...JOB]]
      : ["flock", [join(trial.root, "lock"), ...JOB]];
  const child = spawn(command, args, {
    // This machine is not the game host: a slot must not depend on its load.
    env: environment(trial, "0 100000 101"),
  });
  const job: Job = { kind, child, slot: null };
  trial.jobs.push(job);
  child.stdout.once("data", (line: Buffer) => {
    if (kind === "test" && waiting(trial, "alone").length > 0) trial.overtaken = true;
    job.slot = line.toString("utf8").trim();
    trial.changedAt = Date.now();
  });
  child.once("close", () => (trial.changedAt = Date.now()));
};

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

export const slots = () =>
  host<Trial, Call, GaveUp | null, Snap>({
    open() {
      const root = mkdtempSync(join(tmpdir(), "tear-slots-"));
      mkdirSync(join(root, "bin"));
      writeFileSync(join(root, "bin", "sleep"), SLEEP, { mode: 0o755 });
      return Promise.resolve({ root, jobs: [], overtaken: false, changedAt: 0 });
    },
    act(trial, call) {
      trial.changedAt = Date.now();
      if (call.as === "start-busy") return startBusy(trial);
      if (call.as === "start") {
        for (let started = 0; started < call.count; started++) start(trial, call.kind);
      } else
        running(trial)
          .find((job) => job.slot === call.slot)
          ?.child.stdin.end(`${EXIT}\n`);
      return Promise.resolve(null);
    },
    /** Quiet: every job runs or has ended, or those that wait have had time for another look. */
    async settle(trial) {
      const wait = () => trial.jobs.some((job) => job.slot === null && !ended(job));
      do await sleep(100);
      while (Date.now() - trial.changedAt < (wait() ? LOOK_MS : 300));
    },
    observe: (trial) =>
      Promise.resolve({
        running: running(trial)
          .map((job) => String(job.slot))
          .sort(),
        waiting: { test: waiting(trial, "test").length, alone: waiting(trial, "alone").length },
        overtaken: trial.overtaken,
        wrongExits: trial.jobs
          .filter(ended)
          .flatMap(({ child }) => (child.exitCode === EXIT ? [] : [child.exitCode])),
      }),
    close(trial) {
      for (const job of trial.jobs) job.child.kill("SIGKILL");
      rmSync(trial.root, { recursive: true, force: true });
      return Promise.resolve();
    },
  });
