import { REVISION_VARIABLES, SHORT_COMMIT_LENGTH } from "@stavka/inference-api";
import { Clock, Config, Console, Data, Effect, FileSystem, Option, Path, Schema } from "effect";

import {
  type Answer,
  captureAnswer,
  captureOutput,
  type ProcessCommand,
  runCommand,
  runSequentially,
} from "./run";
import { bundleWorker, writeBuildOutput } from "./worker-build";

/** One Cloudflare service of the production deployment. */
export interface DeployTarget {
  /** The Worker name its `wrangler.jsonc` must declare. */
  readonly worker: string;
  /** Workspace directory, relative to the repository root. */
  readonly directory: string;
  /** The Worker's bundle, relative to its directory. The Tear stack runs the same file. */
  readonly bundle: string;
  /** Private services must switch off `workers.dev` and preview URLs. */
  readonly visibility: "private" | "public";
  /**
   * How its Durable Objects take uploaded code. `immediate`: an object that
   * is awake restarts with it when the version goes live. Left out: Cloudflare's
   * default, such an object keeps the code it has for up to five minutes.
   */
  readonly objectUpdates?: "immediate";
}

/**
 * Production is exactly these three services, deployed in this order: a
 * service is deployed after everything it binds to.
 */
export const productionTargets: ReadonlyArray<DeployTarget> = [
  {
    worker: "stavka-inference-v2",
    directory: "services/inference",
    bundle: "dist/index.js",
    visibility: "private",
  },
  {
    worker: "stavka-commander-v2",
    directory: "services/commander",
    bundle: "dist/index.js",
    visibility: "private",
    // One version at a time. The Worker calls its objects by operation name,
    // and an object that a game or an open page kept awake ran the code from
    // before for up to five minutes: the decisions, commands and matches pages
    // and Forget answered 500 for its session. A running match gets the same
    // one restart either way; this puts it at the deployment
    // (`docs/release/rollback.md`). `cf` takes the setting as an option of
    // each upload and of each rollback, not from a configuration file, which
    // is why it stands here and not in `wrangler.jsonc`.
    objectUpdates: "immediate",
  },
  {
    worker: "stavka-app",
    directory: "apps/stavka",
    bundle: "dist/worker/index.js",
    visibility: "public",
  },
];

/**
 * `pnpm --filter @stavka/tasks bundle-workers`: bundle the three Workers with
 * esbuild, each from its `wrangler.jsonc`, into `bundle`. Nothing is uploaded
 * and no Cloudflare tool runs.
 */
export const bundleWorkers = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    for (const target of productionTargets) {
      const directory = path.join(repositoryRoot, target.directory);
      yield* Console.error(`\n> Bundle ${target.worker}`);
      yield* bundleWorker(directory, path.join(directory, target.bundle));
    }
  });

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
 * The stamp as text variables of every service. They are written into the
 * Build Output of this run only (`.cloudflare/`, ignored by git), never into a
 * tracked file; the services read them with Effect Config (`revisionConfig` in
 * `@stavka/inference-api`).
 */
export const stampVariables = (stamp: DeployStamp): Readonly<Record<string, string>> => ({
  [REVISION_VARIABLES.commit]: stamp.commit,
  [REVISION_VARIABLES.commitShort]: stamp.commitShort,
  [REVISION_VARIABLES.dirty]: String(stamp.dirty),
  [REVISION_VARIABLES.deployedAt]: stamp.deployedAt,
});

/** The workspace builds (the app's client assets), before any Worker is bundled. */
export const productionBuildTask: ReadonlyArray<ProcessCommand> = productionTargets.map((target) =>
  pnpm(
    `Build ${target.worker}`,
    "--filter",
    `./${target.directory}`,
    "--if-present",
    "run",
    "build",
  ),
);

/** The option of `cf deploy` and of `cf workers deployments create` for `objectUpdates`. */
const objectUpdateArguments = (target: DeployTarget): ReadonlyArray<string> =>
  target.objectUpdates === undefined
    ? []
    : ["--durable-objects-code-update-mode", target.objectUpdates];

/**
 * `cf deploy --prebuilt`, run in the service's directory, uploads the Build
 * Output written there and nothing else: no build and no automatic
 * configuration. With `dryRun` it validates that output and sends no request.
 * The version is tagged with its commit, which is how a rollback finds it.
 */
export const cfDeployCommand = (
  cf: string,
  target: DeployTarget,
  stamp: DeployStamp,
  dryRun: boolean,
): ProcessCommand => ({
  label: `${dryRun ? "Dry run of" : "Deploy"} ${target.worker} (${target.visibility}) at ${stamp.commitShort}`,
  executable: cf,
  arguments: [
    "deploy",
    "--prebuilt",
    "--tag",
    stamp.commitShort,
    "--message",
    `${stamp.commit}${stamp.dirty ? " (dirty)" : ""}`,
    ...objectUpdateArguments(target),
    ...(dryRun ? ["--dry-run"] : []),
  ],
});

/**
 * How to put an earlier version back, from the repository root; `cf` has no
 * rollback command. Cloudflare keeps `objectUpdates` with no Worker: a
 * rollback that does not name it is a deferred one.
 */
const rollbackCommands = (target: DeployTarget): ReadonlyArray<string> => [
  `  pnpm --filter @stavka/tasks exec cf workers versions list --worker ${target.worker}`,
  [
    `  pnpm --filter @stavka/tasks exec cf workers deployments create --worker ${target.worker} --strategy percentage --versions '[{"version_id":"<id>","percentage":100}]'`,
    ...objectUpdateArguments(target),
  ].join(" "),
];

/**
 * What production runs after the upload of `productionTargets[failed]` did not
 * succeed, and the two ways out. The failed service itself is uncertain: `cf`
 * can fail after its version went live.
 */
export const incompleteDeployment = (failed: number, stamp: DeployStamp): string => {
  const names = productionTargets.map((target) => target.worker);
  const uploaded = names.slice(0, failed);
  const touched = productionTargets.slice(0, failed + 1).reverse();
  return [
    `\nThe deployment of ${stamp.commitShort} stopped part way. Production now runs:`,
    ...uploaded.map((name) => `  ${name}: ${stamp.commitShort}`),
    `  ${names[failed]}: unknown, its upload did not finish`,
    ...names.slice(failed + 1).map((name) => `  ${name}: the version from before`),
    "Fix the cause and run the task again: it uploads all three. Or put the version from before back, in this order; a version's tag is its commit:",
    ...touched.flatMap(rollbackCommands),
  ].join("\n");
};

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
 * `cf` takes credentials from `CLOUDFLARE_API_TOKEN` and
 * `CLOUDFLARE_ACCOUNT_ID`, or from its own login when neither is set.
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
 * The origin production is reached at, and the Worker that serves it. A domain
 * belongs to one Cloudflare account, so this also says which account the three
 * services are meant for, without its id.
 */
const PRODUCTION_DOMAIN = "stavka.sands.red";
const PRODUCTION_WORKER = "stavka-app";

const FoundWorker = Schema.fromJsonString(
  Schema.Struct({
    references: Schema.Struct({
      domains: Schema.Array(Schema.Struct({ hostname: Schema.String })),
    }),
  }),
);
const CfError = Schema.fromJsonString(
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
);
const CfLogin = Schema.fromJsonString(
  Schema.Struct({ profile: Schema.Struct({ name: Schema.String }) }),
);

/** The first line of what `cf` said went wrong, without an account's id. */
const cfReason = (answer: Answer): string =>
  Option.match(Schema.decodeUnknownOption(CfError)(answer.stderr.trim()), {
    onNone: () => `cf exited ${answer.exitCode}`,
    onSome: ({ error }) => (error.message.split("\n")[0] ?? "").replace(/[0-9a-f]{32}/gi, "<id>"),
  });

/** Why the account `cf` asked is not production's; `undefined` when it is. */
export const accountProblem = (answer: Answer): string | undefined => {
  if (answer.exitCode !== 0) return cfReason(answer);
  const found = Schema.decodeUnknownOption(FoundWorker)(answer.stdout);
  if (Option.isNone(found)) return `cf did not describe the Worker ${PRODUCTION_WORKER}`;
  return found.value.references.domains.some(({ hostname }) => hostname === PRODUCTION_DOMAIN)
    ? undefined
    : `its Worker ${PRODUCTION_WORKER} does not serve that domain`;
};

/**
 * Ask `cf`, in the directory each service is uploaded from, for the Worker that
 * serves the production domain. `cf` picks its login and its account by that
 * directory (an active profile, a `.env` file), so the answer is about the
 * account the upload would go to.
 */
const accountProblems = (repositoryRoot: string, cf: string, withToken: boolean) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const problems: Array<string> = [];
    for (const target of productionTargets) {
      const ask = (label: string, ...args: ReadonlyArray<string>) =>
        captureAnswer(path.join(repositoryRoot, target.directory), {
          label,
          executable: cf,
          arguments: args,
        });
      const problem = accountProblem(
        yield* ask("Ask for the production Worker", "workers", "get", PRODUCTION_WORKER),
      );
      if (problem === undefined) continue;
      const login = withToken
        ? "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID"
        : yield* ask("Ask for the login", "auth", "whoami", "--json").pipe(
            Effect.flatMap(({ stdout }) => Schema.decodeUnknownEffect(CfLogin)(stdout)),
            Effect.match({
              onFailure: () => "the cf login",
              onSuccess: ({ profile }) => `the cf profile "${profile.name}"`,
            }),
          );
      problems.push(`${target.directory}: cf uses ${login}, and there: ${problem}`);
    }
    return problems.length === 0
      ? problems
      : [
          `production is the Cloudflare account that serves ${PRODUCTION_DOMAIN}, and cf would not upload every service to it`,
          ...problems,
        ];
  });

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

/** Why sources with uncommitted or untracked files are not deployed; `changes` is git's list of them. */
export const uncommitted = (sources: string, changes: string): string => {
  const paths = changes.split("\n").map((line) => line.trim());
  const more = paths.length - NAMED_PATHS;
  return `${sources} have ${paths.length} uncommitted or untracked path(s): ${paths
    .slice(0, NAMED_PATHS)
    .join(
      ", ",
    )}${more > 0 ? ` and ${more} more` : ""}. Commit them, or set DEPLOY_ALLOW_DIRTY=true to deploy a build stamped dirty`;
};

/** The operator's decision to deploy such sources: production, and the addon (`mod.ts`). */
export const allowDirty = Config.Boolean("DEPLOY_ALLOW_DIRTY").pipe(Config.withDefault(false));

/**
 * Production is deployed from a commit. A tree whose deployed sources have
 * uncommitted or untracked files is refused, because its stamp would name a
 * commit that is not what runs; `DEPLOY_ALLOW_DIRTY=true` is the operator's
 * explicit override, and the deployment is then stamped dirty. A commit that is
 * not on `origin/main` is refused as well, unless `DEPLOY_ALLOW_UNMERGED=true`.
 */
export const stampProblems = (found: {
  readonly commit: string | undefined;
  /** `git status --porcelain` of the deployed sources; `undefined` when git could not be asked. */
  readonly changes: string | undefined;
  readonly allowDirty: boolean;
  /** `HEAD` is `origin/main` or an ancestor of it, as far as this checkout has fetched. */
  readonly onMain: boolean;
  readonly allowUnmerged: boolean;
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
    problems.push(uncommitted("the deployed sources", found.changes));
  }
  if (!found.onMain && !found.allowUnmerged) {
    problems.push(
      "the commit is not on origin/main, so production would run code that is not merged. Merge it, run `git fetch origin` if it already is, or set DEPLOY_ALLOW_UNMERGED=true",
    );
  }
  return problems;
};

const settings = Config.all({
  // Redacted: the value is only ever tested for presence here.
  token: Config.option(Config.Redacted("CLOUDFLARE_API_TOKEN")),
  account: Config.option(Config.String("CLOUDFLARE_ACCOUNT_ID")),
  allowDirty,
  allowUnmerged: Config.Boolean("DEPLOY_ALLOW_UNMERGED").pipe(Config.withDefault(false)),
});

const git = (repositoryRoot: string, label: string, ...args: ReadonlyArray<string>) =>
  captureOutput(repositoryRoot, { label, executable: "git", arguments: args }).pipe(
    Effect.option,
    Effect.map(Option.getOrUndefined),
  );

export class DeployUsageError extends Data.TaggedError("DeployUsageError")<{
  readonly message: string;
}> {}

/** What a deployment is made from: the commit, and what git lists as changed in the deployed sources. */
const readCheckout = (repositoryRoot: string) =>
  Effect.all({
    commit: git(repositoryRoot, "Read the commit", "rev-parse", "HEAD"),
    changes: git(
      repositoryRoot,
      "Read the state of the deployed sources",
      "status",
      "--porcelain",
      "--",
      ...DEPLOYED_SOURCES,
    ),
  });

/** `--dry-run` is the one argument; pnpm may pass a leading `--`. */
export const parseDeployArguments = (
  args: ReadonlyArray<string>,
): { readonly dryRun: boolean } | string => {
  let dryRun = false;
  for (const argument of args) {
    if (argument === "--") continue;
    if (argument === "--dry-run") dryRun = true;
    else return `unknown deploy argument: ${argument}`;
  }
  return { dryRun };
};

/**
 * `pnpm run deploy:production`: check all three services are present and
 * configured as the contract requires, that the tree is a clean commit of
 * `main`, and that `cf` would upload to the account that serves production; build, bundle and write each service's Build Output stamped with that
 * commit; have `cf` validate all three; look whether the checkout is still what
 * it was; then `cf deploy --prebuilt` them in order. With `--dry-run` it ends
 * after the validation, nothing is uploaded and the commit may be of any branch. An explicit operator action; nothing else in
 * the repository calls it.
 */
export const deployProduction = (repositoryRoot: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const parsed = parseDeployArguments(args);
    if (typeof parsed === "string") return yield* new DeployUsageError({ message: parsed });
    const { dryRun } = parsed;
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
    const { commit, changes } = yield* readCheckout(repositoryRoot);
    const merged = yield* git(
      repositoryRoot,
      "Look for the commit on origin/main",
      "merge-base",
      "--is-ancestor",
      "HEAD",
      "refs/remotes/origin/main",
    );
    problems.push(
      ...stampProblems({
        commit,
        changes,
        allowDirty: found.allowDirty,
        onMain: merged !== undefined,
        allowUnmerged: found.allowUnmerged || dryRun,
      }),
    );
    if (problems.length > 0 || commit === undefined || changes === undefined) {
      return yield* new DeployNotReady({ problems });
    }
    const cf = path.join(repositoryRoot, "tools/tasks/node_modules/.bin/cf");
    const elsewhere = yield* accountProblems(repositoryRoot, cf, Option.isSome(found.token));
    if (elsewhere.length > 0) return yield* new DeployNotReady({ problems: elsewhere });
    const stamp = deployStamp(commit, changes !== "", yield* Clock.currentTimeMillis);
    if (stamp.dirty) {
      yield* Console.error(
        `\nWARNING: DEPLOY_ALLOW_DIRTY is set and the tree is dirty. Production will run code that is not commit ${stamp.commitShort}, and every service will report dirty.\n`,
      );
    }
    if (merged === undefined) {
      yield* Console.error(`\nWARNING: commit ${stamp.commitShort} is not on origin/main.\n`);
    }
    yield* Console.error(
      `${dryRun ? "Dry run of" : "Deploying"} ${productionTargets
        .map((target) => target.worker)
        .join(" -> ")} at ${stamp.commit}${stamp.dirty ? " (dirty)" : ""}${
        dryRun
          ? "; nothing is uploaded."
          : ` with ${Option.isSome(found.token) ? "CLOUDFLARE_API_TOKEN" : "the local cf login"}.`
      }`,
    );
    // Every build first, so a broken build stops the run before anything is uploaded.
    yield* runSequentially(repositoryRoot, productionBuildTask);
    for (const target of productionTargets) {
      const directory = path.join(repositoryRoot, target.directory);
      const bundle = path.join(directory, target.bundle);
      yield* Console.error(`\n> Bundle ${target.worker} and write its Build Output`);
      const config = yield* bundleWorker(directory, bundle);
      yield* writeBuildOutput(directory, bundle, config, stampVariables(stamp));
    }
    const deploy = (target: DeployTarget, dry: boolean) =>
      runCommand(path.join(repositoryRoot, target.directory))(
        cfDeployCommand(cf, target, stamp, dry),
      );
    // Every Build Output is validated first, so one that cf refuses is found before any upload.
    for (const target of productionTargets) yield* deploy(target, true);
    if (dryRun) {
      return yield* Console.error(
        `\nDry run of ${stamp.commitShort} passed: cf validated all three Build Outputs and uploaded nothing.`,
      );
    }
    // The builds took minutes: what they read may be neither the commit nor the tree of the stamp.
    const now = yield* readCheckout(repositoryRoot);
    if (now.commit !== commit || now.changes !== changes) {
      return yield* new DeployNotReady({
        problems: [
          `the commit or the deployed sources changed since the build of ${stamp.commitShort} began, so it may hold code that is not that commit. Nothing was uploaded. Deploy again from a checkout that nobody changes meanwhile`,
        ],
      });
    }
    for (const [index, target] of productionTargets.entries()) {
      // An interrupt leaves production in the same state as a failure.
      yield* deploy(target, false).pipe(
        Effect.onError(() => Console.error(incompleteDeployment(index, stamp))),
      );
    }
    yield* Console.error(
      `\nUploaded ${stamp.commitShort}. This proves upload and configuration only: probe https://${PRODUCTION_DOMAIN} and the private service path before calling the deployment healthy. The shell shows which commit each service reports.`,
    );
  });
