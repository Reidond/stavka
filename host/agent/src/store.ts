import { statfs } from "node:fs/promises";

import { CheckRun, type Slug } from "@stavka/host-api";
import { Clock, Context, Data, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";

import { AgentConfig } from "./config";
import type { RawLogLine } from "./podman";

export class StoreError extends Data.TaggedError("StoreError")<{ readonly message: string }> {}

export class LockHeld extends Data.TaggedError("LockHeld")<{
  readonly name: string;
  readonly holder: string;
}> {}

const Lock = Schema.Struct({
  holder: Schema.String,
  held_since_ms: Schema.Number,
  expires_at_ms: Schema.Number,
});
export type Lock = typeof Lock.Type;

const State = Schema.Struct({ addon_build: Schema.NullOr(Schema.String) });

/**
 * What a check container writes to `/result/result.json`. Only `status` is
 * required; anything else the run reports is kept if it has the right shape.
 */
export const ResultFile = Schema.Struct({
  status: Schema.Literals(["passed", "failed", "blocked", "timeout"]),
  message: Schema.optionalKey(Schema.NullOr(Schema.String)),
  source_hash: Schema.optionalKey(Schema.NullOr(Schema.String)),
  game_version: Schema.optionalKey(Schema.NullOr(Schema.String)),
  diagnostics: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        file: Schema.String,
        line: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        message: Schema.String,
      }),
    ),
  ),
  assertions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        passed: Schema.Boolean,
        message: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  timings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ step: Schema.String, ms: Schema.Number })),
  ),
});
export type ResultFile = typeof ResultFile.Type;

const StoredLog = Schema.Array(
  Schema.Struct({ atMs: Schema.NullOr(Schema.Number), text: Schema.String }),
);

export interface StoreShape {
  readonly addonBuild: Effect.Effect<string | null, StoreError>;
  readonly setAddonBuild: (build: Slug) => Effect.Effect<void, StoreError>;
  readonly buildExists: (build: Slug) => Effect.Effect<boolean, StoreError>;
  /** Replace the installed addon directory with a copy of the build. */
  readonly installBuild: (build: Slug) => Effect.Effect<void, StoreError>;
  readonly saveRun: (run: CheckRun) => Effect.Effect<void, StoreError>;
  readonly getRun: (runId: string) => Effect.Effect<Option.Option<CheckRun>, StoreError>;
  /** Newest first. */
  readonly listRuns: (limit: number) => Effect.Effect<ReadonlyArray<CheckRun>, StoreError>;
  /** Create the directory a check container writes its result into. */
  readonly prepareResult: (runId: string) => Effect.Effect<void, StoreError>;
  readonly readResult: (
    runId: string,
  ) => Effect.Effect<Option.Option<ResultFile> | "invalid", StoreError>;
  readonly saveRunLog: (
    runId: string,
    lines: ReadonlyArray<RawLogLine>,
  ) => Effect.Effect<void, StoreError>;
  readonly readRunLog: (runId: string) => Effect.Effect<ReadonlyArray<RawLogLine>, StoreError>;
  readonly acquireLock: (
    name: string,
    holder: string,
    ttlMs: number,
  ) => Effect.Effect<void, LockHeld | StoreError>;
  readonly releaseLock: (name: string) => Effect.Effect<void>;
  readonly locks: Effect.Effect<ReadonlyArray<Lock & { readonly name: string }>, StoreError>;
  readonly disk: Effect.Effect<{
    readonly path: string;
    readonly free_bytes: number;
    readonly total_bytes: number;
  } | null>;
}

export class Store extends Context.Service<Store, StoreShape>()("@stavka/host-agent/Store") {}

/** Paths under the data directory, as the host sees them for bind mounts. */
export const layout = (root: string) => ({
  sources: `${root}/sources`,
  build: (build: string) => `${root}/builds/${build}`,
  result: (runId: string) => `${root}/agent/results/${runId}`,
});

export const StoreLive = Layer.effect(
  Store,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const settings = yield* AgentConfig;
    const root = settings.dataDir;
    const agent = path.join(root, "agent");
    const stateFile = path.join(agent, "state.json");
    const runs = path.join(agent, "runs");
    const locks = path.join(agent, "locks");
    const paths = layout(root);

    const fail = (error: { readonly message: string }) =>
      new StoreError({ message: error.message });
    const guard = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.mapError(effect, fail);
    const readJson = <S extends Schema.Top>(schema: S, file: string) =>
      guard(fs.readFileString(file)).pipe(
        Effect.flatMap((text) =>
          guard(Schema.decodeUnknownEffect(Schema.fromJsonString(schema as never))(text)),
        ),
      ) as Effect.Effect<S["Type"], StoreError>;
    /** Write beside the target and rename, so a reader never sees half a file. */
    const writeJson = (file: string, value: unknown) =>
      guard(
        Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          const temporary = `${file}.${process.pid}.tmp`;
          yield* fs.writeFileString(temporary, JSON.stringify(value));
          yield* fs.rename(temporary, file);
        }),
      );
    const exists = (file: string) => guard(fs.exists(file));
    const lockFile = (name: string) => path.join(locks, `${name}.lock`);

    const store: StoreShape = {
      addonBuild: Effect.gen(function* () {
        if (!(yield* exists(stateFile))) return null;
        return (yield* readJson(State, stateFile)).addon_build;
      }),
      setAddonBuild: (build) => writeJson(stateFile, { addon_build: build }),
      buildExists: (build) => exists(paths.build(build)),
      installBuild: (build) =>
        guard(
          Effect.gen(function* () {
            const target = path.join(root, "addons", "Stavka");
            const incoming = `${target}.incoming`;
            const previous = `${target}.previous`;
            yield* fs.makeDirectory(path.dirname(target), { recursive: true });
            yield* fs.remove(incoming, { recursive: true, force: true });
            yield* fs.remove(previous, { recursive: true, force: true });
            yield* fs.copy(paths.build(build), incoming);
            if (yield* fs.exists(target)) yield* fs.rename(target, previous);
            yield* fs.rename(incoming, target);
            yield* fs.remove(previous, { recursive: true, force: true });
          }),
        ),
      saveRun: (run) => writeJson(path.join(runs, `${run.run_id}.json`), run),
      getRun: (runId) =>
        Effect.gen(function* () {
          const file = path.join(runs, `${runId}.json`);
          if (!(yield* exists(file))) return Option.none();
          return Option.some(yield* readJson(CheckRun, file));
        }),
      listRuns: (limit) =>
        Effect.gen(function* () {
          if (!(yield* exists(runs))) return [];
          const names = (yield* guard(fs.readDirectory(runs))).filter((name) =>
            name.endsWith(".json"),
          );
          const all = yield* Effect.forEach(names, (name) =>
            readJson(CheckRun, path.join(runs, name)).pipe(Effect.option),
          );
          return all
            .flatMap((run) => (Option.isSome(run) ? [run.value] : []))
            .sort((a, b) => b.created_at_ms - a.created_at_ms)
            .slice(0, limit);
        }),
      prepareResult: (runId) =>
        guard(
          Effect.gen(function* () {
            const directory = path.join(agent, "results", runId);
            yield* fs.makeDirectory(directory, { recursive: true });
            // The check container runs as its own user and must be able to write here.
            yield* fs.chmod(directory, 0o777);
          }),
        ),
      readResult: (runId) =>
        Effect.gen(function* () {
          const file = path.join(agent, "results", runId, "result.json");
          if (!(yield* exists(file))) return Option.none();
          return yield* readJson(ResultFile, file).pipe(
            Effect.map((result) => Option.some(result)),
            Effect.catchTag("StoreError", () => Effect.succeed("invalid" as const)),
          );
        }),
      saveRunLog: (runId, lines) =>
        writeJson(path.join(agent, "results", runId, "log.json"), lines),
      readRunLog: (runId) =>
        Effect.gen(function* () {
          const file = path.join(agent, "results", runId, "log.json");
          if (!(yield* exists(file))) return [];
          return yield* readJson(StoredLog, file);
        }),
      acquireLock: (name, holder, ttlMs) =>
        Effect.gen(function* () {
          const file = lockFile(name);
          const now = yield* Clock.currentTimeMillis;
          yield* guard(fs.makeDirectory(locks, { recursive: true }));
          const write = fs.writeFileString(
            file,
            JSON.stringify({ holder, held_since_ms: now, expires_at_ms: now + ttlMs }),
            { flag: "wx" },
          );
          const first = yield* Effect.exit(write);
          if (first._tag === "Success") return;
          const current = yield* readJson(Lock, file).pipe(Effect.option);
          if (Option.isSome(current) && current.value.expires_at_ms > now) {
            return yield* new LockHeld({ name, holder: current.value.holder });
          }
          // Expired or unreadable: its holder is gone.
          yield* guard(fs.remove(file, { force: true }));
          yield* Effect.mapError(write, () => new LockHeld({ name, holder: "another operation" }));
        }),
      releaseLock: (name) => fs.remove(lockFile(name), { force: true }).pipe(Effect.ignore),
      locks: Effect.gen(function* () {
        if (!(yield* exists(locks))) return [];
        const names = (yield* guard(fs.readDirectory(locks))).filter((name) =>
          name.endsWith(".lock"),
        );
        const all = yield* Effect.forEach(names, (name) =>
          readJson(Lock, path.join(locks, name)).pipe(
            Effect.map((lock) => ({ ...lock, name: name.slice(0, -".lock".length) })),
            Effect.option,
          ),
        );
        return all.flatMap((lock) => (Option.isSome(lock) ? [lock.value] : []));
      }),
      // `statfs` has no Effect counterpart; this is the whole boundary.
      disk: Effect.tryPromise(() => statfs(root)).pipe(
        Effect.map((stats) => ({
          path: root,
          free_bytes: stats.bavail * stats.bsize,
          total_bytes: stats.blocks * stats.bsize,
        })),
        Effect.orElseSucceed(() => null),
      ),
    };
    return store;
  }),
);
