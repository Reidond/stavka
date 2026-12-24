// A deployment whose app lacks one variable, on a stack of its own, and what
// its Workers write to the log. The app reads its configuration once in an
// isolate's life, so every trial starts one.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import type { StackInfo } from "../../support/stack.ts";

const PROGRAM = fileURLToPath(new URL("../../support/stack-process.mjs", import.meta.url));

export interface Unconfigured {
  readonly info: StackInfo;
  /** Everything logged so far. */
  readonly log: () => string;
  readonly stop: () => Promise<void>;
}

export const deployWithout = async (variable: string): Promise<Unconfigured> => {
  const child = spawn("node", [PROGRAM], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      APP_VARS: JSON.stringify({ [variable]: null }),
      STACK_VERBOSE: "1",
    },
  });
  const gone = new Promise<void>((done) => child.once("exit", () => done()));
  let log = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    log += text;
  });
  const lines = createInterface({ input: child.stdout });
  const first = await new Promise<string>((done, fail) => {
    lines.once("line", done);
    child.once("exit", (code) => fail(new Error(`the stack exited with code ${code}\n${log}`)));
    child.once("error", fail);
  });
  return {
    info: JSON.parse(first) as StackInfo,
    log: () => log,
    stop: () => {
      child.stdin.end();
      return gone;
    },
  };
};
