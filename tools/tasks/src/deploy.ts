import { Config, Console, Data, Effect, FileSystem, Option, Path } from "effect";

import { type ProcessCommand, runSequentially } from "./run";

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

/**
 * Every build first, so a broken build stops the run before anything is
 * uploaded; then one `wrangler deploy` per service, in order. Wrangler reads
 * the configuration in the service's directory, or the one a build redirected
 * it to (`.wrangler/deploy/config.json`, as the Cloudflare Vite plugin writes).
 */
export const productionDeployTask: ReadonlyArray<ProcessCommand> = [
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
      `Deploy ${target.worker} (${target.visibility})`,
      "--filter",
      `./${target.directory}`,
      "exec",
      "wrangler",
      "deploy",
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

const credentials = Config.all({
  // Redacted: the value is only ever tested for presence here.
  token: Config.option(Config.redacted("CLOUDFLARE_API_TOKEN")),
  account: Config.option(Config.string("CLOUDFLARE_ACCOUNT_ID")),
});

/**
 * `pnpm run deploy:production`: check all three services are present and
 * configured as the contract requires, then build and deploy them in order.
 * An explicit operator action; nothing else in the repository calls it.
 */
export const deployProduction = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const found = yield* credentials;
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
    if (problems.length > 0) return yield* new DeployNotReady({ problems });
    yield* Console.error(
      `Deploying ${productionTargets.map((target) => target.worker).join(" -> ")} with ${
        Option.isSome(found.token) ? "CLOUDFLARE_API_TOKEN" : "the local Wrangler login"
      }.`,
    );
    yield* runSequentially(repositoryRoot, productionDeployTask);
    yield* Console.error(
      "\nUploaded. This proves upload and configuration only: probe https://stavka.sands.red and the private service path before calling the deployment healthy.",
    );
  });
