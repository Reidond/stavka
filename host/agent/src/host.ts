import { randomBytes } from "node:crypto";

import {
  type BridgeStatus,
  type BridgeStop,
  bridgeStopMessage,
  bridgeStops,
  type AddonSource,
  type BuildList,
  CHECK_OUTER_GRACE_SECONDS,
  CHECK_SCENARIOS,
  type CheckRun,
  checkScenario,
  type CheckScenarioSpec,
  type CheckStarted,
  DEFAULT_LOG_LINES,
  type DoctorFinding,
  type DoctorReport,
  type InstallAddonRequest,
  type InstallAddonResult,
  type InstallProgress,
  type InstallState,
  type LogLevel,
  type LogPage,
  type LogSource,
  MAX_BUILDS,
  runScenario,
  scenarioOf,
  type ServerState,
  type ServerStatus,
  type StartCheckRequest,
} from "@stavka/host-api";
import { Clock, Context, Data, Duration, Effect, Layer, Option, Schedule } from "effect";

import { type BridgeScan, continueScan } from "./bridge";
import { AGENT_VERSION, AgentConfig, TEST_CONTAINER_PREFIX } from "./config";
import { lastPlayerCount, selectLines } from "./log-lines";
import { type ContainerInfo, Podman, type PodmanError, type RawLogLine } from "./podman";
import { layout, type ResultFile, Store, type StoreError, type WayBack } from "./store";

export class Busy extends Data.TaggedError("Busy")<{ readonly message: string }> {}
export class ServerMissing extends Data.TaggedError("ServerMissing")<{
  readonly message: string;
}> {}
export class AddonFromWorkshop extends Data.TaggedError("AddonFromWorkshop")<{
  readonly message: string;
}> {}
export class RunNotFound extends Data.TaggedError("RunNotFound")<{ readonly message: string }> {}
export class BuildNotFound extends Data.TaggedError("BuildNotFound")<{
  readonly message: string;
}> {}
export class BadInput extends Data.TaggedError("BadInput")<{ readonly message: string }> {}

type Infra = PodmanError | StoreError;
/** Why an install is not begun. Nothing on the host has changed then. */
type InstallRefused = Busy | ServerMissing | AddonFromWorkshop | BuildNotFound;

export interface LogRequest {
  readonly source?: LogSource;
  readonly level?: LogLevel;
  readonly limit?: number;
  readonly since_ms?: number;
  readonly contains?: string;
  readonly run_id?: string;
}

/**
 * The agent's operations. The HTTP handlers and the CLI both call these and
 * nothing else; there is no operation that takes a command or a container name.
 */
export interface HostShape {
  readonly status: Effect.Effect<ServerStatus, Infra>;
  readonly start: Effect.Effect<ServerStatus, Infra | Busy | ServerMissing>;
  readonly stop: Effect.Effect<ServerStatus, Infra | Busy | ServerMissing>;
  readonly restart: Effect.Effect<ServerStatus, Infra | Busy | ServerMissing>;
  readonly installAddon: (
    request: InstallAddonRequest,
  ) => Effect.Effect<InstallAddonResult, Infra | InstallRefused>;
  /** Returns as soon as the install is recorded; it continues in the background. */
  readonly startInstall: (
    request: InstallAddonRequest,
  ) => Effect.Effect<InstallState, Infra | InstallRefused>;
  /** The install in progress, or the last one. */
  readonly installState: Effect.Effect<InstallProgress, Infra>;
  /** Newest first, at most `MAX_BUILDS`. */
  readonly listBuilds: Effect.Effect<BuildList, Infra>;
  /** Apply the retention rule now, unless the server is being worked on; the ids of the builds removed. */
  readonly pruneBuilds: Effect.Effect<
    { readonly removed: ReadonlyArray<string>; readonly keep: number },
    Infra | Busy
  >;
  /** Returns as soon as the run is recorded; the run continues in the background. */
  readonly startCheck: (
    request: StartCheckRequest,
  ) => Effect.Effect<CheckStarted, Infra | Busy | BuildNotFound>;
  /** The same run, awaited. The CLI uses this. */
  readonly runCheck: (
    request: StartCheckRequest,
  ) => Effect.Effect<CheckRun, Infra | Busy | BuildNotFound>;
  readonly listChecks: Effect.Effect<ReadonlyArray<CheckRun>, Infra>;
  readonly getCheck: (runId: string) => Effect.Effect<CheckRun, Infra | RunNotFound>;
  readonly logs: (request: LogRequest) => Effect.Effect<LogPage, Infra | RunNotFound | BadInput>;
  readonly doctor: Effect.Effect<DoctorReport>;
  /**
   * End what an earlier agent process left behind. The commands run in the
   * container of `serve` and die with it, so whatever is recorded as going on
   * from before `serve` started has nobody left to finish it. Never fails.
   */
  readonly recover: (startedAtMs: number) => Effect.Effect<void>;
  /** The list of check scenarios with the limits this agent applies to each. */
  readonly scenarios: ReadonlyArray<
    CheckScenarioSpec & { readonly limits: ReturnType<typeof checkLimits> }
  >;
}

export class Host extends Context.Service<Host, HostShape>()("@stavka/host-agent/Host") {}

/** `InstallAddonRequest.wait_seconds` when the caller names none. */
const DEFAULT_WAIT_SECONDS = 90;
const SERVER_LOCK = "server";
const CHECK_LOCK = "check";
const SERVER_LOCK_TTL_MS = 10 * 60 * 1000;
/** How long after a wait the agent still tries to learn how it ended, when Podman gives no answer. */
const NO_ANSWER_SECONDS = 30;
/**
 * Around each wait of an install: the look before it, the copy of the build,
 * Podman's answer to the restart, and a last look that Podman is slow to answer.
 */
const INSTALL_STEP_SECONDS = 90 + 2 * NO_ANSWER_SECONDS;
/** How long a check may spend, before its own work, on what earlier ones left behind. */
const CLEANUP_SECONDS = 30;
/** How long past a check's wait its lock lasts, for the agent's own steps around the container. */
const CHECK_LOCK_MARGIN_SECONDS = 120 + CLEANUP_SECONDS;
/** How many of the newest log lines a read that is repeated often looks at. */
const LOG_SCAN_LINES = 5000;
/**
 * How many a search looks at, and the first read of a server process's log,
 * which has to find the bridge lines of a server that was started long before
 * (later reads continue from where the last one ended). Lines too long for
 * one answer of this many leave the caller with `LOG_SCAN_LINES`.
 */
const DEEP_SCAN_LINES = 40_000;
const RECENT_RUNS = 20;
/** How many check runs are kept on disk; older ones go when a new one starts. */
const KEEP_RUNS = 100;
const LOW_DISK_BYTES = 10 * 1024 ** 3;

/**
 * Exit codes of a container that was stopped rather than one that crashed. The
 * kernel ends one that ran out of memory with 137 too; Podman says which it was.
 */
const STOPPED_EXIT_CODES: ReadonlyArray<number | null> = [0, 137, 143, null];

export const serverState = (info: ContainerInfo): ServerState => {
  switch (info.state) {
    case "running":
      return "running";
    case "stopping":
      return "stopping";
    case "initialized":
    case "starting":
      return "starting";
    case "created":
    case "configured":
    case "paused":
      return "stopped";
    case "exited":
    case "stopped":
      return STOPPED_EXIT_CODES.includes(info.exitCode) && info.oomKilled !== true
        ? "stopped"
        : "failed";
    default:
      return "failed";
  }
};

/**
 * Where the game server loads the addon from. Its unit either names the addons
 * directory, where installs go, or a server configuration, and then the game
 * downloads the addon that names from the Workshop; it takes no loose addon
 * beside it (`../../README.md`, "Findings"). `null` when Podman does not say.
 */
export const addonSource = (info: ContainerInfo): AddonSource | null =>
  info.command === null ? null : info.command.includes("-config") ? "workshop" : "build";

const isUp = (state: ServerState): boolean => state === "running" || state === "starting";

/**
 * How the server went down since the agent restarted it, without anybody
 * stopping it: it crashed, whether or not Podman started it again (the agent's
 * restart set that count to 0), or it ended with code 0, as the game does when
 * the addon does not compile; Podman leaves that one alone. `null` while it
 * runs, and for one that somebody stopped or whose container is gone, as after
 * a stop of its unit.
 */
const wentDown = (found: Option.Option<ContainerInfo>): "crashed" | "ended" | null => {
  if (Option.isNone(found)) return null;
  const info = found.value;
  if ((info.restarts ?? 0) > 0) return "crashed";
  if (info.stoppedByUser === true) return null;
  if (serverState(info) === "failed") return "crashed";
  return info.state === "exited" || info.state === "stopped" ? "ended" : null;
};

const isLive = (run: CheckRun): boolean => run.status === "queued" || run.status === "running";

const cut = (text: string, length: number): string => text.slice(0, length);

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

const describe = (error: Infra): string =>
  error._tag === "PodmanFailed" ? `podman ${error.status}: ${error.message}` : error.message;

/** Why an install failed, as a caller may read it: no internals. */
const installFailure = (error: { readonly _tag: string; readonly message: string }): string => {
  switch (error._tag) {
    case "PodmanUnavailable":
      return "the agent cannot reach the Podman API socket";
    case "PodmanFailed":
      return "Podman refused to restart the server";
    case "StoreError":
      return "the agent could not read or write its data directory";
    default:
      return cut(error.message, 2000);
  }
};

/**
 * The retention rule: keep the newest `keep` builds and every protected one
 * (the installed build, one being installed, one a check is running on).
 * `builds` is newest first; the result is what to remove.
 */
export const buildsToPrune = (
  builds: ReadonlyArray<string>,
  keep: number,
  protect: ReadonlySet<string>,
): ReadonlyArray<string> => builds.slice(Math.max(0, keep)).filter((build) => !protect.has(build));

/**
 * How long a check may take. `run` is the check's own deadline, handed to the
 * image's `check --timeout`; `wait` is how long the agent waits for the
 * container before removing it, a grace period longer so that a check that
 * reaches its deadline still writes its `timeout` result. Each scenario has
 * its own limit; `STAVKA_CHECK_TIMEOUT_SECONDS` replaces the wait for all.
 */
export const checkLimits = (
  scenario: CheckScenarioSpec,
  override: number | undefined,
): { readonly run: number; readonly wait: number } =>
  override === undefined
    ? {
        run: scenario.timeout_seconds,
        wait: scenario.timeout_seconds + CHECK_OUTER_GRACE_SECONDS,
      }
    : { run: Math.max(1, override - CHECK_OUTER_GRACE_SECONDS), wait: Math.max(1, override) };

/**
 * What `doctor` says of each bridge of the running server. A bridge that is not
 * connected is a warning: the host itself is ready.
 */
const bridgeFindings = ({ bridge, bridges }: ServerStatus): ReadonlyArray<DoctorFinding> => {
  const finding = (name: string, of: BridgeStatus, stop: BridgeStop): DoctorFinding => {
    const epoch = of.mission_epoch === null ? "" : `, mission epoch ${of.mission_epoch}`;
    switch (of.state) {
      case "connected":
      case "connecting":
        return { name, status: "ok", message: `${of.state}${epoch}` };
      case "stopped":
        return { name, status: "warning", message: cut(bridgeStopMessage(stop), 2000) };
      case "unknown":
        return { name, status: "warning", message: "the server log says nothing about its state" };
    }
  };
  if (bridge === undefined || bridge === null) return [];
  return bridges === undefined || bridges === null || bridges.length === 0
    ? [finding("bridge", bridge, { sides: [], bridge })]
    : bridges.map(({ side, ...of }) =>
        finding(`bridge-${side ?? "unnamed"}`, of, { sides: [side], bridge: of }),
      );
};

export const HostLive = Layer.effect(
  Host,
  Effect.gen(function* () {
    const podman = yield* Podman;
    const store = yield* Store;
    const settings = yield* AgentConfig;
    const server = settings.serverContainer;

    const locked =
      (name: string, holder: string, ttlMs: number) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          store
            .acquireLock(name, holder, ttlMs)
            .pipe(
              Effect.catchTag("LockHeld", (held) =>
                Effect.fail(new Busy({ message: `${held.name} is held by ${held.holder}` })),
              ),
            ),
          () => effect,
          () => store.releaseLock(name),
        );

    /** A status that knows nothing but the server's state and the build recorded as installed. */
    const unread = (state: ServerState, build: string | null, now: number): ServerStatus => ({
      state,
      container: server,
      image: null,
      game_version: null,
      addon_build: build,
      addon_source: null,
      started_at_ms: null,
      uptime_seconds: null,
      player_count: null,
      bridge_connected: null,
      bridge: null,
      bridges: null,
      script_errors: null,
      restarts: null,
      checked_at_ms: now,
    });

    const statusOf = Effect.fnUntraced(function* (
      found: Option.Option<ContainerInfo>,
    ): Effect.fn.Return<ServerStatus, Infra> {
      const now = yield* Clock.currentTimeMillis;
      const recorded = yield* store.addonBuild;
      if (Option.isNone(found)) return unread("missing", recorded, now);
      const info = found.value;
      const state = serverState(info);
      const running = state === "running";
      const source = addonSource(info);
      const read = (tail: number) =>
        podman.logs(server, { sinceMs: info.startedAtMs ?? undefined, tail }).pipe(
          Effect.map((lines) => ({
            // The game writes its log in blocks, the last one as it exits, and
            // Podman's `since` counts whole seconds: after a restart the answer
            // can begin with the last words of the process before this one.
            lines: lines.filter((line) => (line.atMs ?? Infinity) >= (info.startedAtMs ?? 0)),
            tail,
          })),
        );
      let lines: ReadonlyArray<RawLogLine> = [];
      let known: BridgeScan | null = null;
      if (running) {
        const startedAtMs = info.startedAtMs ?? 0;
        const stored = yield* store.bridgeScan.pipe(Effect.orElseSucceed(() => null));
        const previous = stored !== null && stored.started_at_ms === startedAtMs ? stored : null;
        // The deep first read can be larger than the agent accepts; the usual one never is.
        const window =
          previous === null || previous.scanned_to_ms === null
            ? yield* read(DEEP_SCAN_LINES).pipe(Effect.catch(() => read(LOG_SCAN_LINES)))
            : yield* read(LOG_SCAN_LINES);
        lines = window.lines;
        known = continueScan(previous, startedAtMs, lines, window.tail);
        if (JSON.stringify(known) !== JSON.stringify(previous)) {
          // Not being able to record the scan only makes the next read start over.
          yield* store.setBridgeScan(known).pipe(Effect.ignore);
        }
      }
      const errors = known?.script_errors;
      return {
        state,
        container: server,
        image: info.image === "" ? null : cut(info.image, 2000),
        game_version: info.labels["stavka.game-version"] ?? null,
        // An install from before the unit changed is not what runs now.
        addon_build: source === "workshop" ? null : recorded,
        addon_source: source,
        started_at_ms: running ? info.startedAtMs : null,
        uptime_seconds:
          running && info.startedAtMs !== null
            ? Math.max(0, Math.floor((now - info.startedAtMs) / 1000))
            : null,
        player_count: running ? lastPlayerCount(lines) : null,
        bridge_connected: known === null ? null : known.bridge.state === "connected",
        bridge: known?.bridge ?? null,
        bridges: known?.bridges ?? null,
        script_errors:
          errors === undefined
            ? null
            : { count: errors.count, partial: errors.partial, last: errors.last },
        restarts: info.restarts,
        checked_at_ms: now,
      };
    });
    const status: HostShape["status"] = Effect.flatMap(podman.inspect(server), statusOf);

    const requireServer = podman.inspect(server).pipe(
      Effect.flatMap((found) =>
        Option.isSome(found)
          ? Effect.succeed(found.value)
          : Effect.fail(
              new ServerMissing({
                message: `the ${server} container has not been created on the host`,
              }),
            ),
      ),
    );

    const lifecycle = (holder: string, act: (info: ContainerInfo) => Effect.Effect<void, Infra>) =>
      Effect.gen(function* () {
        // Podman goes on when the caller gives up, so the lock is held until it is done.
        yield* Effect.uninterruptible(act(yield* requireServer));
        return yield* status;
      }).pipe(locked(SERVER_LOCK, holder, SERVER_LOCK_TTL_MS));

    const pruneBuilds = (protect: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const installed = yield* store.addonBuild;
        const runs = yield* store.listRuns(RECENT_RUNS);
        const kept = new Set<string>(protect);
        if (installed !== null) kept.add(installed);
        const wayBack = yield* store.wayBack;
        if (wayBack !== null) kept.add(wayBack.build);
        for (const run of runs) {
          if (isLive(run) && run.build !== null) kept.add(run.build);
        }
        const all = yield* store.builds;
        const removed: Array<string> = [];
        for (const build of buildsToPrune(
          all.map((entry) => entry.build),
          settings.keepBuilds,
          kept,
        )) {
          yield* store.removeBuild(build);
          removed.push(build);
        }
        if (removed.length > 0) yield* Effect.logInfo(`pruned builds: ${removed.join(", ")}`);
        return removed;
      }).pipe(
        // Retention never fails the operation it follows.
        Effect.catch((error) =>
          Effect.logWarning(`pruning builds failed: ${describe(error)}`).pipe(Effect.as([])),
        ),
      );

    const installHolder = (build: string) => `install ${build}`;

    /** What must hold before an install is recorded: the build exists, and the server would run it. */
    const admitInstall = (request: InstallAddonRequest) =>
      Effect.gen(function* () {
        if (!(yield* store.buildExists(request.build))) {
          return yield* new BuildNotFound({
            message: `no build ${request.build} in the agent's builds directory`,
          });
        }
        if (addonSource(yield* requireServer) === "workshop") {
          return yield* new AddonFromWorkshop({
            message:
              "This server loads the addon from the Workshop, so it would not run an installed build. To change the addon, change its version in the server's configuration on the host and restart the server.",
          });
        }
        const state: InstallState = {
          build: request.build,
          status: "running",
          wait_seconds: request.wait_seconds ?? DEFAULT_WAIT_SECONDS,
          started_at_ms: yield* Clock.currentTimeMillis,
          finished_at_ms: null,
          waited_ms: null,
          message: null,
        };
        yield* store.setInstall(state);
        return state;
      });

    /**
     * The build an install of `next` can go back to; `null` when there is none.
     * It is the one the server runs. After an install that nobody judged that
     * one may be bad, or not even be what runs: until a process of its own has
     * connected, the build from before that install comes first.
     */
    const runsBefore = (next: string): Effect.Effect<WayBack | null> =>
      Effect.gen(function* () {
        const kept = yield* store.wayBack;
        const running = yield* status.pipe(
          Effect.retry({
            times: 2,
            schedule: Schedule.spaced(Duration.millis(settings.pollIntervalMs)),
          }),
          Effect.timeout(Duration.seconds(NO_ANSWER_SECONDS)),
          Effect.orElseSucceed(() => null),
        );
        const connected = running?.bridge?.state === "connected";
        const itself = (running?.started_at_ms ?? 0) >= ((yield* store.installedAtMs) ?? 0);
        const current =
          running !== null && running.addon_build !== null && isUp(running.state)
            ? { build: running.addon_build, connected }
            : null;
        const ways =
          kept === null || (connected && itself)
            ? [current, kept]
            : [kept, itself ? current : null];
        for (const way of ways) {
          if (way !== null && way.build !== next && (yield* store.buildExists(way.build))) {
            return way;
          }
        }
        return null;
      }).pipe(Effect.orElseSucceed(() => null));

    /** What installing a build again can still count on, after an install that nobody judged. */
    const stillGoesBack = (build: string) =>
      store.wayBack.pipe(
        Effect.map((kept) =>
          kept === null || kept.build === build
            ? ""
            : `. If build ${build} does not work then, the host goes back to build ${kept.build}.`,
        ),
        Effect.orElseSucceed(() => ""),
      );

    /**
     * Copy a build and restart the server on it: when the restart began, and
     * when the new process was there. Between the two the old one stops, which
     * may take it as long as a whole wait.
     */
    const restartOn = (build: string) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          yield* store.installBuild(build);
          const began = yield* Clock.currentTimeMillis;
          yield* podman.restart(server, settings.stopTimeoutSeconds);
          return { began, up: yield* Clock.currentTimeMillis };
        }),
      );

    /**
     * Read the status after a restart until the bridge connected or the time
     * is over; the last look begins no earlier than that. A server that is no
     * longer up cannot connect: one that refuses to start without its profile,
     * or one that exited, ends the wait at once. So does a bridge that stopped,
     * until the next restart, and, when `crashEnds`, a server that crashed and
     * that Podman started again.
     *
     * A look that Podman does not answer, or too late, is no news: the server
     * runs on without it, so the next look decides. `known` is false when the
     * last ones of the wait are lost too, and those a while after it: `current`
     * is then the last that was seen, or only that the server was restarted.
     */
    const follow = (build: string, deadline: number, crashEnds: boolean) =>
      Effect.gen(function* () {
        const look = Effect.gen(function* () {
          const found = yield* podman.inspect(server);
          return { current: yield* statusOf(found), down: wentDown(found) };
        }).pipe(
          Effect.tapError((error) =>
            Effect.logWarning(`a look at the server was lost: ${describe(error)}`),
          ),
          Effect.option,
        );
        let last = {
          current: unread("starting", build, yield* Clock.currentTimeMillis),
          down: null as ReturnType<typeof wentDown>,
        };
        while (true) {
          const atMs = yield* Clock.currentTimeMillis;
          const seen = yield* look;
          if (Option.isSome(seen)) {
            last = seen.value;
            const bridge = last.current.bridge?.state;
            if (
              bridge === "connected" ||
              bridge === "stopped" ||
              !isUp(last.current.state) ||
              (crashEnds && last.down !== null) ||
              atMs >= deadline
            ) {
              return { ...last, known: true };
            }
          } else if (atMs >= deadline + NO_ANSWER_SECONDS * 1000) {
            return { ...last, known: false };
          }
          yield* Effect.sleep(Duration.millis(settings.pollIntervalMs));
        }
      });

    /** Go back to the build from before, once, whatever becomes of it: whether the server was restarted on it, and what to say. */
    const goBack = (before: WayBack) =>
      Effect.gen(function* () {
        const { up } = yield* restartOn(before.build);
        const patience = before.connected ? settings.wayBackSeconds * 1000 : 0;
        const { current, known } = yield* follow(before.build, up + patience, false);
        const went = `The host went back to build ${before.build}`;
        if (!known) {
          return `${went}, but Podman did not answer when the host wanted to see how it runs. Read the server status.`;
        }
        if (!isUp(current.state)) {
          return `${went}, but the server did not stay up on it either: it is ${current.state}. Read the server log.`;
        }
        if (!before.connected) return `${went}, and the server is ${current.state}.`;
        return current.bridge?.state === "connected"
          ? `${went}, and its bridge connected.`
          : `${went}, but its bridge has not connected either, so the build may not be the cause. Read the server log.`;
      }).pipe(
        Effect.map((said) => ({ went: true, said })),
        Effect.catch((error) =>
          Effect.succeed({
            went: false,
            said: `Going back to build ${before.build} failed: ${installFailure(error)}. Read the server status.`,
          }),
        ),
      );

    /** Copy, restart and wait, recording how it ended. The caller holds the server lock. */
    const performInstall = (running: InstallState) =>
      Effect.gen(function* () {
        const wayBack = settings.wayBackSeconds === 0 ? null : yield* runsBefore(running.build);
        // On disk before anything changes: this install may not live to judge the build.
        if (wayBack !== null) yield* store.setWayBack(wayBack);
        // One that waits for nothing keeps the build, whatever it does.
        const before = running.wait_seconds === 0 ? null : wayBack;
        const { began, up } = yield* restartOn(running.build);
        const patience =
          before?.connected === true
            ? Math.max(running.wait_seconds, settings.wayBackSeconds)
            : running.wait_seconds;
        const { current, down, known } = yield* follow(
          running.build,
          up + patience * 1000,
          before !== null,
        );
        const bridge = current.bridge?.state;
        const stops = bridgeStops(current).map(bridgeStopMessage);
        const stopped = stops.length === 0 ? null : stops.join(" ");
        // A crash counts even when the process Podman started after it has connected by now.
        const fault =
          before === null || !known
            ? null
            : down === "crashed"
              ? "The game server crashed on it."
              : down === "ended"
                ? "The game server ended by itself on it, as it does when the addon does not compile."
                : bridge !== "connected" && before.connected && isUp(current.state)
                  ? (stopped ??
                    `Its bridge did not connect within ${patience} s, and the one of the build before it was connected.`)
                  : null;
        if (before === null || fault === null) {
          const result: InstallAddonResult = {
            build: running.build,
            status: bridge === "connected" ? "connected" : "installed",
            waited_ms: (yield* Clock.currentTimeMillis) - began,
            server: current,
            message: !known
              ? "Podman did not answer at the end of the wait, so it is not known whether the server runs on the build and whether its bridge connected. Read the server status."
              : stopped !== null
                ? cut(stopped, 2000)
                : isUp(current.state)
                  ? null
                  : down === null
                    ? "The game server was stopped while the host waited for the bridge, so nobody knows yet whether the build works."
                    : `The game server did not stay up after the restart: it is ${current.state}. Read the server log.`,
          };
          const somebodysStop = !isUp(current.state) && down === null;
          return { result, judged: running.wait_seconds === 0 || (known && !somebodysStop) };
        }
        const { went, said } = yield* goBack(before);
        const result: InstallAddonResult = {
          build: running.build,
          status: "failed",
          message: cut(`${sentence(fault)} ${said}`, 2000),
          waited_ms: (yield* Clock.currentTimeMillis) - began,
          server: yield* status.pipe(Effect.orElseSucceed(() => current)),
        };
        return { result, judged: went };
      }).pipe(
        Effect.tap(({ result, judged }) =>
          Effect.gen(function* () {
            yield* store.setInstall({
              ...running,
              status: result.status,
              finished_at_ms: yield* Clock.currentTimeMillis,
              waited_ms: result.waited_ms,
              message: result.message ?? null,
            });
            // Only now: an install that is cut short before this still has its way back.
            if (judged) yield* store.setWayBack(null);
          }).pipe(Effect.ignore),
        ),
        Effect.map(({ result }) => result),
        Effect.tapError((error) =>
          Effect.gen(function* () {
            const still = yield* stillGoesBack(running.build);
            const failure = installFailure(error);
            yield* store.setInstall({
              ...running,
              status: "failed",
              finished_at_ms: yield* Clock.currentTimeMillis,
              message:
                still === ""
                  ? failure
                  : `${failure}. Read the server status and install again${still}`,
            });
          }).pipe(Effect.ignore),
        ),
        // The build being installed is kept whether or not the install got that far.
        Effect.ensuring(pruneBuilds([running.build])),
      );

    /** An install may wait twice: for its build, and for the one it goes back to. */
    const installTtlMs = (request: InstallAddonRequest): number =>
      Math.max(
        SERVER_LOCK_TTL_MS,
        2000 *
          (Math.max(request.wait_seconds ?? DEFAULT_WAIT_SECONDS, settings.wayBackSeconds) +
            settings.stopTimeoutSeconds +
            INSTALL_STEP_SECONDS),
      );

    const installAddon: HostShape["installAddon"] = (request) =>
      admitInstall(request).pipe(
        Effect.flatMap(performInstall),
        locked(SERVER_LOCK, installHolder(request.build), installTtlMs(request)),
      );

    const startInstall: HostShape["startInstall"] = (request) =>
      Effect.gen(function* () {
        yield* store
          .acquireLock(SERVER_LOCK, installHolder(request.build), installTtlMs(request))
          .pipe(
            Effect.catchTag("LockHeld", (held) =>
              Effect.fail(new Busy({ message: `${held.name} is held by ${held.holder}` })),
            ),
          );
        const running = yield* admitInstall(request).pipe(
          Effect.tapError(() => store.releaseLock(SERVER_LOCK)),
        );
        yield* Effect.forkDetach(
          performInstall(running).pipe(
            Effect.ignore,
            Effect.ensuring(store.releaseLock(SERVER_LOCK)),
          ),
        );
        return running;
        // A caller that gives up here would leave the lock with nobody to release it.
      }).pipe(Effect.uninterruptible);

    const installState: HostShape["installState"] = Effect.gen(function* () {
      const recorded = yield* store.install;
      if (recorded === null) return { install: null };
      // An install is `running` for as long as it holds the server lock, no
      // more and no less. Its record ends a moment before, and until the lock
      // is gone the next operation would be refused. Without the lock a record
      // that has not ended never will: the agent stopped in the middle.
      const now = yield* Clock.currentTimeMillis;
      const held = (yield* store.locks).some(
        (lock) =>
          lock.name === SERVER_LOCK &&
          lock.holder === installHolder(recorded.build) &&
          // Taken later, it belongs to the next install of the same build.
          lock.held_since_ms <= recorded.started_at_ms &&
          lock.expires_at_ms > now,
      );
      if (held) {
        return {
          install: {
            ...recorded,
            status: "running",
            finished_at_ms: null,
            waited_ms: null,
            message: null,
          },
        };
      }
      if (recorded.status !== "running") return { install: recorded };
      // The lock is released only after the end of an install is recorded, so
      // an install that ended between the two reads above shows in a second one.
      const settled = yield* store.install;
      if (settled === null || settled.status !== "running") return { install: settled };
      const still = yield* stillGoesBack(recorded.build);
      return {
        install: {
          ...recorded,
          status: "failed" as const,
          message: `the install was interrupted before it finished; read the server status and install again${still}`,
        },
      };
    });

    /** The build the server loads; the list of builds does not need Podman for the rest. */
    const runsBuild = Effect.gen(function* () {
      const found = yield* podman.inspect(server).pipe(Effect.orElseSucceed(() => Option.none()));
      return Option.isSome(found) && addonSource(found.value) === "workshop"
        ? null
        : yield* store.addonBuild;
    });

    const listBuilds: HostShape["listBuilds"] = Effect.gen(function* () {
      const installed = yield* runsBuild;
      const all = yield* store.builds;
      const listed = all.slice(0, MAX_BUILDS);
      const builds = yield* Effect.forEach(
        listed,
        (entry) =>
          store.buildSize(entry.build).pipe(
            Effect.orElseSucceed(() => 0),
            Effect.map((size) => ({
              ...entry,
              size_bytes: size,
              installed: entry.build === installed,
            })),
          ),
        { concurrency: 4 },
      );
      return {
        builds,
        truncated: all.length > listed.length,
        keep: Math.max(0, settings.keepBuilds),
      };
    });

    type Outcome = Pick<
      CheckRun,
      | "status"
      | "message"
      | "source_hash"
      | "game_version"
      | "diagnostics"
      | "assertions"
      | "timings"
    >;
    const outcome = (status: CheckRun["status"], message: string | null): Outcome => ({
      status,
      message: message === null ? null : cut(message, 2000),
      source_hash: null,
      game_version: null,
      diagnostics: [],
      assertions: [],
      timings: [],
    });
    const fromResult = (result: ResultFile): Outcome => ({
      status: result.status,
      message: result.message == null ? null : cut(result.message, 2000),
      source_hash: result.source_hash == null ? null : cut(result.source_hash, 128),
      game_version: result.game_version == null ? null : cut(result.game_version, 128),
      diagnostics: (result.diagnostics ?? []).map((entry) => ({
        file: cut(entry.file, 2000),
        line:
          entry.line != null && Number.isInteger(entry.line) && entry.line >= 0 ? entry.line : null,
        message: cut(entry.message, 2000),
      })),
      assertions: (result.assertions ?? []).map((entry) => ({
        name: cut(entry.name, 2000),
        passed: entry.passed,
        message: entry.message == null ? null : cut(entry.message, 2000),
      })),
      timings: (result.timings ?? []).flatMap((entry) =>
        entry.step.trim() !== "" && Number.isFinite(entry.ms) && entry.ms >= 0
          ? [{ step: cut(entry.step.trim(), 128), ms: Math.round(entry.ms) }]
          : [],
      ),
    });

    /** Never fails: whatever goes wrong becomes the run's status and message. */
    const executeCheck = (queued: CheckRun): Effect.Effect<CheckRun> =>
      Effect.gen(function* () {
        const name = `${TEST_CONTAINER_PREFIX}${queued.run_id}`;
        const running: CheckRun = {
          ...queued,
          status: "running",
          started_at_ms: yield* Clock.currentTimeMillis,
        };
        const attempt = Effect.gen(function* () {
          yield* store.saveRun(running);
          const scenario = checkScenario(runScenario(queued));
          if (scenario === undefined) {
            return outcome("blocked", `this agent has no scenario ${runScenario(queued)}`);
          }
          const limits = checkLimits(scenario, settings.checkTimeoutSeconds);
          if (settings.hostDataDir === undefined) {
            return outcome(
              "blocked",
              "STAVKA_HOST_DATA_DIR is not set, so a check container cannot be given its directories",
            );
          }
          if (!(yield* podman.imageExists(settings.reforgerImage))) {
            return outcome("blocked", `the image ${settings.reforgerImage} is not on the host`);
          }
          const host = layout(settings.hostDataDir);
          yield* store.prepareResult(queued.run_id);
          yield* podman.create({
            name,
            image: settings.reforgerImage,
            // Words from the list and a number: nothing of the request.
            command: ["check", scenario.name, "--timeout", String(limits.run)],
            env: { STAVKA_CHECK_RUN: queued.run_id, STAVKA_CHECK_KIND: scenario.name },
            labels: { "stavka.role": "check", "stavka.run": queued.run_id },
            network: scenario.network,
            binds: [
              { source: host.result(queued.run_id), destination: "/result", readOnly: false },
              {
                source: queued.build === null ? host.sources : host.build(queued.build),
                destination: "/addons/Stavka",
                readOnly: true,
              },
              // The smoke runner's own addon, which no build carries. The
              // image loads it for the scenarios that use it, and says so
              // when it is missing.
              ...((yield* store.toolsExist)
                ? [{ source: host.tools, destination: "/addons/StavkaTools", readOnly: true }]
                : []),
            ],
            volumes: [{ name: settings.gameVolume, destination: "/reforger", readOnly: true }],
          });
          yield* podman.start(name);
          const exit = yield* podman
            .wait(name)
            .pipe(Effect.timeoutOption(Duration.seconds(limits.wait)));
          const lines = yield* podman
            .logs(name, { sinceMs: undefined, tail: LOG_SCAN_LINES })
            .pipe(Effect.orElseSucceed(() => []));
          yield* store.saveRunLog(queued.run_id, lines);
          if (Option.isNone(exit)) {
            return outcome(
              "timeout",
              `${scenario.name} gave no result within ${limits.wait} s; the container was removed`,
            );
          }
          const result = yield* store.readResult(queued.run_id);
          if (result === "invalid") {
            return outcome("blocked", "the check wrote a result file the agent cannot read");
          }
          if (Option.isNone(result)) {
            return outcome(
              "blocked",
              `the check container exited with code ${exit.value} and wrote no result file`,
            );
          }
          return fromResult(result.value);
        }).pipe(
          Effect.catch((error) => Effect.succeed(outcome("blocked", describe(error)))),
          Effect.ensuring(podman.remove(name).pipe(Effect.ignore)),
        );
        const finished: CheckRun = {
          ...running,
          ...(yield* attempt),
          finished_at_ms: yield* Clock.currentTimeMillis,
        };
        // Free the slot before the run is recorded as finished, so a caller
        // that sees the final status can start the next check at once.
        yield* store.releaseLock(CHECK_LOCK);
        yield* store.saveRun(finished).pipe(Effect.ignore);
        return finished;
      });

    /** Validate, take the host's one check slot and record the run as queued. */
    const admitCheck = (request: StartCheckRequest) =>
      Effect.gen(function* () {
        if (request.build !== undefined && !(yield* store.buildExists(request.build))) {
          return yield* new BuildNotFound({
            message: `no build ${request.build} in the agent's builds directory`,
          });
        }
        const scenario = scenarioOf(request.scenario ?? request.kind);
        const limits = checkLimits(scenario, settings.checkTimeoutSeconds);
        const now = yield* Clock.currentTimeMillis;
        const runId = `r-${Math.floor(now / 1000)}-${randomBytes(3).toString("hex")}`;
        yield* store
          .acquireLock(CHECK_LOCK, runId, (limits.wait + CHECK_LOCK_MARGIN_SECONDS) * 1000)
          .pipe(
            Effect.catchTag("LockHeld", (held) =>
              Effect.fail(new Busy({ message: `check ${held.holder} is still running` })),
            ),
          );
        const run: CheckRun = {
          run_id: runId,
          kind: scenario.kind,
          scenario: scenario.name,
          timeout_seconds: limits.run,
          status: "queued",
          build: request.build ?? null,
          created_at_ms: now,
          started_at_ms: null,
          finished_at_ms: null,
          message: null,
          source_hash: null,
          game_version: null,
          diagnostics: [],
          assertions: [],
          timings: [],
        };
        yield* store.saveRun(run).pipe(Effect.tapError(() => store.releaseLock(CHECK_LOCK)));
        return run;
      });
    /** Check containers whose run is over: Podman did not answer when they were to go. */
    const removeLeftovers = Effect.gen(function* () {
      for (const { name } of yield* podman.list) {
        if (!name.startsWith(TEST_CONTAINER_PREFIX)) continue;
        const run = yield* store.getRun(name.slice(TEST_CONTAINER_PREFIX.length));
        if (Option.isSome(run) && !isLive(run.value)) yield* podman.remove(name);
      }
    });
    const finishCheck = (run: CheckRun) =>
      removeLeftovers.pipe(
        // Only then: a leftover is known by its run, so its record must not go first.
        Effect.andThen(store.pruneRuns(KEEP_RUNS)),
        // The lock covers this much and no more; what is left goes at the next check.
        Effect.timeout(Duration.seconds(CLEANUP_SECONDS)),
        Effect.ignore,
        Effect.andThen(executeCheck(run)),
        // The run releases the slot itself; this covers one that was cut short.
        Effect.onError(() => store.releaseLock(CHECK_LOCK)),
      );

    /** One step of `recover`: what it cannot do stays, and the steps after it are done all the same. */
    const orSay = (step: string) => (effect: Effect.Effect<void, Infra>) =>
      Effect.catch(effect, (error) =>
        Effect.logWarning(`${step} of the last agent could not be ended: ${describe(error)}`),
      );
    const recover: HostShape["recover"] = (startedAtMs) =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const install = yield* store.install;
          if (install?.status === "running" && install.started_at_ms < startedAtMs) {
            yield* store.settleInstall(install.build);
          }
        }).pipe(orSay("the install"));
        const runs = yield* store.listRuns(Infinity).pipe(Effect.orElseSucceed(() => []));
        for (const run of runs) {
          if (!isLive(run) || run.created_at_ms >= startedAtMs) continue;
          yield* store
            .saveRun({
              ...run,
              status: "blocked",
              finished_at_ms: yield* Clock.currentTimeMillis,
              message: "the agent stopped before this check finished; run it again",
            })
            .pipe(orSay(`check ${run.run_id}`));
        }
        yield* removeLeftovers.pipe(Effect.ignore);
        // Last, so that nothing new starts before the old is out of the way.
        yield* store.dropLocks(startedAtMs).pipe(orSay("the locks"));
      });

    const logs: HostShape["logs"] = (request) =>
      Effect.gen(function* () {
        const source = request.source ?? "server";
        const level = request.level ?? "error";
        let raw: ReadonlyArray<RawLogLine>;
        let searched = LOG_SCAN_LINES;
        if (source === "check") {
          if (request.run_id === undefined) {
            return yield* new BadInput({ message: "source=check needs run_id" });
          }
          if (Option.isNone(yield* store.getRun(request.run_id))) {
            return yield* new RunNotFound({ message: `no check run ${request.run_id}` });
          }
          raw = yield* store.readRunLog(request.run_id);
        } else {
          const name = source === "server" ? server : settings.agentContainer;
          if (Option.isNone(yield* podman.inspect(name))) {
            return { source, level, lines: [], truncated: false };
          }
          const read = (tail: number) => {
            searched = tail;
            return podman.logs(name, { sinceMs: request.since_ms, tail });
          };
          raw = yield* read(DEEP_SCAN_LINES).pipe(Effect.catch(() => read(LOG_SCAN_LINES)));
        }
        const selected = selectLines(raw, {
          level,
          limit: request.limit ?? DEFAULT_LOG_LINES,
          sinceMs: request.since_ms,
          contains: request.contains,
        });
        // As many lines as were asked for: there are older ones nobody looked at.
        const truncated = selected.truncated || raw.length >= searched;
        return { source, level, lines: selected.lines, truncated };
      });

    const doctor: HostShape["doctor"] = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      const findings: Array<DoctorFinding> = [];
      const note = (name: string, status: DoctorFinding["status"], message: string) =>
        findings.push({ name, status, message: cut(message, 2000) });

      const version = yield* Effect.result(podman.version);
      const podmanVersion = version._tag === "Success" ? version.success : null;
      if (version._tag === "Success") note("podman", "ok", `Podman ${version.success}`);
      else note("podman", "failed", `cannot reach the Podman API: ${describe(version.failure)}`);

      const listed = yield* podman.list.pipe(Effect.orElseSucceed(() => []));
      const runs = yield* store.listRuns(RECENT_RUNS).pipe(Effect.orElseSucceed(() => []));
      const active = new Set(
        runs.filter(isLive).map((run) => `${TEST_CONTAINER_PREFIX}${run.run_id}`),
      );
      const managed = listed.filter(
        (container) =>
          container.name === server ||
          container.name === settings.agentContainer ||
          container.name.startsWith(TEST_CONTAINER_PREFIX),
      );
      const containers = managed.map((container) => ({
        name: cut(container.name, 2000),
        image: cut(container.image, 2000),
        state: cut(container.state.trim() === "" ? "unknown" : container.state.trim(), 128),
        created_at_ms: container.createdAtMs,
        stale: container.name.startsWith(TEST_CONTAINER_PREFIX)
          ? !active.has(container.name)
          : container.state === "dead",
      }));
      const stale = containers.filter((container) => container.stale);
      if (stale.length > 0) {
        note("stale-containers", "warning", `stale: ${stale.map((c) => c.name).join(", ")}`);
      } else note("stale-containers", "ok", "none");

      // The label `agent-update` builds the image with: two builds of one version differ in it.
      const commit = managed.find((container) => container.name === settings.agentContainer)
        ?.labels["stavka.commit"];
      note(
        "agent",
        "ok",
        `version ${AGENT_VERSION}, ${commit === undefined ? "commit not known" : `commit ${commit.slice(0, 12)}`}`,
      );

      const serverInfo = managed.find((container) => container.name === server);
      // The status tells a crash from a stop; the list above does not say whether memory ran out.
      const current =
        serverInfo === undefined ? null : yield* status.pipe(Effect.orElseSucceed(() => null));
      if (version._tag === "Success") {
        if (serverInfo === undefined) {
          note("server", "warning", `the ${server} container has not been created`);
        } else if (current?.state === "failed") {
          note(
            "server",
            "warning",
            `${server} is ${serverInfo.state}: it failed (it crashed, or its memory ran out)`,
          );
        } else note("server", "ok", `${server} is ${serverInfo.state}`);
        const image = yield* podman
          .imageExists(settings.reforgerImage)
          .pipe(Effect.orElseSucceed(() => false));
        if (image) note("image", "ok", settings.reforgerImage);
        else note("image", "warning", `the image ${settings.reforgerImage} is not on the host`);
      }
      if (serverInfo?.state === "running" && current !== null) {
        findings.push(...bridgeFindings(current));
      }

      const disk = yield* store.disk;
      if (disk === null) note("disk", "warning", "cannot read the data directory's file system");
      else if (disk.free_bytes < LOW_DISK_BYTES) {
        note("disk", "warning", `${Math.floor(disk.free_bytes / 1024 ** 3)} GiB free`);
      } else note("disk", "ok", `${Math.floor(disk.free_bytes / 1024 ** 3)} GiB free`);

      const held = yield* store.locks.pipe(Effect.orElseSucceed(() => []));
      const expired = held.filter((lock) => lock.expires_at_ms <= now);
      if (expired.length > 0) {
        note("locks", "warning", `expired: ${expired.map((lock) => lock.name).join(", ")}`);
      } else note("locks", "ok", held.length === 0 ? "none held" : `${held.length} held`);

      if (settings.hostDataDir === undefined) {
        note("host-data-dir", "warning", "STAVKA_HOST_DATA_DIR is not set; checks will be blocked");
      } else note("host-data-dir", "ok", settings.hostDataDir);

      return {
        ok: findings.every((finding) => finding.status !== "failed"),
        checked_at_ms: now,
        agent_version: AGENT_VERSION,
        podman_version: podmanVersion === null ? null : cut(podmanVersion, 128),
        game_version: serverInfo?.labels["stavka.game-version"] ?? null,
        disk,
        containers,
        locks: held.map((lock) => ({
          name: lock.name,
          holder: cut(lock.holder, 2000),
          held_since_ms: lock.held_since_ms,
        })),
        findings,
      };
    });

    const host: HostShape = {
      status,
      start: lifecycle("start", (info) =>
        serverState(info) === "running" ? Effect.void : podman.start(server),
      ),
      stop: lifecycle("stop", () => podman.stop(server, settings.stopTimeoutSeconds)),
      restart: lifecycle("restart", () => podman.restart(server, settings.stopTimeoutSeconds)),
      installAddon,
      startInstall,
      installState,
      listBuilds,
      // An install needs its build and the one it may go back to until it ends.
      pruneBuilds: pruneBuilds([]).pipe(
        Effect.map((removed) => ({ removed, keep: Math.max(0, settings.keepBuilds) })),
        locked(SERVER_LOCK, "prune-builds", SERVER_LOCK_TTL_MS),
      ),
      startCheck: (request) =>
        Effect.gen(function* () {
          const run = yield* admitCheck(request);
          yield* Effect.forkDetach(finishCheck(run));
          return { run_id: run.run_id };
          // As for an install: the slot is taken, so the run must begin.
        }).pipe(Effect.uninterruptible),
      runCheck: (request) => Effect.flatMap(admitCheck(request), finishCheck),
      listChecks: store.listRuns(RECENT_RUNS),
      getCheck: (runId) =>
        store
          .getRun(runId)
          .pipe(
            Effect.flatMap((run) =>
              Option.isSome(run)
                ? Effect.succeed(run.value)
                : Effect.fail(new RunNotFound({ message: `no check run ${runId}` })),
            ),
          ),
      logs,
      doctor,
      recover,
      scenarios: CHECK_SCENARIOS.map((scenario) => ({
        ...scenario,
        limits: checkLimits(scenario, settings.checkTimeoutSeconds),
      })),
    };
    return host;
  }),
);
