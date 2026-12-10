import { REVISION_VARIABLES, SHORT_COMMIT_LENGTH } from "@stavka/inference-api";
import { Clock, Config, Console, Data, Effect, FileSystem, Option, Path } from "effect";

import { captureOutput, type ProcessCommand, runSequentially } from "./run";

/** One Cloudflare service of the production deployment. */
export interface DeployTarget {
  /** The Worker name its Wrangler configuration must declare. */
  readonly worker: string;
  /** Workspace directory, relative to the repository root. */
  readonly directory: string;
  /** Private services must switch off `workers.dev` and preview URLs. */
  readonly visibility: "private" | "public";
}

/**
 * Production is exactly these three services, deployed in this order: a
 * service is deployed after everything it binds to.
 */
export const productionTargets: ReadonlyArray<DeployTarget> = [
  { worker: "stavka-inference-v2", directory: "services/inference", visibility: "private" },
  { worker: "stavka-commander-v2", directory: "services/commander", visibility: "private" },
  { worker: "stavka-app", directory: "apps/stavka", visibility: "public" },
];

const pnpm = (label: string, ...args: ReadonlyArray<string>): ProcessCommand => ({
  label,
  executable: "pnpm",
  arguments: args,
});

/** Which commit a deployment is made from; every service reports it afterwards. */
export interface DeployStamp {
  /** The full SHA of `HEAD`. */
  readonly commit: string;
  readonly commitShort: string;
  /** The deployed sources had uncommitted or untracked files when the task started. */
  readonly dirty: boolean;
  /** When the task started, ISO 8601 UTC. The same for all three services. */
  readonly deployedAt: string;
}

export const deployStamp = (commit: string, dirty: boolean, nowMs: number): DeployStamp => ({
  commit,
  commitShort: commit.slice(0, SHORT_COMMIT_LENGTH),
  dirty,
  deployedAt: new Date(nowMs).toISOString(),
});

/**
 * The stamp as `wrangler deploy` arguments. Wrangler 4 takes `--var KEY:VALUE`
 * and splits at the first colon, so the colons of the time are part of the
 * value. Variables given this way are bound for this deployment only and are
 * written to no file; the services read them with Effect Config
 * (`revisionConfig` in `@stavka/inference-api`).
 */
export const stampArguments = (stamp: DeployStamp): ReadonlyArray<string> => [
  "--var",
  `${REVISION_VARIABLES.commit}:${stamp.commit}`,
  "--var",
  `${REVISION_VARIABLES.commitShort}:${stamp.commitShort}`,
  "--var",
  `${REVISION_VARIABLES.dirty}:${String(stamp.dirty)}`,
  "--var",
  `${REVISION_VARIABLES.deployedAt}:${stamp.deployedAt}`,
];

/**
 * Every build first, so a broken build stops the run before anything is
 * uploaded; then one `wrangler deploy` per service, in order, each with the
 * same stamp. Wrangler reads the configuration in the service's directory, or
 * the one a build redirected it to (`.wrangler/deploy/config.json`, as the
 * Cloudflare Vite plugin writes).
 */
export const productionDeployTask = (stamp: DeployStamp): ReadonlyArray<ProcessCommand> => [
  ...productionTargets.map((target) =>
    pnpm(
      `Build ${target.worker}`,
      "--filter",
      `./${target.directory}`,
      "--if-present",
      "run",
      "build",
    ),
  ),
  ...productionTargets.map((target) =>
    pnpm(
      `Deploy ${target.worker} (${target.visibility}) at ${stamp.commitShort}`,
      "--filter",
      `./${target.directory}`,
      "exec",
      "wrangler",
      "deploy",
      ...stampArguments(stamp),
    ),
  ),
];

export class DeployNotReady extends Data.TaggedError("DeployNotReady")<{
  readonly problems: ReadonlyArray<string>;
}> {}

/** Remove `//` and block comments so a JSONC file can be searched. */
const withoutComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1");

const declares = (config: string, key: string, value: string): boolean =>
  new RegExp(`"${key}"\\s*:\\s*${value}(\\s|,|})`).test(config);

/** What is wrong with one service's Wrangler configuration; empty when nothing is. */
export const configurationProblems = (
  target: DeployTarget,
  wranglerConfig: string | undefined,
): ReadonlyArray<string> => {
  if (wranglerConfig === undefined) {
    return [`${target.directory}: no wrangler.jsonc; the service is not in this checkout yet`];
  }
  const config = withoutComments(wranglerConfig);
  const problems: Array<string> = [];
  if (!declares(config, "name", `"${target.worker}"`)) {
    problems.push(`${target.directory}/wrangler.jsonc: "name" must be "${target.worker}"`);
  }
  if (target.visibility === "private") {
    for (const key of ["workers_dev", "preview_urls"]) {
      if (!declares(config, key, "false")) {
        problems.push(
          `${target.directory}/wrangler.jsonc: a private service needs "${key}": false`,
        );
      }
    }
  }
  return problems;
};

/**
 * Wrangler takes credentials from `CLOUDFLARE_API_TOKEN` and
 * `CLOUDFLARE_ACCOUNT_ID`, or from its own local login when neither is set.
 * One without the other is a mistake; say so before uploading anything.
 */
export const credentialProblems = (present: {
  readonly token: boolean;
  readonly account: boolean;
}): ReadonlyArray<string> =>
  present.token === present.account
    ? []
    : [
        present.token
          ? "CLOUDFLARE_API_TOKEN is set without CLOUDFLARE_ACCOUNT_ID"
          : "CLOUDFLARE_ACCOUNT_ID is set without CLOUDFLARE_API_TOKEN",
      ];

/**
 * Everything a deployed Worker is built from: the workspaces and the root
 * files that decide their dependencies and compilation. The addon, the game
 * host's files and an operator's own untracked files are not part of a Worker
 * and do not make a deployment dirty.
 */
export const DEPLOYED_SOURCES: ReadonlyArray<string> = [
  "apps",
  "packages",
  "services",
  "tools",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "vite.config.ts",
];

/** How many changed paths a refusal names before it says how many more there are. */
const NAMED_PATHS = 5;

/**
 * Production is deployed from a commit. A tree whose deployed sources have
 * uncommitted or untracked files is refused, because its stamp would name a
 * commit that is not what runs; `DEPLOY_ALLOW_DIRTY=true` is the operator's
 * explicit override, and the deployment is then stamped dirty.
 */
export const stampProblems = (found: {
  readonly commit: string | undefined;
  /** `git status --porcelain` of the deployed sources; `undefined` when git could not be asked. */
  readonly changes: string | undefined;
  readonly allowDirty: boolean;
}): ReadonlyArray<string> => {
  const problems: Array<string> = [];
  if (found.commit === undefined || !/^[0-9a-f]{40,64}$/.test(found.commit)) {
    problems.push(
      "cannot read the commit: `git rev-parse HEAD` did not print a commit; deploy from a git checkout",
    );
  }
  if (found.changes === undefined) {
    problems.push("cannot read the state of the tree: `git status --porcelain` failed");
  } else if (found.changes !== "" && !found.allowDirty) {
    const paths = found.changes.split("\n").map((line) => line.trim());
    const more = paths.length - NAMED_PATHS;
    problems.push(
      `the deployed sources have ${paths.length} uncommitted or untracked path(s): ${paths
        .slice(0, NAMED_PATHS)
        .join(
          ", ",
        )}${more > 0 ? ` and ${more} more` : ""}. Commit them, or set DEPLOY_ALLOW_DIRTY=true to deploy a build stamped dirty`,
    );
  }
  return problems;
};

const settings = Config.all({
  // Redacted: the value is only ever tested for presence here.
  token: Config.option(Config.redacted("CLOUDFLARE_API_TOKEN")),
  account: Config.option(Config.string("CLOUDFLARE_ACCOUNT_ID")),
  allowDirty: Config.boolean("DEPLOY_ALLOW_DIRTY").pipe(Config.withDefault(false)),
});

const git = (repositoryRoot: string, label: string, ...args: ReadonlyArray<string>) =>
  captureOutput(repositoryRoot, { label, executable: "git", arguments: args }).pipe(
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );

/**
 * `pnpm run deploy:production`: check all three services are present and
 * configured as the contract requires and that the tree is a clean commit,
 * then build and deploy them in order, each stamped with that commit. An
 * explicit operator action; nothing else in the repository calls it.
 */
export const deployProduction = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found = yield* settings;
    const problems: Array<string> = [
      ...credentialProblems({
        token: Option.isSome(found.token),
        account: Option.isSome(found.account),
      }),
    ];
    for (const target of productionTargets) {
      const file = path.join(repositoryRoot, target.directory, "wrangler.jsonc");
      const text = yield* fs.readFileString(file).pipe(Effect.option);
      problems.push(...configurationProblems(target, Option.getOrUndefined(text)));
    }
    const commit = yield* git(repositoryRoot, "Read the commit", "rev-parse", "HEAD");
    const changes = yield* git(
      repositoryRoot,
      "Read the state of the deployed sources",
      "status",
      "--porcelain",
      "--",
      ...DEPLOYED_SOURCES,
    );
    problems.push(...stampProblems({ commit, changes, allowDirty: found.allowDirty }));
    if (problems.length > 0 || commit === undefined || changes === undefined) {
      return yield* new DeployNotReady({ problems });
    }
    const stamp = deployStamp(commit, changes !== "", yield* Clock.currentTimeMillis);
    if (stamp.dirty) {
      yield* Console.error(
        `\nWARNING: DEPLOY_ALLOW_DIRTY is set and the tree is dirty. Production will run code that is not commit ${stamp.commitShort}, and every service will report dirty.\n`,
      );
    }
    yield* Console.error(
      `Deploying ${productionTargets.map((target) => target.worker).join(" -> ")} at ${stamp.commit}${
        stamp.dirty ? " (dirty)" : ""
      } with ${Option.isSome(found.token) ? "CLOUDFLARE_API_TOKEN" : "the local Wrangler login"}.`,
    );
    yield* runSequentially(repositoryRoot, productionDeployTask(stamp));
    yield* Console.error(
      `\nUploaded ${stamp.commitShort}. This proves upload and configuration only: probe https://stavka.sands.red and the private service path before calling the deployment healthy. The shell shows which commit each service reports.`,
    );
  });
