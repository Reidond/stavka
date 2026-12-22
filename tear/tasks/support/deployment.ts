// The production task as a Tear host: `pnpm --filter @stavka/tasks
// deploy:production` as a process, in a repository of its own per trial, with
// a stand-in for `cf`, the one command that reaches Cloudflare.
//
// The repository is the smallest one the task accepts: the task package's own
// files, three services with the names and the settings the contract asks for,
// and `origin/main`. The stand-in writes down what it made live, so a test
// knows it from there and not from what the task says.
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { host } from "@anomaly/tear/mbt";

const REPOSITORY = fileURLToPath(new URL("../../..", import.meta.url));

/** The three services in the order production is deployed (`AGENTS.md`). */
export const WORKERS = ["stavka-inference-v2", "stavka-commander-v2", "stavka-app"] as const;
export type Worker = (typeof WORKERS)[number];
const DIRECTORIES: Readonly<Record<Worker, string>> = {
  "stavka-inference-v2": "services/inference",
  "stavka-commander-v2": "services/commander",
  "stavka-app": "apps/stavka",
};

/**
 * `cf deploy --prebuilt [--dry-run]`: reads the Build Output of the directory
 * it runs in and, unless it is a dry run, makes it what the Worker runs.
 * `CF_FAILS` names a `Fault`.
 */
const CF = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs");
const args = process.argv.slice(2);
const config = JSON.parse(
  readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);
const dry = args.includes("--dry-run");
const faults = ["output " + config.name, ...(dry ? [] : ["upload " + config.name])];
if (faults.includes(process.env.CF_FAILS)) {
  console.error("stand-in cf: refused " + config.name);
  process.exit(1);
}
if (!dry) {
  const file = process.env.CF_UPLOADS;
  const uploads = JSON.parse(readFileSync(file, "utf8"));
  uploads.push({
    worker: config.name,
    commit: config.env.STAVKA_COMMIT.value,
    dirty: config.env.STAVKA_COMMIT_DIRTY.value,
  });
  writeFileSync(file, JSON.stringify(uploads));
}
`;

/** What `cf` refuses of a service. */
export interface Fault {
  /** `output`: its Build Output, dry run or not. `upload`: only the real upload, as an outage does. */
  readonly at: "output" | "upload";
  readonly worker: Worker;
}

export type Call =
  /** A commit that changes a deployed source; it is not on `origin/main` yet. */
  | { readonly as: "commit" }
  /** `origin/main` moves to the commit. */
  | { readonly as: "merge" }
  /** A deployed source changes without a commit. */
  | { readonly as: "edit" }
  | { readonly as: "deploy"; readonly dryRun: boolean; readonly fault: Fault | null };

/** One Worker that `cf` made live, with the revision its Build Output carried. */
export interface Upload {
  readonly worker: string;
  readonly commit: string;
  readonly dirty: string;
}

/** What one run of the task did. */
export interface Outcome {
  readonly exit: number | null;
  readonly printed: string;
  /** What `cf` made live during the run, in order. */
  readonly uploads: ReadonlyArray<Upload>;
  readonly head: string;
}

export interface Trial {
  readonly root: string;
  /** The file the stand-in writes its uploads to. */
  readonly uploads: string;
  edits: number;
}

/** Git without this machine's settings and clock, so the same steps give the same commits. */
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "tear",
  GIT_AUTHOR_EMAIL: "tear@tear.test",
  GIT_COMMITTER_NAME: "tear",
  GIT_COMMITTER_EMAIL: "tear@tear.test",
  GIT_AUTHOR_DATE: "2026-12-22T00:00:00Z",
  GIT_COMMITTER_DATE: "2026-12-22T00:00:00Z",
};

const git = (root: string, ...args: ReadonlyArray<string>): string => {
  const run = spawnSync("git", args, { cwd: root, env: GIT_ENV, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

const write = (root: string, file: string, text: string): void => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};

/** A directory whose entries are links to the installed packages of the real one, all but `cf`. */
const linkModules = (from: string, to: string): void => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (!name.startsWith(".") && name !== "cf") symlinkSync(join(from, name), join(to, name));
  }
};

const commitAll = (trial: Trial, message: string): void => {
  git(trial.root, "add", "--all");
  git(trial.root, "commit", "--quiet", "--message", message);
};

const open = (): Trial => {
  const root = mkdtempSync(join(tmpdir(), "tear-deploy-"));
  const trial = { root, uploads: join(root, ".uploads.json"), edits: 0 };
  // The task, and the packages it reads by path or by name.
  for (const part of ["package.json", "src"]) {
    cpSync(join(REPOSITORY, "tools/tasks", part), join(root, "tools/tasks", part), {
      recursive: true,
    });
  }
  linkModules(join(REPOSITORY, "tools/tasks/node_modules"), join(root, "tools/tasks/node_modules"));
  // `tsx`, which the task's script names, is the root's.
  linkModules(join(REPOSITORY, "node_modules"), join(root, "node_modules"));
  symlinkSync(join(REPOSITORY, "packages"), join(root, "packages"));
  write(root, "tools/tasks/node_modules/.bin/cf", CF);
  chmodSync(join(root, "tools/tasks/node_modules/.bin/cf"), 0o755);

  write(root, ".gitignore", "node_modules\ndist\n.cloudflare\n.uploads.json\n/packages\n/.*/\n");
  write(root, "package.json", '{ "name": "production", "private": true }\n');
  write(
    root,
    "pnpm-workspace.yaml",
    'packages: ["apps/*", "services/*", "tools/*"]\nverifyDepsBeforeRun: false\n',
  );
  for (const worker of WORKERS) {
    const directory = DIRECTORIES[worker];
    write(root, `${directory}/package.json`, `{ "name": "${worker}", "private": true }\n`);
    write(root, `${directory}/src/index.ts`, "export default {};\n");
    write(
      root,
      `${directory}/wrangler.jsonc`,
      JSON.stringify({
        name: worker,
        main: "src/index.ts",
        compatibility_date: "2026-08-02",
        workers_dev: false,
        preview_urls: false,
      }),
    );
  }
  git(root, "init", "--quiet", "--initial-branch=main");
  commitAll(trial, "first");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return trial;
};

const edit = (trial: Trial): void => {
  trial.edits += 1;
  write(trial.root, "services/commander/src/edit.ts", `export const edit = ${trial.edits};\n`);
};

const deploy = (trial: Trial, dryRun: boolean, fault: Fault | null): Promise<Outcome> =>
  new Promise((done, failed) => {
    writeFileSync(trial.uploads, "[]");
    // The operator's own Cloudflare settings and login must not reach the task from here.
    const env = Object.fromEntries(
      Object.entries(GIT_ENV).filter(([name]) => !/^(CLOUDFLARE|CF|DEPLOY)_/.test(name)),
    );
    const child = spawn(
      "pnpm",
      ["--filter", "@stavka/tasks", "deploy:production", ...(dryRun ? ["--dry-run"] : [])],
      {
        cwd: trial.root,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...env,
          HOME: trial.root,
          XDG_CONFIG_HOME: join(trial.root, ".config"),
          CF_UPLOADS: trial.uploads,
          CF_FAILS: fault === null ? "" : `${fault.at} ${fault.worker}`,
        },
      },
    );
    let printed = "";
    child.stdout.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    child.stderr.on("data", (chunk: Buffer) => (printed += chunk.toString("utf8")));
    child.once("error", failed);
    child.once("close", (exit) =>
      done({
        exit,
        printed: printed.replaceAll(trial.root, ""),
        uploads: JSON.parse(readFileSync(trial.uploads, "utf8")) as ReadonlyArray<Upload>,
        head: git(trial.root, "rev-parse", "HEAD"),
      }),
    );
  });

export const deployment = () =>
  host<Trial, Call, Outcome | null, { readonly head: string }>({
    open,
    async act(trial, call) {
      if (call.as === "deploy") return deploy(trial, call.dryRun, call.fault);
      if (call.as === "merge") git(trial.root, "update-ref", "refs/remotes/origin/main", "HEAD");
      else edit(trial);
      if (call.as === "commit") commitAll(trial, `edit ${trial.edits}`);
      return null;
    },
    observe: (trial) => ({ head: git(trial.root, "rev-parse", "HEAD") }),
    close: (trial) => rmSync(trial.root, { recursive: true, force: true }),
  });
