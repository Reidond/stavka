import { ago, bytes, clock, dateTime, duration, span } from "@stavka/app/view/format";
import {
  addonText,
  bridgeView,
  buildSource,
  checkChoices,
  checkNote,
  defaultLogFilter,
  installNote,
  isActive,
  logQuery,
  runSummary,
  runTiming,
  unreachableAdvice,
  unreachableTitle,
} from "@stavka/app/view/host";
import {
  CHECK_SCENARIO_NAMES,
  type CheckRun,
  type DoctorReport,
  type InstallState,
  type LogPage,
  MAX_LOG_LINES,
  RunId,
  runScenario,
  type ServerStatus,
  Slug,
  startCheckRequest,
} from "@stavka/host-api";
import type { HostStatus } from "@stavka/operator-api";
import { Duration, Effect, Option } from "effect";
import { Argument, Flag } from "effect/unstable/cli";

import { Operator } from "../client";
import { define } from "../command";
import { type CliFailure, failure } from "../failure";
import { followRead } from "../follow";
import { confirm, emit, explain } from "../output";
import { blocks, facts, section, table } from "../text";

// --- the game server ---------------------------------------------------------------------

const serverText = (server: ServerStatus, now: number): string => {
  const bridge = bridgeView(server);
  const up = server.state === "running" || server.state === "starting";
  return blocks(
    section(
      `Game server: ${server.state}`,
      facts([
        ["State", server.state],
        ["Game version", server.game_version ?? "Unknown"],
        ["Addon build", addonText(server) ?? "Unknown"],
        [
          "Uptime",
          server.uptime_seconds === null
            ? up
              ? "Unknown"
              : "Not running"
            : `${span(server.uptime_seconds)} (started ${dateTime(server.started_at_ms)})`,
        ],
        ["Players", server.player_count === null ? "Unknown" : String(server.player_count)],
        [
          "Stavka bridge",
          `${bridge.label}${
            bridge.lastLineAtMs === null
              ? ""
              : ` (last bridge line in the server log ${dateTime(bridge.lastLineAtMs)})`
          }`,
        ],
        ["Mission epoch", bridge.epoch === null ? "Unknown" : String(bridge.epoch)],
        ["Container", server.container],
        ["Image", server.image ?? "Unknown"],
        ["Checked", `by the host ${ago(server.checked_at_ms, now)}`],
      ]),
    ),
    server.state === "missing"
      ? "There is no game server container on the host. The host agent starts and stops the container but never creates it; the host's own unit does. Start, stop, restart and install need it."
      : null,
    bridge.stopped === null ? null : `${bridge.stopped.title}. ${bridge.stopped.explanation}`,
  );
};

const statusText = (status: HostStatus): string =>
  status.reachable
    ? serverText(status.server, Date.now())
    : `${unreachableTitle[status.reason]}. ${status.message} (${status.reason})\n${unreachableAdvice[status.reason]}`;

export const hostStatus = define({
  path: ["host", "status"],
  page: "Host",
  control: "the Game server panel",
  summary: "Game server state, version, addon build, players and the Stavka bridge",
  details: [
    "An unreachable host is an answer, not a failure: the reason and what to check are printed and the exit code is 0, as the page shows a state instead of an error.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const status = yield* operator.call((api) => api.host.status());
      yield* emit(status, statusText);
    }),
});

/** The server as the page last read it, for a dialog's text; `null` when the host did not answer. */
const readServer = Effect.gen(function* () {
  const operator = yield* Operator;
  const status = yield* operator.call((api) => api.host.status());
  return status.reachable ? status.server : null;
});

const TIMEOUT_NOTE =
  "After a HOST_TIMEOUT the host may still have acted: read `stavka host status` before repeating the action.";

export const hostStart = define({
  path: ["host", "start"],
  page: "Host",
  control: "the Start button of the Game server panel",
  summary: "Start the game server",
  details: [TIMEOUT_NOTE],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const server = yield* operator.call((api) => api.host.start());
      yield* emit(server, (value) => serverText(value, Date.now()));
    }),
});

export const hostRestart = define({
  path: ["host", "restart"],
  page: "Host",
  control: "the Restart button and its dialog",
  summary: "Restart the game server",
  details: [
    "Prints the dialog's text, with the number of connected players, and asks for confirmation unless --yes.",
    TIMEOUT_NOTE,
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const before = yield* readServer;
      const players = before?.player_count ?? null;
      yield* confirm({
        title: "Restart the game server?",
        description: [
          `The server stops and starts again. ${
            players === null || players === 0
              ? "Anyone connected is dropped"
              : `${players} connected player${players === 1 ? " is" : "s are"} dropped`
          } and the running mission ends.`,
        ],
        action: "Restart server",
      });
      const server = yield* operator.call((api) => api.host.restart());
      yield* emit(server, (value) => serverText(value, Date.now()));
    }),
});

export const hostStop = define({
  path: ["host", "stop"],
  page: "Host",
  control: "the Stop button and its dialog",
  summary: "Stop the game server",
  details: ["Prints the dialog's text and asks for confirmation unless --yes.", TIMEOUT_NOTE],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      yield* confirm({
        title: "Stop the game server?",
        description: [
          "The server stops and stays stopped until it is started again. Anyone connected is dropped and the running mission ends.",
        ],
        action: "Stop server",
      });
      const server = yield* operator.call((api) => api.host.stop());
      yield* emit(server, (value) => serverText(value, Date.now()));
    }),
});

// --- builds and installs -----------------------------------------------------------------

export const hostBuilds = define({
  path: ["host", "builds"],
  page: "Host",
  control: "the build list of the Install a build panel",
  summary: "The addon builds on the host, newest first, and which one is installed",
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const list = yield* operator.call((api) => api.host.listBuilds());
      yield* emit(list, (value) => {
        const now = Date.now();
        if (value.builds.length === 0) {
          return "No builds on the host. Run pnpm mod:deploy in a checkout to upload the addon as a build. It appears here to install.";
        }
        return blocks(
          table(
            ["Build", "Installed", "Uploaded", "Size", "Source"],
            value.builds.map((build) => [
              build.build,
              build.installed ? "installed" : "",
              `${ago(build.created_at_ms, now)} (${dateTime(build.created_at_ms)})`,
              bytes(build.size_bytes),
              buildSource(build) ?? "Not recorded",
            ]),
          ),
          `At every install the host keeps the installed build and the newest ${value.keep} and removes the rest.${
            value.truncated ? " The host holds more builds than are listed." : ""
          }`,
        );
      });
    }),
});

const installText = (install: InstallState | null, now: number): string => {
  if (install === null) return "No install has been recorded on this host.";
  switch (install.status) {
    case "running":
      return `Installing build ${install.build}. Started ${ago(install.started_at_ms, now)}. The host copies the build, restarts the server and waits up to ${install.wait_seconds} s for the Stavka bridge.`;
    case "connected":
      return `Build ${install.build} is installed and the bridge connected. The server restarted and the bridge connected after ${duration(install.waited_ms ?? 0)}, ${ago(install.finished_at_ms, now)}.`;
    case "installed":
      return install.message !== null && install.message !== ""
        ? `Build ${install.build} is installed, but the bridge stopped. ${install.message} The server restarted on the build ${ago(install.finished_at_ms, now)}.`
        : `Build ${install.build} is installed, but the bridge has not connected. The server restarted on the build ${ago(install.finished_at_ms, now)}; the bridge's connected marker did not appear within ${duration(install.waited_ms ?? 0)}. Read the server log: stavka host logs.`;
    case "failed":
      return `Build ${install.build} was not installed. ${install.message ?? "The host reported no reason."}`;
  }
};

/** An install that did not end with the bridge connected is a failed command. */
const installOutcome = (status: string, build: string): Effect.Effect<void, CliFailure> =>
  status === "connected" || status === "running"
    ? Effect.void
    : Effect.fail(
        failure(
          "failure",
          status === "failed" ? "INSTALL_FAILED" : "BRIDGE_NOT_CONNECTED",
          status === "failed"
            ? `Build ${build} was not installed.`
            : `Build ${build} is installed, but the Stavka bridge did not connect.`,
        ),
      );

const buildArgument = Argument.string("build").pipe(
  Argument.withSchema(Slug),
  Argument.withDescription("A build id, as `stavka host builds` lists it"),
);

const waitFlag = Flag.integer("wait-seconds").pipe(
  Flag.withDescription("Wait for the bridge, seconds: a whole number, 0 to 300"),
  Flag.filter(
    (value) => value >= 0 && value <= 300,
    (value) => `--wait-seconds must be a whole number, 0 to 300, not ${value}`,
  ),
  Flag.withDefault(90),
);

const confirmInstall = (build: string, waitSeconds: number) =>
  Effect.gen(function* () {
    const server = yield* readServer;
    const note = server === null ? null : installNote(server);
    if (note !== null) {
      return yield* failure("refused", "ADDON_FROM_WORKSHOP", `${note.title}. ${note.text}`);
    }
    yield* confirm({
      title: `Install build ${build}?`,
      description: [
        `The build replaces the installed addon (${server?.addon_build ?? "unknown"}) and the server restarts: anyone connected is dropped and the running mission ends. The host then waits up to ${waitSeconds} s for the Stavka bridge to connect.`,
      ],
      action: "Install and restart",
    });
  });

const INSTALL_POLL = Duration.seconds(2);
const INSTALL_GOES_ON = "Read the install later with: stavka host install-status";

export const hostInstall = define({
  path: ["host", "install"],
  page: "Host",
  control: "the Install and Reinstall buttons, their dialog, and the install banner",
  summary: "Install a build: the server restarts on it and the bridge is awaited",
  details: [
    "Prints the dialog's text and asks for confirmation unless --yes.",
    "Starts the install as the page does, then reads the host every 2 s until it ends, through a network that drops for less than 2 min; --no-follow returns as soon as the host has recorded it.",
    "Stopping the command does not stop the install.",
    "Exit 0 when the bridge connected; 1 when the build was not installed or the bridge did not connect.",
  ],
  config: {
    build: buildArgument,
    waitSeconds: waitFlag,
    noFollow: Flag.boolean("no-follow").pipe(
      Flag.withDescription(
        "Do not wait for the install to end; read it with `stavka host install-status`",
      ),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      yield* confirmInstall(input.build, input.waitSeconds);
      const started = yield* operator.call((api) =>
        api.host.startInstall({
          payload: { build: input.build, wait_seconds: input.waitSeconds },
        }),
      );
      if (input.noFollow) {
        return yield* emit(started, (value) => installText(value, Date.now()));
      }
      yield* explain(
        installText(started, Date.now()),
        "Stopping this command does not stop the install.",
        INSTALL_GOES_ON,
      );
      // The host bounds the install; this only stops a read loop that the host never ends.
      const deadline = Date.now() + (input.waitSeconds + 600) * 1000;
      let install: InstallState = started;
      while (install.status === "running") {
        if (Date.now() > deadline) {
          return yield* failure(
            "failure",
            "INSTALL_STILL_RUNNING",
            `The host still reports the install of ${input.build} as running.`,
            INSTALL_GOES_ON,
          );
        }
        yield* Effect.sleep(INSTALL_POLL);
        const { install: recorded } = yield* followRead(
          operator.call((api) => api.host.installState()),
          { every: INSTALL_POLL, goesOn: INSTALL_GOES_ON },
        );
        // The host's record wins once it is at least as new as the answer to "start".
        if (recorded !== null && recorded.started_at_ms >= started.started_at_ms)
          install = recorded;
      }
      yield* emit(install, (value) => installText(value, Date.now()));
      yield* installOutcome(install.status, install.build);
    }),
});

export const hostInstallStatus = define({
  path: ["host", "install-status"],
  page: "Host",
  control: "the install banner of the Install a build panel",
  summary: "The install in progress, or how the last one ended",
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const progress = yield* operator.call((api) => api.host.installState());
      yield* emit(progress, (value) => installText(value.install, Date.now()));
    }),
});

export const hostInstallWait = define({
  path: ["host", "install-wait"],
  page: "Host",
  control: "no button: the same install as `stavka host install`, waited for inside one request",
  summary: "Install a build in one request that answers when the install has ended",
  details: [
    "The page does not use this endpoint any more; it stays in the contract for callers that wait inside the request, so the CLI covers it too.",
    "Prefer `stavka host install`: no request of it waits longer than a read.",
    "Prints the dialog's text and asks for confirmation unless --yes.",
  ],
  config: { build: buildArgument, waitSeconds: waitFlag },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      yield* confirmInstall(input.build, input.waitSeconds);
      const result = yield* operator.call((api) =>
        api.host.installAddon({
          payload: { build: input.build, wait_seconds: input.waitSeconds },
        }),
      );
      yield* emit(result, (value) =>
        blocks(
          value.status === "connected"
            ? `Build ${value.build} is installed and the bridge connected after ${duration(value.waited_ms)}.`
            : `Build ${value.build} is installed, but the bridge ${
                value.message === undefined || value.message === null || value.message === ""
                  ? `has not connected within ${duration(value.waited_ms)}.`
                  : `stopped. ${value.message}`
              }`,
          serverText(value.server, Date.now()),
        ),
      );
      yield* installOutcome(result.status, result.build);
    }),
});

// --- checks ------------------------------------------------------------------------------

const runLine = (run: CheckRun, now: number): ReadonlyArray<string> => {
  return [
    run.run_id,
    runScenario(run),
    run.status,
    run.build ?? "Synced sources",
    ago(run.created_at_ms, now),
    runTiming(run, now),
    runSummary(run),
  ];
};

const runText = (run: CheckRun, now: number): string => {
  return blocks(
    section(
      `${run.run_id} · ${runScenario(run)}: ${run.status}`,
      facts([
        ["Result", runSummary(run)],
        ["Build", run.build ?? "Synced sources"],
        ["Created", dateTime(run.created_at_ms)],
        ["Time", runTiming(run, now)],
        ["Source hash", run.source_hash],
        ["Game version", run.game_version],
      ]),
    ),
    run.diagnostics.length === 0
      ? null
      : section(
          "Diagnostics",
          run.diagnostics
            .map(
              (diagnostic) =>
                `${diagnostic.file}${diagnostic.line === null ? "" : `:${diagnostic.line}`} ${diagnostic.message}`,
            )
            .join("\n"),
        ),
    run.assertions.length === 0
      ? null
      : section(
          "Assertions",
          run.assertions
            .map(
              (assertion) =>
                `${assertion.passed ? "passed" : "failed"}  ${assertion.name}${
                  assertion.message === null ? "" : `: ${assertion.message}`
                }`,
            )
            .join("\n"),
        ),
    run.timings.length === 0
      ? null
      : section(
          "Timings",
          run.timings.map((timing) => `${timing.step}: ${duration(timing.ms)}`).join("\n"),
        ),
    `Its log: stavka host logs --source check --run-id ${run.run_id} --level all`,
  );
};

/** A run that ended any other way than `passed` is a failed command. */
const runOutcome = (run: CheckRun): Effect.Effect<void, CliFailure> =>
  run.status === "passed" || isActive(run)
    ? Effect.void
    : Effect.fail(
        failure("failure", "CHECK_NOT_PASSED", `Check ${run.run_id} ended as ${run.status}.`),
      );

const CHECK_POLL = Duration.seconds(3);

export const hostCheck = define({
  path: ["host", "check"],
  page: "Host",
  control: "the Check select, the Build field and the Run check button of the Checks panel",
  summary: "Run a check on a throwaway server and read its result",
  details: [
    "A check runs one scenario on a throwaway server container, one at a time; the public server is not touched. The scenarios, as the Check select lists them:",
    ...checkChoices.map((choice) => `  ${choice.label}: ${choice.description} (${choice.aside}).`),
    "Reads the run every 3 s until it ends, as the panel does, through a network that drops for less than 2 min; --no-wait returns the run id at once.",
    "Stopping the command does not stop the check.",
    "Exit 0 when the run passed; 1 when it failed, was blocked or timed out.",
  ],
  config: {
    scenario: Argument.choice("scenario", CHECK_SCENARIO_NAMES).pipe(
      Argument.withDescription("The scenario to run, as the Check select names it"),
    ),
    build: Flag.string("build").pipe(
      Flag.withSchema(Slug),
      Flag.withDescription("A build on the host to check. Default: the synced sources"),
      Flag.optional,
    ),
    noWait: Flag.boolean("no-wait").pipe(
      Flag.withDescription("Do not wait for the result; read it with `stavka host check-result`"),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const build = Option.getOrUndefined(input.build);
      const started = yield* operator.call((api) =>
        api.host.startCheck({ payload: startCheckRequest(input.scenario, build) }),
      );
      if (input.noWait) {
        return yield* emit(
          started,
          (value) =>
            `Started check ${value.run_id}. Read it with: stavka host check-result ${value.run_id}`,
        );
      }
      const goesOn = `Read the check later with: stavka host check-result ${started.run_id}`;
      yield* explain(
        checkNote(input.scenario),
        `Started check ${started.run_id}; reading it every 3 s until it ends. Stopping this command does not stop the check.`,
        goesOn,
      );
      const read = followRead(
        operator.call((api) => api.host.getCheck({ params: { run_id: started.run_id } })),
        { every: CHECK_POLL, goesOn },
      );
      let run = yield* read;
      while (isActive(run)) {
        yield* Effect.sleep(CHECK_POLL);
        run = yield* read;
      }
      yield* emit(run, (value) => runText(value, Date.now()));
      yield* runOutcome(run);
    }),
});

export const hostChecks = define({
  path: ["host", "checks"],
  page: "Host",
  control: "the run list of the Checks panel",
  summary: "Recent check runs with their result",
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const list = yield* operator.call((api) => api.host.listChecks());
      yield* emit(list, ({ runs }) => {
        const now = Date.now();
        return runs.length === 0
          ? "No check runs. Runs appear here with their result: passed, failed, blocked or timeout."
          : table(
              ["Run", "Scenario", "Status", "Build", "Created", "Time", "Result"],
              runs.map((run) => runLine(run, now)),
            );
      });
    }),
});

export const hostCheckResult = define({
  path: ["host", "check-result"],
  page: "Host",
  control: "the Show button of a run in the Checks panel",
  summary: "One check run: its result, diagnostics, assertions and timings",
  details: [
    "Exit 0 when the run passed or is still going; 1 when it failed, was blocked or timed out.",
  ],
  config: {
    run: Argument.string("run").pipe(
      Argument.withSchema(RunId),
      Argument.withDescription("The run id, as `stavka host checks` lists it"),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const run = yield* operator.call((api) =>
        api.host.getCheck({ params: { run_id: input.run } }),
      );
      yield* emit(run, (value) => runText(value, Date.now()));
      yield* runOutcome(run);
    }),
});

// --- logs and the doctor -----------------------------------------------------------------

const logText = (page: LogPage): string => {
  if (page.lines.length === 0) {
    return page.level === "error"
      ? "No matching lines. No error lines match. Widen the level to see warnings or everything."
      : "No matching lines. Nothing in this log matches the filter.";
  }
  return blocks(
    page.truncated
      ? `Older matching lines were dropped: only the last ${page.lines.length} are shown. Narrow the filter to see further back.`
      : null,
    page.lines
      .map((line) => `${clock(line.at_ms)}  ${line.level.padEnd(7)}  ${line.text}`)
      .join("\n"),
  );
};

export const hostLogs = define({
  path: ["host", "logs"],
  page: "Host",
  control: "the Logs panel: Source, Level, Lines, Contains, Run id, Apply and Refresh",
  summary: "Read a log on the host: the server's, a check run's or the agent's",
  details: [
    "Defaults are the panel's: the server's error lines, the last 100. Lines are oldest first.",
    "--source check needs --run-id, as the panel asks for a run.",
  ],
  config: {
    source: Flag.choice("source", ["server", "check", "agent"]).pipe(
      Flag.withDescription("Which log: the game server's, a check run's, or the host agent's"),
      Flag.withDefault(defaultLogFilter.source),
    ),
    level: Flag.choice("level", ["error", "warning", "all"]).pipe(
      Flag.withDescription("error: errors only. warning: errors and warnings. all: unfiltered"),
      Flag.withDefault(defaultLogFilter.level),
    ),
    limit: Flag.integer("limit").pipe(
      Flag.withDescription(`How many lines, newest last: 1 to ${MAX_LOG_LINES}`),
      Flag.filter(
        (value) => value >= 1 && value <= MAX_LOG_LINES,
        (value) => `--limit must be 1 to ${MAX_LOG_LINES}, not ${value}`,
      ),
      Flag.withDefault(defaultLogFilter.limit),
    ),
    contains: Flag.string("contains").pipe(
      Flag.withDescription("Only lines containing this text, case-insensitive. Not a pattern"),
      Flag.withDefault(defaultLogFilter.contains),
    ),
    runId: Flag.string("run-id").pipe(
      Flag.withDescription("The check run whose log to read, with --source check"),
      Flag.withDefault(defaultLogFilter.runId),
    ),
  },
  run: (input) =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const request = logQuery(input);
      if (!request.ok) {
        return yield* failure(
          "usage",
          "NO_RUN_CHOSEN",
          "--source check needs the id of a check run.",
          "Pass --run-id with an id from `stavka host checks`.",
        );
      }
      const page = yield* operator.call((api) => api.host.logs({ query: request.query }));
      yield* emit(page, logText);
    }),
});

const doctorText = (report: DoctorReport): string => {
  const now = Date.now();
  return blocks(
    section(
      `Doctor: ${report.ok ? "ok" : "a finding failed"} (checked ${ago(report.checked_at_ms, now)})`,
      facts([
        ["Host agent", report.agent_version],
        ["Podman", report.podman_version ?? "Unknown"],
        ["Game version", report.game_version ?? "Unknown"],
        [
          "Disk",
          report.disk === null
            ? "Unknown"
            : `${bytes(report.disk.free_bytes)} free of ${bytes(report.disk.total_bytes)} (${report.disk.path})`,
        ],
      ]),
    ),
    section(
      "Findings",
      report.findings.length === 0
        ? "None."
        : report.findings
            .map((finding) => `${finding.status.padEnd(7)}  ${finding.name}: ${finding.message}`)
            .join("\n"),
    ),
    section(
      "Containers",
      report.containers.length === 0
        ? "None."
        : table(
            ["Name", "Image", "State", "Created"],
            report.containers.map((container) => [
              container.name,
              container.image,
              `${container.state}${container.stale ? " (stale)" : ""}`,
              ago(container.created_at_ms, now),
            ]),
          ),
    ),
    section(
      "Held locks",
      report.locks.length === 0
        ? "None."
        : report.locks
            .map(
              (lock) =>
                `${lock.name} held${lock.holder === null ? "" : ` by ${lock.holder}`}${
                  lock.held_since_ms === null ? "" : `, since ${ago(lock.held_since_ms, now)}`
                }`,
            )
            .join("\n"),
    ),
  );
};

export const hostDoctor = define({
  path: ["host", "doctor"],
  page: "Host",
  control: "the Doctor panel and its Refresh button",
  summary: "The host's own report: agent, Podman, disk, findings, containers, locks",
  details: [
    "Exit 0 when the report could be read, whatever it found; `ok` in the answer says whether a finding failed.",
  ],
  config: {},
  run: () =>
    Effect.gen(function* () {
      const operator = yield* Operator;
      const report = yield* operator.call((api) => api.host.doctor());
      yield* emit(report, doctorText);
    }),
});
