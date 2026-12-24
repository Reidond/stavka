import { randomBytes } from "node:crypto";
import { statfs } from "node:fs/promises";

import {
  BridgeSide,
  BridgeStatus,
  CheckRun,
  InstallState,
  ScriptErrors,
  Slug,
} from "@stavka/host-api";
import {
  Clock,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Semaphore,
} from "effect";
import type { PlatformError } from "effect/PlatformError";

import type { BridgeScan } from "./bridge";
import { AgentConfig } from "./config";
import type { RawLogLine } from "./podman";
import { NO_ERRORS } from "./script-errors";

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

const State = Schema.Struct({
  addon_build: Schema.NullOr(Schema.String),
  /** When it was put in place; an agent older than 0.9.0 did not say. */
  installed_at_ms: Schema.optionalKey(Schema.Number),
});

/** The build an install can go back to, and whether its bridge was connected. */
export const WayBack = Schema.Struct({ build: Slug, connected: Schema.Boolean });
export type WayBack = typeof WayBack.Type;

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

/**
 * What an upload may record beside a build, in `builds/.meta/<build>.json`.
 * Every key is optional; a file of another shape is ignored.
 */
export const BuildMeta = Schema.Struct({
  commit: Schema.optionalKey(Schema.NullOr(Schema.String)),
  label: Schema.optionalKey(Schema.NullOr(Schema.String)),
  dirty: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  uploaded_at_ms: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

/** A build directory and what its upload recorded. */
export interface StoredBuild {
  readonly build: Slug;
  readonly created_at_ms: number;
  readonly commit: string | null;
  readonly label: string | null;
  readonly dirty: boolean | null;
}

/** The time in a build id of `pnpm mod:deploy`'s form, `b-YYYYMMDDTHHMMSS-…`, in UTC. */
export const buildIdTime = (build: string): number | null => {
  const match = /^b-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(?:-|$)/.exec(build);
  if (match === null) return null;
  const part = (index: number) => Number(match[index]);
  const time = Date.UTC(part(1), part(2) - 1, part(3), part(4), part(5), part(6));
  return Number.isFinite(time) && time >= 0 ? time : null;
};

const StoredBridgeScan = Schema.Struct({
  started_at_ms: Schema.Number,
  scanned_to_ms: Schema.NullOr(Schema.Number),
  bridge: BridgeStatus,
  /** An agent older than 0.6.0 did not read the sides. */
  bridges: Schema.optionalKey(Schema.Array(BridgeSide)),
  /** An agent older than 0.7.0 did not read the script errors, nor count the lines of one time. */
  scanned_lines: Schema.optionalKey(Schema.Number),
  script_errors: Schema.optionalKey(
    Schema.Struct({
      ...ScriptErrors.fields,
      open: Schema.NullOr(
        Schema.Struct({ at_ms: Schema.NullOr(Schema.Number), reason: Schema.String }),
      ),
    }),
  ),
});

const StoredLog = Schema.Array(
  Schema.Struct({ atMs: Schema.NullOr(Schema.Number), text: Schema.String }),
);

export interface StoreShape {
  readonly addonBuild: Effect.Effect<string | null, StoreError>;
  /** When the installed build was put in place; `null` when that is not recorded. */
  readonly installedAtMs: Effect.Effect<number | null, StoreError>;
  readonly buildExists: (build: Slug) => Effect.Effect<boolean, StoreError>;
  /** Whether `pnpm mod:check` has synced the acceptance addon to this host. */
  readonly toolsExist: Effect.Effect<boolean, StoreError>;
  /**
   * Replace the installed addon directory with a copy of the build and record
   * the build as installed. When it fails the old addon and record stay.
   */
  readonly installBuild: (build: Slug) => Effect.Effect<void, StoreError>;
  /** End an `installBuild` of this build that the agent did not live to finish. */
  readonly settleInstall: (build: Slug) => Effect.Effect<void, StoreError>;
  /** Every build directory, newest first. */
  readonly builds: Effect.Effect<ReadonlyArray<StoredBuild>, StoreError>;
  /** The sum of the sizes of a build's files. */
  readonly buildSize: (build: Slug) => Effect.Effect<number, StoreError>;
  /** Remove a build's directory and what its upload recorded. */
  readonly removeBuild: (build: Slug) => Effect.Effect<void, StoreError>;
  /** The install in progress or the last one; `null` when none is recorded or readable. */
  readonly install: Effect.Effect<InstallState | null, StoreError>;
  readonly setInstall: (state: InstallState) => Effect.Effect<void, StoreError>;
  /**
   * The build from before an install that nobody has judged: one in progress,
   * or one that was cut short or could not restart the server. `null` when
   * there is none, or none that can be read.
   */
  readonly wayBack: Effect.Effect<WayBack | null, StoreError>;
  readonly setWayBack: (wayBack: WayBack | null) => Effect.Effect<void, StoreError>;
  /** How far the server log has been read for the bridge's state; `null` when none is readable. */
  readonly bridgeScan: Effect.Effect<BridgeScan | null, StoreError>;
  readonly setBridgeScan: (scan: BridgeScan) => Effect.Effect<void, StoreError>;
  readonly saveRun: (run: CheckRun) => Effect.Effect<void, StoreError>;
  readonly getRun: (runId: string) => Effect.Effect<Option.Option<CheckRun>, StoreError>;
  /** Newest first. */
  readonly listRuns: (limit: number) => Effect.Effect<ReadonlyArray<CheckRun>, StoreError>;
  /** Remove all but the newest `keep` runs, with their results and logs. */
  readonly pruneRuns: (keep: number) => Effect.Effect<void, StoreError>;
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
  /** Remove the locks taken before `beforeMs`, readable or not. */
  readonly dropLocks: (beforeMs: number) => Effect.Effect<void, StoreError>;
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
  /** The development-only addon with the smoke runner; never part of a build. */
  tools: `${root}/tools`,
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
    /**
     * A name beside `file` that no other write uses, in this process or
     * another: two writes of one file at once must not share a temporary file.
     */
    const beside = (file: string, suffix: "tmp" | "stale") =>
      Effect.sync(() => `${file}.${process.pid}.${randomBytes(6).toString("hex")}.${suffix}`);
    const discard = (file: string) => fs.remove(file, { force: true }).pipe(Effect.ignore);
    /** Write beside the target and rename, so a reader never sees half a file. */
    const writeJson = (file: string, value: unknown) =>
      guard(
        Effect.gen(function* () {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
          const temporary = yield* beside(file, "tmp");
          yield* fs.writeFileString(temporary, JSON.stringify(value)).pipe(
            Effect.andThen(fs.rename(temporary, file)),
            Effect.onError(() => discard(temporary)),
          );
        }),
      );
    const exists = (file: string) => guard(fs.exists(file));
    const buildsRoot = path.join(root, "builds");
    const metaFile = (build: string) => path.join(buildsRoot, ".meta", `${build}.json`);
    const installFile = path.join(agent, "install.json");
    const wayBackFile = path.join(agent, "way-back.json");
    const bridgeFile = path.join(agent, "bridge.json");
    const isSlug = Schema.is(Slug);
    const text = (value: string | null | undefined): string | null => {
      const trimmed = (value ?? "").trim().slice(0, 128).trim();
      return trimmed === "" ? null : trimmed;
    };
    const describeBuild = (build: Slug) =>
      Effect.gen(function* () {
        const info = yield* fs.stat(paths.build(build));
        if (info.type !== "Directory") return Option.none<StoredBuild>();
        const meta = yield* readJson(BuildMeta, metaFile(build)).pipe(Effect.option);
        const recorded = Option.getOrUndefined(meta);
        const uploaded = recorded?.uploaded_at_ms;
        const modified = Option.match(info.mtime, {
          onNone: () => 0,
          onSome: (date) => date.getTime(),
        });
        const created =
          typeof uploaded === "number" && Number.isFinite(uploaded) && uploaded >= 0
            ? uploaded
            : (buildIdTime(build) ?? modified);
        return Option.some<StoredBuild>({
          build,
          created_at_ms: Math.max(0, Math.floor(created)),
          commit: text(recorded?.commit),
          label: text(recorded?.label),
          dirty: recorded?.dirty ?? null,
        });
        // A build that vanished or cannot be read is not listed.
      }).pipe(Effect.orElseSucceed(() => Option.none<StoredBuild>()));
    const state = Effect.gen(function* () {
      return (yield* exists(stateFile)) ? yield* readJson(State, stateFile) : null;
    });
    const addonBuild = Effect.map(state, (known) => known?.addon_build ?? null);
    const target = path.join(root, "addons", "Stavka");
    const incoming = `${target}.incoming`;
    const previous = `${target}.previous`;
    /**
     * `previous` exists from the swap of the two directories until the new
     * build is recorded. Found with another build recorded, or with no addon in
     * place, it is an install that did not get there, and the old addon goes back.
     */
    const settleInstall = (build: string) =>
      Effect.gen(function* () {
        if (yield* fs.exists(previous)) {
          const recorded = (yield* fs.exists(target)) && (yield* addonBuild) === build;
          if (!recorded) {
            yield* fs.remove(target, { recursive: true, force: true });
            yield* fs.rename(previous, target);
          }
        }
        yield* fs.remove(previous, { recursive: true, force: true });
        yield* fs.remove(incoming, { recursive: true, force: true });
      });
    const listRuns: StoreShape["listRuns"] = (limit) =>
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
      });
    const lockFile = (name: string) => path.join(locks, `${name}.lock`);
    /** One lock operation at a time in this process; the file system orders the processes. */
    const lockGate = yield* Semaphore.make(1);
    const alreadyExists = (error: PlatformError) => error.reason._tag === "AlreadyExists";
    const notFound = (error: PlatformError) => error.reason._tag === "NotFound";
    /** A lock file as it is now: its text, its lock if it can be read, and when it was written. */
    const readLock = (file: string) =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(file);
        const info = yield* fs.stat(file);
        const lock = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Lock))(text).pipe(
          Effect.option,
        );
        return Option.some({
          text,
          lock: Option.getOrNull(lock),
          writtenAtMs: Option.match(info.mtime, {
            onNone: () => 0,
            onSome: (date) => date.getTime(),
          }),
        });
      }).pipe(Effect.catchIf(notFound, () => Effect.succeed(Option.none())));
    /**
     * Link the complete lock file `mine` into place as `file`. A lock already
     * there is held until it expires; one that cannot be read, for as long as
     * a new lock would be, from when it was written, so a lock file being
     * written never counts as stale. An expired lock is moved aside first, so
     * that only one caller takes it away, and removed only if it is still the
     * lock that was judged expired; one another caller took meanwhile is put
     * back. A lock that is released or taken away under a caller is tried
     * again, three times in all.
     */
    const takeLock = (name: string, file: string, mine: string, now: number, ttlMs: number) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < 3; attempt++) {
          const placed = yield* guard(
            fs.link(mine, file).pipe(
              Effect.as(true),
              Effect.catchIf(alreadyExists, () => Effect.succeed(false)),
            ),
          );
          if (placed) return;
          const seen = yield* guard(readLock(file));
          if (Option.isNone(seen)) continue;
          const { text, lock, writtenAtMs } = seen.value;
          const expiresAtMs = lock === null ? writtenAtMs + ttlMs : lock.expires_at_ms;
          if (expiresAtMs > now) {
            return yield* new LockHeld({ name, holder: lock?.holder ?? "another operation" });
          }
          // Expired: its holder is gone.
          const aside = yield* beside(file, "stale");
          const moved = yield* guard(
            fs.rename(file, aside).pipe(
              Effect.as(true),
              Effect.catchIf(notFound, () => Effect.succeed(false)),
            ),
          );
          if (!moved) continue;
          const taken = yield* fs.readFileString(aside).pipe(Effect.orElseSucceed(() => null));
          if (taken !== text) {
            yield* fs.link(aside, file).pipe(Effect.ignore);
            yield* discard(aside);
            return yield* new LockHeld({ name, holder: "another operation" });
          }
          yield* discard(aside);
        }
        return yield* new LockHeld({ name, holder: "another operation" });
      });

    const store: StoreShape = {
      addonBuild,
      installedAtMs: Effect.map(state, (known) => known?.installed_at_ms ?? null),
      buildExists: (build) => exists(paths.build(build)),
      toolsExist: exists(paths.tools),
      installBuild: (build) =>
        guard(
          Effect.gen(function* () {
            yield* fs.makeDirectory(path.dirname(target), { recursive: true });
            yield* fs.remove(incoming, { recursive: true, force: true });
            yield* fs.remove(previous, { recursive: true, force: true });
            yield* fs.copy(paths.build(build), incoming);
            if (yield* fs.exists(target)) yield* fs.rename(target, previous);
            yield* fs.rename(incoming, target);
            const installed_at_ms = yield* Clock.currentTimeMillis;
            yield* writeJson(stateFile, { addon_build: build, installed_at_ms });
          }).pipe(Effect.ensuring(settleInstall(build).pipe(Effect.ignore))),
        ),
      settleInstall: (build) => guard(settleInstall(build)),
      builds: Effect.gen(function* () {
        if (!(yield* exists(buildsRoot))) return [];
        const names = (yield* guard(fs.readDirectory(buildsRoot))).filter(isSlug);
        const all = yield* Effect.forEach(names, describeBuild, { concurrency: 8 });
        return all
          .flatMap((entry) => (Option.isSome(entry) ? [entry.value] : []))
          .sort((a, b) => b.created_at_ms - a.created_at_ms || (a.build < b.build ? 1 : -1));
      }),
      buildSize: (build) =>
        guard(
          Effect.gen(function* () {
            const directory = paths.build(build);
            const entries = yield* fs.readDirectory(directory, { recursive: true });
            const sizes = yield* Effect.forEach(
              entries,
              (entry) =>
                fs.stat(path.join(directory, entry)).pipe(
                  Effect.map((info) => (info.type === "File" ? Number(info.size) : 0)),
                  Effect.orElseSucceed(() => 0),
                ),
              { concurrency: 16 },
            );
            return sizes.reduce((sum, size) => sum + size, 0);
          }),
        ),
      removeBuild: (build) =>
        guard(
          Effect.gen(function* () {
            yield* fs.remove(paths.build(build), { recursive: true, force: true });
            yield* fs.remove(metaFile(build), { force: true });
          }),
        ),
      install: Effect.gen(function* () {
        if (!(yield* exists(installFile))) return null;
        return yield* readJson(InstallState, installFile).pipe(Effect.orElseSucceed(() => null));
      }),
      setInstall: (state) => writeJson(installFile, state),
      wayBack: Effect.gen(function* () {
        if (!(yield* exists(wayBackFile))) return null;
        return yield* readJson(WayBack, wayBackFile).pipe(Effect.orElseSucceed(() => null));
      }),
      setWayBack: (wayBack) =>
        wayBack === null
          ? guard(fs.remove(wayBackFile, { force: true }))
          : writeJson(wayBackFile, wayBack),
      bridgeScan: Effect.gen(function* () {
        if (!(yield* exists(bridgeFile))) return null;
        return yield* readJson(StoredBridgeScan, bridgeFile).pipe(
          Effect.map(({ bridges, scanned_lines, script_errors, ...scan }) =>
            // What the older agent knew stands until the log, read once more, says otherwise.
            bridges === undefined || scanned_lines === undefined || script_errors === undefined
              ? {
                  ...scan,
                  scanned_to_ms: null,
                  bridges: bridges ?? [],
                  scanned_lines: 0,
                  script_errors: NO_ERRORS,
                }
              : { ...scan, bridges, scanned_lines, script_errors },
          ),
          Effect.orElseSucceed(() => null),
        );
      }),
      setBridgeScan: (scan) => writeJson(bridgeFile, scan),
      saveRun: (run) => writeJson(path.join(runs, `${run.run_id}.json`), run),
      getRun: (runId) =>
        Effect.gen(function* () {
          const file = path.join(runs, `${runId}.json`);
          if (!(yield* exists(file))) return Option.none();
          return Option.some(yield* readJson(CheckRun, file));
        }),
      listRuns,
      pruneRuns: (keep) =>
        guard(
          Effect.gen(function* () {
            for (const run of (yield* listRuns(Infinity)).slice(keep)) {
              // The record goes last: while it is there a cut-short removal is found again.
              const results = path.join(agent, "results", run.run_id);
              yield* fs.remove(results, { recursive: true, force: true });
              yield* fs.remove(path.join(runs, `${run.run_id}.json`), { force: true });
            }
          }),
        ),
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
        lockGate.withPermit(
          Effect.gen(function* () {
            const file = lockFile(name);
            const now = yield* Clock.currentTimeMillis;
            yield* guard(fs.makeDirectory(locks, { recursive: true }));
            // Written whole under a name of its own, then linked into place: the
            // lock file appears complete or not at all.
            const mine = yield* beside(file, "tmp");
            const lock: Lock = { holder, held_since_ms: now, expires_at_ms: now + ttlMs };
            yield* guard(fs.writeFileString(mine, JSON.stringify(lock))).pipe(
              Effect.andThen(takeLock(name, file, mine, now, ttlMs)),
              Effect.ensuring(discard(mine)),
            );
          }),
        ),
      releaseLock: (name) => lockGate.withPermit(discard(lockFile(name))),
      dropLocks: (beforeMs) =>
        guard(
          Effect.gen(function* () {
            if (!(yield* fs.exists(locks))) return;
            for (const name of yield* fs.readDirectory(locks)) {
              const file = path.join(locks, name);
              const seen = yield* readLock(file);
              if (Option.isNone(seen)) continue;
              const { lock, writtenAtMs } = seen.value;
              if ((lock?.held_since_ms ?? writtenAtMs) < beforeMs) yield* discard(file);
            }
          }),
        ),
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
