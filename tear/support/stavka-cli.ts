// The `stavka` command line as a Tear host: every action runs it as a process
// from the repository root, against the stand-in origin and a stand-in
// `cloudflared`, and reports what the process printed, how it exited and which
// requests reached the origin.
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

import { type OperatorOrigin, operatorOrigin, type Seen, type Told } from "./operator-origin.ts";

export const REPOSITORY = fileURLToPath(new URL("../..", import.meta.url));

/**
 * What `cloudflared access token` does: print the token, or fail when nobody
 * signed in, or when it cannot reach the origin, which it asks for its Access
 * application first (the words of cloudflared 2026.12.2).
 */
const CLOUDFLARED = `#!/usr/bin/env node
if (process.env.TEAR_OFFLINE === "1") {
  console.error('failed to get app info: Head "https://stand-in": dial tcp 192.0.2.1:443: connect: connection refused');
  process.exit(1);
}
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
  /** `cloudflared` cannot reach the origin. */
  readonly offline?: true;
  /**
   * What stdout is, when not a pipe that is read to its end. `closed`: a pipe
   * whose reader is gone before the first byte (`| head -1`, at its worst).
   * `redirected`: a file, with stdin and stderr on a terminal where somebody
   * types `n` five seconds after the first words appear.
   */
  readonly stdout?: "closed" | "redirected";
  /**
   * The command runs on a terminal, where somebody types this once it has
   * asked its question. All it printed is in `stdout`.
   */
  readonly typed?: string;
  /** What the origin answers this run instead of its fixed answers. */
  readonly told?: ReadonlyArray<Told>;
  /** Adds `--out` with a file of this run's own; the outcome has what was written. */
  readonly out?: true;
}

/** The stand-in `cloudflared`, as an executable file; it prints `TEAR_ACCESS_TOKEN`. */
export const fakeCloudflared = (): string => {
  const path = join(mkdtempSync(join(tmpdir(), "tear-cli-")), "cloudflared");
  writeFileSync(path, CLOUDFLARED);
  chmodSync(path, 0o755);
  return path;
};

export interface Outcome {
  readonly args: ReadonlyArray<string>;
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** Whether the Access token appears anywhere in what the process printed. */
  readonly printedToken: boolean;
  /** The requests of this run, in order. */
  readonly requests: ReadonlyArray<Seen>;
  /** The file of `--out`; `null` when there is none. */
  readonly written: string | null;
}

/** One trial's action: some runs, started together. */
export type Batch = ReadonlyArray<Invocation>;

export interface Bench {
  readonly command: ReadonlyArray<string>;
  readonly origin: OperatorOrigin;
  readonly cloudflared: string;
  runs: number;
  /** A run is decided by its arguments and the stand-ins alone, so each distinct one happens once per test process. */
  readonly done: Map<string, Promise<Outcome>>;
}

let bench: Promise<Bench> | undefined;

const start = async (command: ReadonlyArray<string>): Promise<Bench> => {
  return {
    command,
    origin: await operatorOrigin(),
    cloudflared: fakeCloudflared(),
    runs: 0,
    done: new Map(),
  };
};

interface Printed {
  readonly exit: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** What `pnpm stavka` runs. Without pnpm around it a signal reaches the command. */
export const STAVKA = join(REPOSITORY, "node_modules/.bin/stavka");

/** The command with no terminal: stdin is empty, so nothing it asks can be answered. */
const piped = (
  command: ReadonlyArray<string>,
  invocation: Invocation,
  env: NodeJS.ProcessEnv,
): Promise<Printed> =>
  new Promise((done, failed) => {
    const [program = "", ...words] = command;
    const child = spawn(program, [...words, ...invocation.args], {
      cwd: REPOSITORY,
      stdio: ["ignore", "pipe", "pipe"],
      env,
    });
    let stdout = "";
    let stderr = "";
    if (invocation.stdout === "closed") child.stdout.destroy();
    else child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (exit) => done({ exit, stdout, stderr }));
  });

/** What this file uses of `Bun.spawn`, which can give a process a terminal; `node:child_process` cannot. */
interface BunRuntime {
  spawn(
    command: ReadonlyArray<string>,
    options: {
      readonly cwd: string;
      readonly env: NodeJS.ProcessEnv;
      readonly terminal: { data(terminal: unknown, chunk: Uint8Array): void };
    },
  ): {
    readonly exited: Promise<number>;
    readonly terminal: { write(text: string): void; close(): void };
  };
}

const { Bun } = globalThis as unknown as { readonly Bun: BunRuntime };

/** The end of a question that is answered with yes or no, whichever is its default. */
const QUESTION = /\(y\/n\)/i;

const onTerminal = async (
  command: ReadonlyArray<string>,
  invocation: Invocation,
  typed: string,
  env: NodeJS.ProcessEnv,
): Promise<Printed> => {
  let shown = "";
  let answered = false;
  const child = Bun.spawn([...command, ...invocation.args], {
    cwd: REPOSITORY,
    env,
    terminal: {
      data: (_, chunk) => {
        shown += Buffer.from(chunk).toString("utf8");
        if (answered || !QUESTION.test(shown)) return;
        answered = true;
        child.terminal.write(typed);
      },
    },
  });
  const exit = await child.exited;
  child.terminal.close();
  return { exit, stdout: shown, stderr: "" };
};

const redirected = async (
  command: ReadonlyArray<string>,
  invocation: Invocation,
  env: NodeJS.ProcessEnv,
): Promise<Printed> => {
  const file = join(mkdtempSync(join(tmpdir(), "tear-cli-")), "stdout");
  let shown = "";
  // Typed only once the command has said something: the terminal echoes what is typed before it runs.
  let typing: ReturnType<typeof setTimeout> | undefined;
  const child = Bun.spawn(
    ["sh", "-c", 'out=$1; shift; exec "$@" > "$out"', "sh", file, ...command, ...invocation.args],
    {
      cwd: REPOSITORY,
      env,
      terminal: {
        data: (_, chunk) => {
          shown += Buffer.from(chunk).toString("utf8");
          typing ??= setTimeout(() => child.terminal.write("n"), 5000);
        },
      },
    },
  );
  const exit = await child.exited;
  clearTimeout(typing);
  child.terminal.close();
  return { exit, stdout: readFileSync(file, "utf8"), stderr: shown };
};

const execute = async (current: Bench, invocation: Invocation): Promise<Outcome> => {
  current.runs += 1;
  // A token per run tells the runs of one batch apart at the origin.
  const token = `tear.token.run${current.runs}`;
  current.origin.tell(token, invocation.told ?? []);
  const before = current.origin.seen.length;
  const env = {
    ...process.env,
    STAVKA_ORIGIN: current.origin.url,
    STAVKA_CLOUDFLARED: current.cloudflared,
    TEAR_ACCESS_TOKEN: invocation.signedIn ? token : "",
    TEAR_OFFLINE: invocation.offline === true ? "1" : "",
  };
  const file = join(dirname(current.cloudflared), `out-${current.runs}.md`);
  const run =
    invocation.out === true
      ? { ...invocation, args: [...invocation.args, "--out", file] }
      : invocation;
  const { command } = current;
  const { exit, stdout, stderr } = await (run.typed !== undefined
    ? onTerminal(command, run, run.typed, env)
    : run.stdout === "redirected"
      ? redirected(command, run, env)
      : piped(command, run, env));
  return {
    args: invocation.args,
    exit,
    stdout,
    stderr,
    printedToken: stdout.includes(token) || stderr.includes(token),
    requests: invocation.signedIn
      ? current.origin.seen.filter((request) => request.token === token)
      : current.origin.seen.slice(before).filter((request) => request.token === null),
    written: existsSync(file) ? readFileSync(file, "utf8") : null,
  };
};

const once = (current: Bench, invocation: Invocation): Promise<Outcome> => {
  const key = JSON.stringify(invocation);
  const known = current.done.get(key);
  if (known !== undefined) return known;
  const outcome = execute(current, invocation);
  current.done.set(key, outcome);
  return outcome;
};

/**
 * The runs of a batch are started together. Each one starts Node and loads the
 * CLI, about a second of one core, and Tear gives an action ten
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

/** The commands `stavka --help` says ask before they act; the case in which one does is left out. */
const askingCommands = (help: string): ReadonlyArray<string> =>
  (/^These print their dialog and ask; --yes confirms: (.*?)\. /m.exec(help)?.[1] ?? "")
    .split(", ")
    .map((name) => name.replace(/ \(.*\)$/, ""));

/** What the command line says of itself: its commands, as `stavka --help` lists them. */
export interface Snap {
  readonly commands: ReadonlyArray<string>;
  readonly asking: ReadonlyArray<string>;
}

/** `pnpm`: every run goes through the root's `pnpm stavka`, which starts about a second later. */
export const stavkaCli = ({ pnpm = false } = {}) =>
  host<Bench, Batch, ReadonlyArray<Outcome>, Snap>({
    open: () => (bench ??= start(pnpm ? ["pnpm", "--silent", "stavka"] : [STAVKA])),
    act: (current, batch) => runBatch(current, batch),
    async observe(current) {
      const help = await once(current, { args: ["--help"], signedIn: true });
      return { commands: listedCommands(help.stdout), asking: askingCommands(help.stdout) };
    },
  });
