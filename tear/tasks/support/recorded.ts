// The Commander's replay evaluation (`pnpm eval -- --replay`) as a Tear host:
// `eval:replay` of its package, in a repository of its own per trial, with one
// recorded session at a time.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { linkModules, REPOSITORY, write } from "./repository.ts";

const COMMANDER = "services/commander";
const SESSIONS = `${COMMANDER}/eval/fixtures/replay`;
const CAPTURES = `${COMMANDER}/eval/fixtures/captures/cases.json`;

/** Short recorded sessions that ask the model more than once. */
export const RECORDINGS = ["hq-refused-then-other", "general-takes-over"] as const;

export const CHANGES = [
  "nothing",
  "a tick is answered otherwise",
  "the model is asked in another order",
  "a tick of the engine is answered otherwise",
] as const;

export interface Replay {
  readonly recording: (typeof RECORDINGS)[number];
  /** What the recording says that the Commander does not do. */
  readonly changed: (typeof CHANGES)[number];
}

export interface Outcome {
  readonly exit: number | null;
  readonly printed: string;
}

/** What the test changes of a recorded session and of a recorded engine capture. */
interface Session {
  readonly inference: { readonly requests: unknown[] };
  readonly expect: { readonly ticks: unknown[] };
}
interface Captures {
  readonly cases: ReadonlyArray<{ readonly expect: { readonly ticks: unknown[] } }>;
}

const read = (file: string): unknown => JSON.parse(readFileSync(join(REPOSITORY, file), "utf8"));

const prepare = (root: string, { recording, changed }: Replay): void => {
  const file = `${SESSIONS}/${recording}.json`;
  const session = read(file) as Session;
  if (changed === "a tick is answered otherwise") session.expect.ticks.pop();
  if (changed === "the model is asked in another order") session.inference.requests.reverse();
  rmSync(join(root, SESSIONS), { recursive: true, force: true });
  write(root, file, JSON.stringify(session));
  const { cases, ...rest } = read(CAPTURES) as Captures;
  const [first] = cases;
  if (first === undefined) throw new Error(`${CAPTURES} has no case`);
  if (changed === "a tick of the engine is answered otherwise") first.expect.ticks.pop();
  write(root, CAPTURES, JSON.stringify({ ...rest, cases: [first] }));
};

export const recorded = () =>
  host<{ readonly root: string }, Replay, Outcome, null>({
    open: () => {
      const root = mkdtempSync(join(tmpdir(), "tear-recorded-"));
      for (const part of ["package.json", "tsconfig.json", "src", "eval"]) {
        cpSync(join(REPOSITORY, COMMANDER, part), join(root, COMMANDER, part), { recursive: true });
      }
      cpSync(join(REPOSITORY, "tsconfig.base.json"), join(root, "tsconfig.base.json"));
      linkModules(
        join(REPOSITORY, COMMANDER, "node_modules"),
        join(root, COMMANDER, "node_modules"),
      );
      // The engine captures the cases name, and `tsx`, which the script names.
      linkModules(join(REPOSITORY, "host"), join(root, "host"));
      linkModules(join(REPOSITORY, "node_modules"), join(root, "node_modules"));
      return { root };
    },
    act: ({ root }, asked) =>
      new Promise((done, failed) => {
        prepare(root, asked);
        const child = spawn("pnpm", ["run", "eval:replay"], {
          cwd: join(root, COMMANDER),
          env: { ...process.env, npm_config_verify_deps_before_run: "false" },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let printed = "";
        child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
        child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
        child.once("error", failed);
        child.once("close", (exit) => done({ exit, printed: printed.replaceAll(root, "") }));
      }),
    observe: () => null,
    close: ({ root }) => rmSync(root, { recursive: true, force: true }),
  });
