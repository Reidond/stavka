import { Schema } from "effect";

import { CHECK_SCENARIO_NAMES, type CheckScenarioName, scenarioOf } from "./scenarios";

const Text = Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(128), Schema.isTrimmed());
const Message = Schema.String.check(Schema.isMaxLength(2000));
const Finite = Schema.Number.check(Schema.isFinite());
const Natural = Finite.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));
const EpochMs = Natural;

/**
 * An identifier the agent may turn into a container name, a directory name or
 * a file name: letters, digits, dot, underscore and dash, starting with a
 * letter or digit. Nothing that can leave a directory or reach a shell.
 */
export const Slug = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  Schema.makeFilter((value) => (value.includes("..") ? "must not contain '..'" : undefined)),
);
export type Slug = typeof Slug.Type;

/** A check run id, issued by the agent. */
export const RunId = Slug;
export type RunId = typeof RunId.Type;

/**
 * `missing`: the container does not exist. `failed`: it exited non-zero or is
 * in a state Podman reports as dead. The rest are Podman's own states.
 */
export const ServerState = Schema.Literals([
  "missing",
  "stopped",
  "starting",
  "running",
  "stopping",
  "failed",
]);
export type ServerState = typeof ServerState.Type;

/**
 * What the addon's bridge to the Commander last said in the server log, for
 * the current server process only. `connecting`: the bridge started and has
 * not connected yet. `connected`: the Commander accepted it and nothing since
 * says it stopped. `stopped`: the addon gave up and will not try again until
 * the server restarts. `unknown`: the log of this process has no bridge line
 * the agent can read (the addon is not loaded, has no profile, or the lines
 * left the part of the log the agent reads).
 */
export const BridgeState = Schema.Literals(["connecting", "connected", "stopped", "unknown"]);
export type BridgeState = typeof BridgeState.Type;

export const BridgeStatus = Schema.Struct({
  state: BridgeState,
  /** The mission epoch the bridge announced when it started. */
  mission_epoch: Schema.NullOr(Natural),
  /** The HTTP status after which a `stopped` bridge stopped; `null` for any other stop. */
  stopped_http_status: Schema.NullOr(Natural),
  /** The addon's own line for a `stopped` bridge, without the `[Stavka]` tag. */
  stopped_reason: Schema.NullOr(Message),
  /**
   * When the newest log line that says something about the bridge's state was
   * written. The server flushes its log in bursts, so this can be a couple of
   * minutes late.
   */
  last_line_at_ms: Schema.NullOr(EpochMs),
});
export type BridgeStatus = typeof BridgeStatus.Type;

/** One of the bridges of a server with both HQ seats on (`hq_dual`), which runs one for each side. */
export const BridgeSide = Schema.Struct({
  /**
   * The side as the addon names it in the log, `US` or `USSR`; `null` for a
   * bridge that stopped with a line that does not say whose it was.
   */
  side: Schema.NullOr(Text),
  ...BridgeStatus.fields,
});
export type BridgeSide = typeof BridgeSide.Type;

/**
 * The errors in the addon's own scripts (`scripts/Game/Stavka/`) that the
 * current server process wrote to its log. The engine ends the function an
 * error happens in and the game goes on. Of the log it holds the engine's
 * reason and the place in the script, never a line as it stands there, which
 * may name a player.
 */
export const ScriptErrors = Schema.Struct({
  count: Natural,
  /** The agent did not read the whole log, so there may have been more. */
  partial: Schema.Boolean,
  /** The newest one; `null` when there was none. */
  last: Schema.NullOr(
    Schema.Struct({
      /** When it got into the log, which can be a couple of minutes late, as for a bridge line. */
      at_ms: Schema.NullOr(EpochMs),
      reason: Message,
      /** The innermost line of the addon's own scripts on its stack. */
      file: Message,
      line: Natural,
    }),
  ),
});
export type ScriptErrors = typeof ScriptErrors.Type;

/**
 * Where the game server loads the addon from: `build`, the build installed on
 * the host, or `workshop`, the published addon its server configuration names,
 * which the game downloads itself. The agent installs nothing on the second.
 */
export const AddonSource = Schema.Literals(["build", "workshop"]);
export type AddonSource = typeof AddonSource.Type;

/** The public game server (`reforger-server`). Unknown values are `null`. */
export const ServerStatus = Schema.Struct({
  state: ServerState,
  container: Text,
  image: Schema.NullOr(Message),
  /** The pinned game version the server files were installed at. */
  game_version: Schema.NullOr(Text),
  /** The addon build installed by the last `installAddon`; `null` on a server that would not run it. */
  addon_build: Schema.NullOr(Slug),
  /**
   * `null` when there is no container or Podman does not say. Optional so that
   * the reply of an agent older than 0.5.0 still decodes.
   */
  addon_source: Schema.optionalKey(Schema.NullOr(AddonSource)),
  started_at_ms: Schema.NullOr(EpochMs),
  uptime_seconds: Schema.NullOr(Natural),
  player_count: Schema.NullOr(Natural),
  /** `bridge.state === "connected"`, kept for callers older than `bridge`. */
  bridge_connected: Schema.NullOr(Schema.Boolean),
  /**
   * `null` when the server is not running. Optional so that the reply of an
   * agent older than 0.3.0 still decodes; an agent from 0.3.0 always sends it.
   * With both HQ seats on it is the bridge of `bridges` that is worst off:
   * `connected` only when all of them are.
   */
  bridge: Schema.optionalKey(Schema.NullOr(BridgeStatus)),
  /**
   * The bridges of a server with both HQ seats on; empty on a server with one
   * bridge, `null` when the server is not running. Optional so that the reply
   * of an agent older than 0.6.0 still decodes.
   */
  bridges: Schema.optionalKey(Schema.NullOr(Schema.Array(BridgeSide))),
  /**
   * `null` when the server is not running. Optional so that the reply of an
   * agent older than 0.7.0 still decodes; its callers then say nothing of them.
   */
  script_errors: Schema.optionalKey(Schema.NullOr(ScriptErrors)),
  /**
   * How often Podman started the server again by itself, after a crash, since
   * somebody last started it; `null` when Podman does not say. Optional so that
   * the reply of an agent older than 0.8.0 still decodes.
   */
  restarts: Schema.optionalKey(Schema.NullOr(Natural)),
  checked_at_ms: EpochMs,
});
export type ServerStatus = typeof ServerStatus.Type;

/**
 * Install a build that is already on the host under the agent's builds
 * directory, restart the server and wait for the bridge's connected marker.
 */
export const InstallAddonRequest = Schema.Struct({
  build: Slug,
  /** How long to wait for the connected marker; default 90, at most 300. */
  wait_seconds: Schema.optionalKey(Natural.check(Schema.isBetween({ minimum: 0, maximum: 300 }))),
});
export type InstallAddonRequest = typeof InstallAddonRequest.Type;

/**
 * `connected`: installed, restarted and the bridge connected. `installed`: the
 * server restarted on the build but the bridge did not connect: the marker did
 * not appear in time, or the bridge stopped (`server.bridge` says why) and the
 * wait ended at once. `failed`: the server crashed or ended by itself on the
 * build, or its bridge did not connect where the one before it was connected,
 * and the host went back to that build; `server` is the server after that.
 */
export const InstallAddonResult = Schema.Struct({
  build: Slug,
  status: Schema.Literals(["connected", "installed", "failed"]),
  waited_ms: Natural,
  server: ServerStatus,
  /**
   * Why the bridge of an `installed` build stopped, that the server did not
   * stay up on it, or that Podman did not answer, so that it is not known; why
   * the host went back from a `failed` one, to which build and what became of
   * that; absent or `null` otherwise.
   */
  message: Schema.optionalKey(Schema.NullOr(Message)),
});
export type InstallAddonResult = typeof InstallAddonResult.Type;

/**
 * `running`: the build is being copied, the server restarted, or the bridge
 * awaited. `connected` and `installed` are `InstallAddonResult`'s, with its
 * `message`. `failed`: the host went back to the build before, the install
 * stopped before the server was restarted on the build, or the agent was
 * interrupted; `message` says which.
 */
export const InstallStatus = Schema.Literals(["running", "connected", "installed", "failed"]);
export type InstallStatus = typeof InstallStatus.Type;

/**
 * The host's one install slot: the install in progress, or the last one. Every
 * install is recorded here, whether `installAddon`, `startInstall` or the CLI
 * began it.
 */
export const InstallState = Schema.Struct({
  build: Slug,
  status: InstallStatus,
  /** How long this install waits for the connected marker. */
  wait_seconds: Natural,
  started_at_ms: EpochMs,
  finished_at_ms: Schema.NullOr(EpochMs),
  /** From the restart to the end of the wait; `null` until the install ends. */
  waited_ms: Schema.NullOr(Natural),
  /** Why a `failed` install failed, or what `InstallAddonResult.message` says of an `installed` one. */
  message: Schema.NullOr(Message),
});
export type InstallState = typeof InstallState.Type;

/** `install` is `null` when no install has been recorded on this host. */
export const InstallProgress = Schema.Struct({ install: Schema.NullOr(InstallState) });
export type InstallProgress = typeof InstallProgress.Type;

/** The most builds `listBuilds` returns. */
export const MAX_BUILDS = 50;

/** One addon build in the agent's builds directory. */
export const Build = Schema.Struct({
  build: Slug,
  /**
   * When the build was uploaded: the time its upload recorded, else the time in
   * an id of `pnpm mod:deploy`'s form, else the directory's modification time.
   */
  created_at_ms: EpochMs,
  /** The sum of its files' sizes. */
  size_bytes: Natural,
  /** Whether this is the build the server runs (`ServerStatus.addon_build`). */
  installed: Schema.Boolean,
  /** The source commit, a label and whether the tree was dirty, if the upload recorded them. */
  commit: Schema.NullOr(Text),
  label: Schema.NullOr(Text),
  dirty: Schema.NullOr(Schema.Boolean),
});
export type Build = typeof Build.Type;

export const BuildList = Schema.Struct({
  /** Newest first, at most `MAX_BUILDS`. */
  builds: Schema.Array(Build),
  /** True when the host holds more builds than were returned. */
  truncated: Schema.Boolean,
  /**
   * The retention rule: at every install the agent keeps the installed build
   * and the newest `keep` builds and removes the rest.
   */
  keep: Natural,
});
export type BuildList = typeof BuildList.Type;

/**
 * `compile` stops after the server's script compilation; `smoke` runs the
 * game. From before scenarios had names: an agent older than 0.4.0 knows only
 * this field and runs the scenario of the same name.
 */
export const CheckKind = Schema.Literals(["compile", "smoke"]);
export type CheckKind = typeof CheckKind.Type;

/** A name from `CHECK_SCENARIOS`, the one list of what a check can run. */
export const CheckScenario = Schema.Literals(CHECK_SCENARIO_NAMES);
export type CheckScenario = typeof CheckScenario.Type;

export const StartCheckRequest = Schema.Struct({
  kind: CheckKind,
  /**
   * Which scenario to run; omitted means the one named like `kind`. When both
   * are sent the scenario decides, and the run's `kind` is the scenario's.
   */
  scenario: Schema.optionalKey(CheckScenario),
  /** A build under the agent's builds directory; omitted means the synced sources. */
  build: Schema.optionalKey(Slug),
});
export type StartCheckRequest = typeof StartCheckRequest.Type;

/**
 * The request for a scenario, with the `kind` an agent older than 0.4.0 needs.
 * Such an agent ignores `scenario` and runs `kind`; the run it reports has no
 * `scenario`, which is how a caller can tell.
 */
export const startCheckRequest = (scenario: CheckScenarioName, build?: Slug): StartCheckRequest => {
  const kind = scenarioOf(scenario).kind;
  return build === undefined ? { kind, scenario } : { kind, scenario, build };
};

export const CheckStarted = Schema.Struct({ run_id: RunId });
export type CheckStarted = typeof CheckStarted.Type;

/** `queued` and `running` are not terminal; the other four are `PRODUCT.md` 9.4's. */
export const CheckStatus = Schema.Literals([
  "queued",
  "running",
  "passed",
  "failed",
  "blocked",
  "timeout",
]);
export type CheckStatus = typeof CheckStatus.Type;

export const Diagnostic = Schema.Struct({
  file: Message,
  line: Schema.NullOr(Natural),
  message: Message,
});
export type Diagnostic = typeof Diagnostic.Type;

export const Assertion = Schema.Struct({
  name: Message,
  passed: Schema.Boolean,
  message: Schema.NullOr(Message),
});
export type Assertion = typeof Assertion.Type;

/** One step of a run and how long it took. */
export const Timing = Schema.Struct({ step: Text, ms: Natural });
export type Timing = typeof Timing.Type;

export const CheckRun = Schema.Struct({
  run_id: RunId,
  kind: CheckKind,
  /**
   * The scenario the run executes. Optional so that the reply of an agent
   * older than 0.4.0, and a run it recorded, still decode: there the scenario
   * is `kind`. Text, not the list's literals, so that a run of a scenario this
   * reader's copy of the list does not have yet still decodes.
   */
  scenario: Schema.optionalKey(Text),
  /** The run's own deadline, from the scenario's entry; absent as `scenario` is. */
  timeout_seconds: Schema.optionalKey(Natural),
  status: CheckStatus,
  build: Schema.NullOr(Slug),
  created_at_ms: EpochMs,
  started_at_ms: Schema.NullOr(EpochMs),
  finished_at_ms: Schema.NullOr(EpochMs),
  /** Why a run is `blocked`, `timeout` or `failed` outside the game. */
  message: Schema.NullOr(Message),
  source_hash: Schema.NullOr(Text),
  game_version: Schema.NullOr(Text),
  diagnostics: Schema.Array(Diagnostic),
  assertions: Schema.Array(Assertion),
  timings: Schema.Array(Timing),
});
export type CheckRun = typeof CheckRun.Type;

/** The scenario of a run, whichever agent recorded it. */
export const runScenario = (run: CheckRun): string => run.scenario ?? run.kind;

export const CheckRunParams = { run_id: RunId };

export const CheckList = Schema.Struct({ runs: Schema.Array(CheckRun) });
export type CheckList = typeof CheckList.Type;

/** Which container's log to read. */
export const LogSource = Schema.Literals(["server", "check", "agent"]);
export type LogSource = typeof LogSource.Type;

/** `error` is the default; `warning` adds warnings; `all` is unfiltered. */
export const LogLevel = Schema.Literals(["error", "warning", "all"]);
export type LogLevel = typeof LogLevel.Type;

export const MAX_LOG_LINES = 500;
export const DEFAULT_LOG_LINES = 100;
export const MAX_LOG_LINE_LENGTH = 2000;

const IntegerFromString = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);

/** Query of `GET /v1/logs`; every key is optional and arrives as a string. */
export const LogQuery = {
  source: Schema.optionalKey(LogSource),
  level: Schema.optionalKey(LogLevel),
  /** 1 to 500 lines, newest last; default 100. */
  limit: Schema.optionalKey(
    IntegerFromString.check(Schema.isBetween({ minimum: 1, maximum: MAX_LOG_LINES })),
  ),
  /** Only lines at or after this time. */
  since_ms: Schema.optionalKey(IntegerFromString),
  /** Only lines containing this text, case-insensitive. Not a pattern. */
  contains: Schema.optionalKey(Text),
  /** Required when `source` is `check`. */
  run_id: Schema.optionalKey(RunId),
};

export const LogLine = Schema.Struct({
  at_ms: Schema.NullOr(EpochMs),
  level: Schema.Literals(["error", "warning", "info"]),
  /** At most 2000 characters; longer lines are cut. */
  text: Schema.String,
});
export type LogLine = typeof LogLine.Type;

export const LogPage = Schema.Struct({
  source: LogSource,
  level: LogLevel,
  lines: Schema.Array(LogLine),
  /**
   * True when more matching lines existed than `limit` and the oldest were
   * dropped, or when the log is longer than what the agent searched.
   */
  truncated: Schema.Boolean,
});
export type LogPage = typeof LogPage.Type;

export const DoctorFinding = Schema.Struct({
  name: Text,
  status: Schema.Literals(["ok", "warning", "failed"]),
  message: Message,
});
export type DoctorFinding = typeof DoctorFinding.Type;

export const DoctorContainer = Schema.Struct({
  name: Message,
  image: Message,
  state: Text,
  created_at_ms: Schema.NullOr(EpochMs),
  /** A check container that outlived its run, or a managed one that is dead. */
  stale: Schema.Boolean,
});
export type DoctorContainer = typeof DoctorContainer.Type;

export const DoctorLock = Schema.Struct({
  name: Text,
  holder: Schema.NullOr(Message),
  held_since_ms: Schema.NullOr(EpochMs),
});
export type DoctorLock = typeof DoctorLock.Type;

export const DoctorReport = Schema.Struct({
  /** False when any finding is `failed`. */
  ok: Schema.Boolean,
  checked_at_ms: EpochMs,
  agent_version: Text,
  podman_version: Schema.NullOr(Text),
  game_version: Schema.NullOr(Text),
  disk: Schema.NullOr(Schema.Struct({ path: Message, free_bytes: Natural, total_bytes: Natural })),
  containers: Schema.Array(DoctorContainer),
  locks: Schema.Array(DoctorLock),
  findings: Schema.Array(DoctorFinding),
});
export type DoctorReport = typeof DoctorReport.Type;
