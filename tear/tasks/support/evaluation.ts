// `pnpm --filter @stavka/tasks eval --replay` as a Tear host: a process in a
// repository of its own per trial, with one service whose `eval:replay` leaves
// a file behind when it runs.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { REPOSITORY, taskPackage, taskProcess, write } from "./repository.ts";

export const CORPORA = [
  "none named",
  "missing",
  "empty",
  "without a case",
  "a case",
  "a case without its recordings",
] as const;

export interface Evaluation {
  /** What `--fixtures` names. */
  readonly corpus: (typeof CORPORA)[number];
  /** Whether a service of the repository replays cases of its own. */
  readonly service: boolean;
}

export interface Outcome {
  readonly exit: number | null;
  readonly printed: string;
  /** The service's own replay ran. */
  readonly replayed: boolean;
}

/** A recorded case in the documented format, `ReplayCase` (`packages/inference-api/README.md`). */
const CASE = readFileSync(
  join(REPOSITORY, "services/inference/fixtures/replay/squad-contact.json"),
  "utf8",
);

const prepare = (root: string, { corpus, service }: Evaluation): void => {
  for (const made of ["corpus", "replayed"])
    rmSync(join(root, made), { recursive: true, force: true });
  if (corpus !== "none named" && corpus !== "missing") mkdirSync(join(root, "corpus"));
  if (corpus === "without a case") write(root, "corpus/README.md", "No case yet.\n");
  if (corpus === "a case") write(root, "corpus/case.json", CASE);
  if (corpus === "a case without its recordings") {
    write(root, "corpus/case.json", JSON.stringify({ ...JSON.parse(CASE), recordings: {} }));
  }
  const scripts = service ? { "eval:replay": "touch ../../replayed" } : {};
  write(
    root,
    "services/recorded/package.json",
    JSON.stringify({ name: "recorded", private: true, scripts }),
  );
};

const evaluate = (root: string, asked: Evaluation): Promise<Outcome> =>
  new Promise((done, failed) => {
    prepare(root, asked);
    const named = asked.corpus === "none named" ? [] : ["--fixtures", join(root, "corpus")];
    const child = taskProcess(root, "eval", ["--replay", ...named]);
    let printed = "";
    child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (exit) =>
      done({
        exit,
        printed: printed.replaceAll(root, ""),
        replayed: existsSync(join(root, "replayed")),
      }),
    );
  });

/** A run is decided by what is in the repository alone, so each distinct one happens once per test process. */
const done = new Map<string, Promise<Outcome>>();

export const evaluation = () =>
  host<{ readonly root: string }, Evaluation, Outcome, null>({
    open: () => {
      const root = mkdtempSync(join(tmpdir(), "tear-eval-"));
      taskPackage(root);
      return { root };
    },
    act({ root }, asked) {
      const key = JSON.stringify([asked.corpus, asked.service]);
      const outcome = done.get(key) ?? evaluate(root, asked);
      done.set(key, outcome);
      return outcome;
    },
    observe: () => null,
    close: ({ root }) => rmSync(root, { recursive: true, force: true }),
  });
