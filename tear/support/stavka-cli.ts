// The `stavka` command line as a Tear host: every action runs `pnpm stavka`
// as a process from the repository root, against the stand-in origin and a
// stand-in `cloudflared`, and reports what the process printed, how it exited
// and which requests reached the origin.
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

import { type OperatorOrigin, operatorOrigin, type Seen } from "./operator-origin.ts";

const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

/** What `cloudflared access token` does: print the token, or fail when nobody signed in. */
const CLOUDFLARED = `#!/usr/bin/env node
const token = process.env.TEAR_ACCESS_TOKEN ?? "";
if (token === "") {
  console.error("Unable to find token for provided application. Please run login command to generate token.");
  process.exit(1);
}
console.log(token);
`;

/** One run of the command line. */
export interface Invocation {
  /** The command's words and arguments, after `stavka`. */
  readonly args: ReadonlyArray<string>;
  /** `false`: `cloudflared` has no token, as before `cloudflared access login`. */
  readonly signedIn: boolean;
}

export interface Outcome {
  readonly args: ReadonlyArray<string>;
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether the Access token appears anywhere in what the process printed. */
  readonly printedToken: boolean;
  /** The requests of this run, in order. */
  readonly requests: ReadonlyArray<Seen>;
}

/** One trial's action: some runs, started together. */
export type Batch = ReadonlyArray<Invocation>;

export interface Bench {
  readonly origin: OperatorOrigin;
  readonly cloudflared: string;
  runs: number;
  /** A run is decided by its arguments and the stand-ins alone, so each distinct one happens once per test process. */
  readonly done: Map<string, Promise<Outcome>>;
}

let bench: Promise<Bench> | undefined;

const start = async (): Promise<Bench> => {
  const cloudflared = join(mkdtempSync(join(tmpdir(), "tear-cli-")), "cloudflared");
  writeFileSync(cloudflared, CLOUDFLARED);
  chmodSync(cloudflared, 0o755);
  return { origin: await operatorOrigin(), cloudflared, runs: 0, done: new Map() };
};

const execute = (current: Bench, invocation: Invocation): Promise<Outcome> => {
  current.runs += 1;
  // A token per run tells the runs of one batch apart at the origin.
  const token = `tear.token.run${current.runs}`;
  const before = current.origin.seen.length;
  return new Promise((done, failed) => {
    const child = spawn("pnpm", ["--silent", "stavka", ...invocation.args], {
      cwd: REPOSITORY,
      // No terminal on stdin: a command that asks for confirmation cannot be answered.
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        STAVKA_ORIGIN: current.origin.url,
        STAVKA_CLOUDFLARED: current.cloudflared,
        TEAR_ACCESS_TOKEN: invocation.signedIn ? token : "",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (exit) => {
      const requests = invocation.signedIn
        ? current.origin.seen.filter((request) => request.token === token)
        : current.origin.seen.slice(before).filter((request) => request.token === null);
      done({
        args: invocation.args,
        exit,
        stdout,
        stderr,
        printedToken: stdout.includes(token) || stderr.includes(token),
        requests,
      });
    });
  });
};

const once = (current: Bench, invocation: Invocation): Promise<Outcome> => {
  const key = JSON.stringify([invocation.signedIn, invocation.args]);
  const known = current.done.get(key);
  if (known !== undefined) return known;
  const outcome = execute(current, invocation);
  current.done.set(key, outcome);
  return outcome;
};

/**
 * The runs of a batch are started together. Each one starts Node and loads the
 * CLI, about two seconds of one core, and Tear gives an action ten
 * seconds: keep a batch small.
 */
const runBatch = (current: Bench, batch: Batch): Promise<ReadonlyArray<Outcome>> =>
  Promise.all(batch.map((invocation) => once(current, invocation)));

/** The command list `stavka --help` prints: the words after `stavka` of every line that names a command. */
export const listedCommands = (help: string): ReadonlyArray<string> =>
  help
    .split("\n")
    .map((line) => /^ {2}stavka ([a-z][a-z -]*?) {2,}\S/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);

/** What the command line says of itself: its commands, as `stavka --help` lists them. */
export interface Snap {
  readonly commands: ReadonlyArray<string>;
}

export const stavkaCli = () =>
  host<Bench, Batch, ReadonlyArray<Outcome>, Snap>({
    open: () => (bench ??= start()),
    act: (current, batch) => runBatch(current, batch),
    async observe(current) {
      const help = await once(current, { args: ["--help"], signedIn: true });
      return { commands: listedCommands(help.stdout) };
    },
  });
