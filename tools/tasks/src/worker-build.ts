import { builtinModules } from "node:module";

import { Data, Effect, FileSystem, Path, Schema } from "effect";
import * as esbuild from "esbuild";

/**
 * The fields of a `wrangler.jsonc` that the Stavka Workers use. The file stays
 * the one description of each Worker: the Tear stack reads it, and the
 * production task turns it into the Build Output that `cf deploy --prebuilt`
 * uploads. A field outside this list fails the build instead of being left
 * out of a deployment unseen.
 */
const WranglerConfig = Schema.Struct({
  $schema: Schema.optionalKey(Schema.String),
  name: Schema.String,
  main: Schema.String,
  compatibility_date: Schema.String,
  compatibility_flags: Schema.optionalKey(Schema.Array(Schema.String)),
  workers_dev: Schema.optionalKey(Schema.Boolean),
  preview_urls: Schema.optionalKey(Schema.Boolean),
  routes: Schema.optionalKey(
    Schema.Array(Schema.Struct({ pattern: Schema.String, custom_domain: Schema.Literal(true) })),
  ),
  ai: Schema.optionalKey(Schema.Struct({ binding: Schema.String })),
  assets: Schema.optionalKey(
    Schema.Struct({
      directory: Schema.String,
      binding: Schema.String,
      not_found_handling: Schema.optionalKey(
        Schema.Literals(["single-page-application", "404-page", "none"]),
      ),
      run_worker_first: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  services: Schema.optionalKey(
    Schema.Array(Schema.Struct({ binding: Schema.String, service: Schema.String })),
  ),
  vpc_services: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        binding: Schema.String,
        service_id: Schema.String,
        remote: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  ),
  durable_objects: Schema.optionalKey(
    Schema.Struct({
      bindings: Schema.Array(Schema.Struct({ name: Schema.String, class_name: Schema.String })),
    }),
  ),
  // Only classes created as SQLite classes: a rename, delete or transfer
  // needs its own export state and is refused until it is written here.
  migrations: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ tag: Schema.String, new_sqlite_classes: Schema.Array(Schema.String) }),
    ),
  ),
  triggers: Schema.optionalKey(Schema.Struct({ crons: Schema.Array(Schema.String) })),
  vars: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  observability: Schema.optionalKey(
    Schema.Struct({
      enabled: Schema.optionalKey(Schema.Boolean),
      logs: Schema.optionalKey(
        Schema.Struct({
          enabled: Schema.optionalKey(Schema.Boolean),
          head_sampling_rate: Schema.optionalKey(Schema.Number),
        }),
      ),
    }),
  ),
});
export type WranglerConfig = typeof WranglerConfig.Type;

export class WorkerBuildFailed extends Data.TaggedError("WorkerBuildFailed")<{
  readonly directory: string;
  readonly message: string;
}> {}

/**
 * `wrangler.jsonc` is JSON with comments and trailing commas. Comments and a
 * comma before `}` or `]` are removed outside strings only; an unterminated
 * string or block comment is an error, as is anything `JSON.parse` refuses.
 */
export const parseJsonc = (text: string): unknown => {
  let out = "";
  /** Index in `out` of a comma outside strings with only whitespace after it. */
  let pendingComma = -1;
  let index = 0;
  while (index < text.length) {
    const char = text.charAt(index);
    if (char === '"') {
      let end = index + 1;
      while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) throw new Error("unterminated string");
      out += text.slice(index, end + 1);
      pendingComma = -1;
      index = end + 1;
    } else if (char === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index);
      index = end === -1 ? text.length : end;
    } else if (char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end === -1) throw new Error("unterminated block comment");
      out += " ";
      index = end + 2;
    } else {
      if ((char === "}" || char === "]") && pendingComma !== -1) {
        out = `${out.slice(0, pendingComma)} ${out.slice(pendingComma + 1)}`;
      }
      if (char === ",") pendingComma = out.length;
      else if (!/\s/.test(char)) pendingComma = -1;
      out += char;
      index += 1;
    }
  }
  return JSON.parse(out);
};

/** Read and check the `wrangler.jsonc` of one Worker's directory. */
export const readWranglerConfig = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(directory, "wrangler.jsonc");
    const failed = (message: string) => new WorkerBuildFailed({ directory, message });
    const text = yield* fs
      .readFileString(file)
      .pipe(Effect.mapError(() => failed(`cannot read ${file}`)));
    const raw = yield* Effect.try({
      try: () => parseJsonc(text),
      catch: (cause) => failed(`${file} is not JSONC: ${String(cause)}`),
    });
    return yield* Schema.decodeUnknownEffect(WranglerConfig, { onExcessProperty: "error" })(
      raw,
    ).pipe(Effect.mapError((issue) => failed(`${file}: ${issue.message}`)));
  });

/**
 * Node built-ins stay imports of the runtime: with `nodejs_compat` workerd
 * provides them as `node:*` modules, so a bare `fs` is written as `node:fs`.
 */
const nodeBuiltins: esbuild.Plugin = {
  name: "stavka-node-builtins",
  setup(build) {
    const names = new Set(builtinModules.filter((name) => !name.startsWith("_")));
    build.onResolve({ filter: /^(node:)?[a-z_][a-z0-9_/]*$/ }, (args) => {
      const bare = args.path.replace(/^node:/, "");
      return names.has(bare) ? { path: `node:${bare}`, external: true } : undefined;
    });
  },
};

/** The module a Worker's bundle is written to, relative to its directory's `dist`. */
export const BUNDLE_MODULE = "index.js";

/**
 * Bundle one Worker from the `main` of its `wrangler.jsonc` into one ES
 * module, as workerd loads it: the `workerd`/`worker`/`browser` export
 * conditions, Node built-ins and `cloudflare:*` left to the runtime, class and
 * function names kept. Tear runs this file, and the production task uploads
 * this same file.
 */
export const bundleWorker = (directory: string, outfile: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const config = yield* readWranglerConfig(directory);
    yield* Effect.tryPromise({
      try: () =>
        esbuild.build({
          absWorkingDir: directory,
          entryPoints: [path.join(directory, config.main)],
          outfile,
          bundle: true,
          format: "esm",
          platform: "neutral",
          target: "es2024",
          conditions: ["workerd", "worker", "browser"],
          mainFields: ["browser", "module", "main"],
          external: ["cloudflare:*"],
          plugins: [nodeBuiltins],
          define: { "process.env.NODE_ENV": '"production"' },
          keepNames: true,
          minify: false,
          sourcemap: false,
          logLevel: "warning",
        }),
      catch: (cause) => new WorkerBuildFailed({ directory, message: `esbuild: ${String(cause)}` }),
    });
    return config;
  });

type Binding = Readonly<Record<string, unknown>>;

/**
 * The `worker.config.json` of the Build Output Specification for one Worker:
 * its `wrangler.jsonc`, field for field as Cloudflare's Wrangler-to-cf
 * reference maps it, plus `variables` as text bindings (the revision stamp).
 * Durable Object migrations become export declarations of the same classes,
 * so the deployed objects keep their identity and data. Secrets are not
 * bindings here; `cf deploy` keeps the ones the Worker already has.
 */
export const workerOutputConfig = (
  config: WranglerConfig,
  variables: Readonly<Record<string, string>>,
) => {
  const env: Record<string, Binding> = {};
  const bind = (name: string, binding: Binding) => {
    if (name in env) throw new Error(`binding ${name} is declared twice`);
    env[name] = binding;
  };
  for (const [name, value] of Object.entries(config.vars ?? {})) {
    bind(name, { type: "text", value });
  }
  for (const [name, value] of Object.entries(variables)) bind(name, { type: "text", value });
  if (config.ai !== undefined) bind(config.ai.binding, { type: "ai" });
  if (config.assets !== undefined) bind(config.assets.binding, { type: "assets" });
  for (const entry of config.services ?? []) {
    bind(entry.binding, { type: "worker", worker: entry.service });
  }
  for (const entry of config.vpc_services ?? []) {
    bind(entry.binding, { type: "vpc-service", id: entry.service_id });
  }
  for (const entry of config.durable_objects?.bindings ?? []) {
    bind(entry.name, { type: "durable-object", worker: config.name, exportName: entry.class_name });
  }
  const exports: Record<string, Binding> = {};
  for (const migration of config.migrations ?? []) {
    for (const className of migration.new_sqlite_classes) {
      exports[className] = { type: "durable-object", storage: "sqlite" };
    }
  }
  const logs = config.observability?.logs;
  return {
    name: config.name,
    compatibilityDate: config.compatibility_date,
    ...(config.compatibility_flags === undefined
      ? {}
      : { compatibilityFlags: config.compatibility_flags }),
    ...(config.workers_dev === undefined ? {} : { workersDev: config.workers_dev }),
    ...(config.preview_urls === undefined ? {} : { previewUrls: config.preview_urls }),
    ...(config.routes === undefined
      ? {}
      : { domains: config.routes.map((route) => route.pattern) }),
    ...(config.triggers === undefined
      ? {}
      : {
          triggers: config.triggers.crons.map((schedule) => ({ type: "scheduled", schedule })),
        }),
    ...(config.assets === undefined
      ? {}
      : {
          assets: {
            ...(config.assets.not_found_handling === undefined
              ? {}
              : { notFoundHandling: config.assets.not_found_handling }),
            ...(config.assets.run_worker_first === undefined
              ? {}
              : { runWorkerFirst: config.assets.run_worker_first }),
          },
        }),
    ...(config.observability === undefined
      ? {}
      : {
          observability: {
            ...(config.observability.enabled === undefined
              ? {}
              : { enabled: config.observability.enabled }),
            ...(logs === undefined
              ? {}
              : {
                  logs: {
                    ...(logs.enabled === undefined ? {} : { enabled: logs.enabled }),
                    ...(logs.head_sampling_rate === undefined
                      ? {}
                      : { headSamplingRate: logs.head_sampling_rate }),
                  },
                }),
          },
        }),
    env,
    ...(Object.keys(exports).length === 0 ? {} : { exports }),
    manifest: {
      type: "complete",
      mainModule: BUNDLE_MODULE,
      modules: { [BUNDLE_MODULE]: { type: "esm" } },
    },
  };
};

/** Where `cf` reads Build Output, relative to the directory it runs in. */
export const BUILD_OUTPUT_DIRECTORY = ".cloudflare/output";

/**
 * Write the Build Output tree of one Worker into `<directory>/.cloudflare/output/v1`
 * from its bundle, its `wrangler.jsonc` and its assets directory, replacing any
 * earlier tree. `cf deploy --prebuilt` run in `directory` uploads exactly this.
 */
export const writeBuildOutput = (
  directory: string,
  bundle: string,
  config: WranglerConfig,
  variables: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const failed = (message: string) => new WorkerBuildFailed({ directory, message });
    const output = path.join(directory, BUILD_OUTPUT_DIRECTORY);
    const worker = path.join(output, "v1", "workers", "default");
    const workerConfig = yield* Effect.try({
      try: () => workerOutputConfig(config, variables),
      catch: (cause) => failed(String(cause)),
    });
    yield* Effect.gen(function* () {
      yield* fs.remove(output, { recursive: true, force: true });
      yield* fs.makeDirectory(path.join(worker, "bundle"), { recursive: true });
      yield* fs.copyFile(bundle, path.join(worker, "bundle", BUNDLE_MODULE));
      if (config.assets !== undefined) {
        const assets = path.join(directory, config.assets.directory);
        if (!(yield* fs.exists(assets))) {
          return yield* failed(`${assets} does not exist; build the assets first`);
        }
        yield* fs.copy(assets, path.join(worker, "assets"));
      }
      yield* fs.writeFileString(
        path.join(worker, "worker.config.json"),
        `${JSON.stringify(workerConfig, null, 2)}\n`,
      );
      yield* fs.writeFileString(
        path.join(output, "v1", "config.json"),
        `${JSON.stringify(
          {
            producer: { name: "@stavka/tasks", version: "0.1.0" },
            buildContext: { isPreview: false },
          },
          null,
          2,
        )}\n`,
      );
    }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error.message))));
  });
