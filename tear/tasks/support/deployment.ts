// The production task as a Tear host: `pnpm --filter @stavka/tasks
// deploy:production` as a process, in a repository of its own per trial, with
// a stand-in for `cf`, the one command that reaches Cloudflare.
//
// The repository is the smallest one the task accepts: the task package's own
// files, three services with the names and the settings the contract asks for,
// and `origin/main`. The stand-in writes down what it made live, so a test
// knows it from there and not from what the task says.
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { host } from "@anomaly/tear/mbt";

import { git, GIT_ENV, taskPackage, write } from "./repository.ts";

/** The three services in the order production is deployed (`AGENTS.md`). */
export const WORKERS = ["stavka-inference-v2", "stavka-commander-v2", "stavka-app"] as const;
export type Worker = (typeof WORKERS)[number];
export const DIRECTORIES: Readonly<Record<Worker, string>> = {
  "stavka-inference-v2": "services/inference",
  "stavka-commander-v2": "services/commander",
  "stavka-app": "apps/stavka",
};

/** The one public origin of production (`AGENTS.md`); a Cloudflare account that serves it is the right one. */
export const DOMAIN = "stavka.sands.red";
/** Names what must never be printed: an account's id, and an API token (made up). */
export const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
export const API_TOKEN = "tear-token-0123456789-abcdefghijklmnop";
/** The `cf` login profile that is active where the credentials are another account's. */
export const OTHER_PROFILE = "another-login";

/**
 * `cf` as the task uses it, with the answers and errors of 1.2.0.
 *
 * - `cf deploy --prebuilt [--dry-run]`: reads the Build Output of the directory
 *   it runs in and, unless it is a dry run, makes it what the Worker runs.
 *   `--durable-objects-code-update-mode` says how its Durable Objects take the
 *   code; the Build Output cannot. `CF_FAILS` names a `Fault`.
 * - `cf workers get <worker>`: the Worker in the account of the login that is
 *   active in this directory. `CF_ELSEWHERE` holds an `Elsewhere`.
 * - `cf auth whoami --json`: that login's profile.
 *
 * `CF_MEANWHILE` is a command somebody else runs in the checkout during the
 * first dry run, which is after the builds.
 */
const CF = `#!/usr/bin/env node
const { execFileSync } = require("node:child_process");
const { readFileSync, writeFileSync } = require("node:fs");
const { basename } = require("node:path");
const args = process.argv.slice(2);
const elsewhere = JSON.parse(process.env.CF_ELSEWHERE);
const here = elsewhere !== null && elsewhere.in.endsWith(basename(process.cwd())) ? elsewhere.is : "production";
const refuse = (error) => {
  console.error(JSON.stringify({ error }));
  process.exit(1);
};
if (args[0] === "auth") {
  const name = here === "production" ? "default" : "${OTHER_PROFILE}";
  console.log(JSON.stringify({ authenticated: here !== "signed-out", email: "owner@tear.test", profile: { name, source: "directory" } }));
  process.exit(0);
}
if (args[0] === "workers") {
  if (here === "signed-out") refuse({ kind: "command", message: "No authentication token found." });
  if (here === "refused") {
    refuse({ kind: "api", message: "GET /accounts/${ACCOUNT_ID}/workers: Authentication error", status: 403 });
  }
  if (here === "without-it" || args[2] !== "stavka-app") {
    refuse({ kind: "api", message: "This Worker does not exist on your account.", status: 404 });
  }
  const hostname = here === "production" ? "${DOMAIN}" : "app.tear.test";
  console.log(JSON.stringify({ name: args[2], references: { domains: [{ hostname }], workers: [] } }));
  process.exit(0);
}
const config = JSON.parse(
  readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);
const dry = args.includes("--dry-run");
if (dry && config.name === "stavka-inference-v2") {
  execFileSync("sh", ["-c", process.env.CF_MEANWHILE ?? ""], { cwd: process.env.HOME });
}
const mode = args.indexOf("--durable-objects-code-update-mode");
const faults = ["output " + config.name, ...(dry ? [] : ["upload " + config.name])];
if (faults.includes(process.env.CF_FAILS)) {
  console.error("stand-in cf: refused " + config.name);
  process.exit(1);
}
if (!dry) {
  const file = process.env.CF_UPLOADS;
  const uploads = JSON.parse(readFileSync(file, "utf8"));
  const code = readFileSync(".cloudflare/output/v1/workers/default/bundle/index.js", "utf8");
  uploads.push({
    worker: config.name,
    commit: config.env.STAVKA_COMMIT.value,
    dirty: config.env.STAVKA_COMMIT_DIRTY.value,
    // Cloudflare gives a Worker both addresses unless its configuration says no.
    addresses: ["workersDev", "previewUrls"].filter((key) => config[key] !== false),
    objects: Object.keys(config.exports ?? {}),
    // Cloudflare defers the code of an object that is awake unless the upload says otherwise.
    objectUpdates: mode < 0 ? "deferred" : args[mode + 1],
    code: code.match(/(service|package)-edit-\\d+/g) ?? [],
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

/** Credentials that are not production's, for the directory of one service or all of them. */
export interface Elsewhere {
  readonly in: string;
  /**
   * What `cf` finds there: an account without the app, one with a Worker of
   * the same name, a login that may not read it, or no login.
   */
  readonly is: "without-it" | "namesake" | "refused" | "signed-out";
}

/** How a checkout or its environment differs from a clean commit of `main` and the `cf` login, for one run. */
export type Odd =
  /** The commit gives a service an address of Cloudflare's, by a setting or by leaving it out. */
  | {
      readonly is: "address";
      readonly worker: Worker;
      readonly key: "workers_dev" | "preview_urls";
      readonly value: true | null;
    }
  /** The commit names a service after another one. */
  | { readonly is: "name"; readonly worker: Worker; readonly name: Worker }
  /** The environment holds an API token, an account id, or both. */
  | { readonly is: "credentials"; readonly has: "token" | "account" | "both" }
  /** A source the Commander is built from changed without a commit; `DEPLOY_ALLOW_DIRTY` or not. */
  | { readonly is: "dirty"; readonly in: "service" | "package"; readonly allowed: boolean }
  /** Somebody else commits in the checkout, or changes a deployed source, while the task runs. */
  | { readonly is: "meanwhile"; readonly does: "commit" | "edit" };

export type Call =
  /** A commit that changes a deployed source; it is not on `origin/main` yet. */
  | { readonly as: "commit" }
  /** `origin/main` moves to the commit. */
  | { readonly as: "merge" }
  /** A deployed source changes without a commit. */
  | { readonly as: "edit" }
  | {
      readonly as: "deploy";
      readonly dryRun: boolean;
      readonly fault: Fault | null;
      readonly elsewhere: Elsewhere | null;
      readonly odd?: Odd;
    };

/** One Worker that `cf` made live, with the revision its Build Output carried. */
export interface Upload {
  readonly worker: string;
  readonly commit: string;
  readonly dirty: string;
  /** The addresses of Cloudflare's it has beside its own domain. */
  readonly addresses: ReadonlyArray<string>;
  /** The Durable Object classes it declares. */
  readonly objects: ReadonlyArray<string>;
  /** How an object of it that is awake takes this code: `immediate`, or `deferred` for up to five minutes. */
  readonly objectUpdates: string;
  /** The edits (`<service|package>-edit-<n>`) that are in the uploaded code. */
  readonly code: ReadonlyArray<string>;
}

/** What one run of the task did. */
export interface Outcome {
  readonly exit: number | null;
  readonly printed: string;
  /** What `cf` made live during the run, in order. */
  readonly uploads: ReadonlyArray<Upload>;
  readonly head: string;
  /** The edits the Commander's sources had, as `Upload.code` names them. */
  readonly sources: ReadonlyArray<string>;
}

export interface Trial {
  readonly root: string;
  /** The file the stand-in writes its uploads to. */
  readonly uploads: string;
  edits: number;
}

/** The sources of the Commander that a test edits. */
const EDITED = {
  service: "services/commander/src/edit.ts",
  package: "packages/edited/src/edit.ts",
} as const;

const settingsOf = (worker: Worker): Record<string, unknown> => ({
  name: worker,
  main: "src/index.ts",
  compatibility_date: "2026-08-02",
  workers_dev: false,
  preview_urls: false,
  ...(worker === "stavka-app"
    ? {}
    : {
        durable_objects: { bindings: [{ name: "STORE", class_name: "Store" }] },
        migrations: [{ tag: "v1", new_sqlite_classes: ["Store"] }],
      }),
});

const commitAll = (trial: Trial, message: string): void => {
  git(trial.root, "add", "--all");
  git(trial.root, "commit", "--quiet", "--message", message);
};

const open = (): Trial => {
  const root = mkdtempSync(join(tmpdir(), "tear-deploy-"));
  const trial = { root, uploads: join(root, ".uploads.json"), edits: 0 };
  taskPackage(root);
  write(root, "tools/tasks/node_modules/.bin/cf", CF);
  chmodSync(join(root, "tools/tasks/node_modules/.bin/cf"), 0o755);

  write(
    root,
    ".gitignore",
    "node_modules\ndist\n.cloudflare\n.uploads.json\n/packages/*\n!/packages/edited\n/.*/\n",
  );
  for (const worker of WORKERS) {
    const directory = DIRECTORIES[worker];
    write(root, `${directory}/package.json`, `{ "name": "${worker}", "private": true }\n`);
    write(root, `${directory}/src/index.ts`, "export default {};\n");
    write(root, `${directory}/wrangler.jsonc`, JSON.stringify(settingsOf(worker)));
  }
  write(
    root,
    "services/commander/src/index.ts",
    `export { edit } from "./edit";
export { shared } from "../../../packages/edited/src/edit";
export default {};
`,
  );
  edit(trial, "service");
  edit(trial, "package");
  git(root, "init", "--quiet", "--initial-branch=main");
  commitAll(trial, "first");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return trial;
};

const edit = (trial: Trial, where: keyof typeof EDITED = "service"): void => {
  trial.edits += 1;
  const name = where === "service" ? "edit" : "shared";
  write(trial.root, EDITED[where], `export const ${name} = "${where}-edit-${trial.edits}";\n`);
};

const merge = (trial: Trial): void => {
  git(trial.root, "update-ref", "refs/remotes/origin/main", "HEAD");
};

/** Makes the checkout odd for one run; what it returns is the run's environment. */
const make = (trial: Trial, odd: Odd): Record<string, string> => {
  switch (odd.is) {
    case "credentials":
      return {
        ...(odd.has === "account" ? {} : { CLOUDFLARE_API_TOKEN: API_TOKEN }),
        ...(odd.has === "token" ? {} : { CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID }),
      };
    case "dirty":
      edit(trial, odd.in);
      return odd.allowed ? { DEPLOY_ALLOW_DIRTY: "true" } : {};
    case "meanwhile":
      return {
        CF_MEANWHILE:
          odd.does === "edit"
            ? `echo '// changed' >> ${EDITED.service}`
            : "git commit --quiet --allow-empty --message meanwhile",
      };
    case "address":
    case "name": {
      const { [odd.is === "name" ? "name" : odd.key]: _, ...others } = settingsOf(odd.worker);
      const value = odd.is === "name" ? { name: odd.name } : odd.value && { [odd.key]: odd.value };
      write(
        trial.root,
        `${DIRECTORIES[odd.worker]}/wrangler.jsonc`,
        JSON.stringify({ ...others, ...value }),
      );
      commitAll(trial, odd.is);
      merge(trial);
      return {};
    }
  }
};

const run = (
  trial: Trial,
  { dryRun, fault, elsewhere }: Extract<Call, { readonly as: "deploy" }>,
  odd: Readonly<Record<string, string>>,
): Promise<Outcome> =>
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
          ...odd,
          HOME: trial.root,
          XDG_CONFIG_HOME: join(trial.root, ".config"),
          CF_UPLOADS: trial.uploads,
          CF_ELSEWHERE: JSON.stringify(elsewhere),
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
        sources: Object.values(EDITED).flatMap(
          (file) => readFileSync(join(trial.root, file), "utf8").match(/\w+-edit-\d+/g) ?? [],
        ),
      }),
    );
  });

const deploy = async (
  trial: Trial,
  call: Extract<Call, { readonly as: "deploy" }>,
): Promise<Outcome> => {
  if (call.odd === undefined) return run(trial, call, {});
  const [head, main] = ["HEAD", "refs/remotes/origin/main"].map((ref) =>
    git(trial.root, "rev-parse", ref),
  ) as [string, string];
  const outcome = await run(trial, call, make(trial, call.odd));
  git(trial.root, "reset", "--quiet", "--hard", head);
  git(trial.root, "update-ref", "refs/remotes/origin/main", main);
  return outcome;
};

export const deployment = () =>
  host<Trial, Call, Outcome | null, { readonly head: string }>({
    open,
    async act(trial, call) {
      if (call.as === "deploy") return deploy(trial, call);
      if (call.as === "merge") merge(trial);
      else edit(trial);
      if (call.as === "commit") commitAll(trial, `edit ${trial.edits}`);
      return null;
    },
    observe: (trial) => ({ head: git(trial.root, "rev-parse", "HEAD") }),
    close: (trial) => rmSync(trial.root, { recursive: true, force: true }),
  });
