import {
  bridgeName,
  bridgeStopCause,
  type BridgeStatus,
  bridgeStops,
  type Build,
  CHECK_SCENARIOS,
  type CheckRun,
  checkScenario,
  type CheckScenarioName,
  type CheckStatus,
  expectedDuration,
  type LogLevel,
  type LogPage,
  type LogSource,
  MAX_LOG_LINES,
  RESTARTS_COST,
  restartsTitle,
  runScenario,
  scenarioOf,
  scriptErrorsTitle,
  scriptErrorText,
  type ServerState,
  type ServerStatus,
  Slug,
} from "@stavka/host-api";
import { Schema } from "effect";

import type { HostUnreachableReason } from "../api";
import { dateTime, latency, span } from "./format";

type Tone = "green" | "red" | "orange" | "neutral";

/**
 * The Host page's boxes under its header. Below `xl` the grid is one column
 * and is itself the scrolling pane; from `xl` it is three columns of the
 * window's height that scroll on their own (the log's column gives its height
 * to the log, which scrolls inside its panel).
 *
 * Every box that scrolls is `relative`. The controls of the kit keep a hidden
 * native input that is `position: absolute`; with no positioned ancestor it is
 * laid out against the document at the place it has in the content, which is
 * below the window whenever a pane's content is taller than the window, and
 * that made the document itself scroll. Inside a positioned box it scrolls
 * with the box.
 */
export const hostLayout = {
  grid: "relative grid min-h-0 min-w-0 flex-1 grid-cols-1 content-start gap-2.5 overflow-auto overscroll-contain p-2.5 xl:grid-cols-[minmax(20rem,23rem)_minmax(0,1.15fr)_minmax(0,1fr)] xl:grid-rows-[minmax(0,1fr)] xl:content-stretch xl:overflow-hidden",
  column:
    "relative flex min-w-0 flex-col gap-2.5 xl:min-h-0 xl:overflow-auto xl:overscroll-contain",
  logColumn: "relative flex min-w-0 flex-col gap-2.5 xl:min-h-0",
} as const;

export const serverTone: Record<ServerState, Tone> = {
  running: "green",
  starting: "orange",
  stopping: "orange",
  stopped: "neutral",
  missing: "neutral",
  failed: "red",
};

/** The addon build the server runs, or that it takes the addon from the Workshop; `null` when unknown. */
export const addonText = (server: ServerStatus): string | null =>
  server.addon_source === "workshop" ? "From the Workshop" : server.addon_build;

/** Why no build can be installed on this server, which the host then refuses; `null` when one can. */
export const installNote = (
  server: ServerStatus,
): { readonly title: string; readonly text: string } | null =>
  server.addon_source === "workshop"
    ? {
        title: "This server loads the addon from the Workshop",
        text: "It would not run an installed build. To change the addon, change its version in the server's configuration on the host and restart the server.",
      }
    : null;

/** Who a stop or a restart drops, by the players the host counted. */
const dropped = (players: number | null): string =>
  players === null || players === 0
    ? "Anyone connected is dropped"
    : `${players} connected player${players === 1 ? " is" : "s are"} dropped`;

/** What a restart does, for the question that is asked before one. */
export const restartEffects = (players: number | null): string =>
  `The server stops and starts again. ${dropped(players)} and the running mission ends.`;

/** What a stop does, for the question that is asked before one. */
export const stopEffects = (players: number | null): string =>
  `The server stops and stays stopped until it is started again. ${dropped(players)} and the running mission ends.`;

const GOES_BACK =
  "If the server does not stay up on the build, or the bridge does not connect where it was connected before, the host goes back to the build before, once, which can take some minutes more.";

/** What an install does, for the question that is asked before one. */
export const installEffects = (server: ServerStatus | null, waitSeconds: number): string =>
  `The build replaces the installed addon (${server?.addon_build ?? "unknown"}) and the server ${
    server?.state === "stopped" || server?.state === "failed"
      ? `is started: it is ${server.state} now, and players can join it then.`
      : "restarts: anyone connected is dropped and the running mission ends."
  } ${
    waitSeconds === 0
      ? "The host does not wait for the Stavka bridge, so it keeps the build even if that does not work."
      : `The host then waits up to ${waitSeconds} s for the Stavka bridge to connect. ${GOES_BACK}`
  }`;

/** What the host does while an install runs. */
export const installRunning = (waitSeconds: number): string =>
  waitSeconds === 0
    ? "The host copies the build and restarts the server. It does not wait for the Stavka bridge."
    : `The host copies the build, restarts the server and waits up to ${waitSeconds} s for the Stavka bridge. ${GOES_BACK}`;

/**
 * How an install that has ended is told. With a message the bridge stopped, or
 * the game server did not stay up on the build or was stopped, which ends the
 * wait early, or Podman did not answer at the end of it. The message says
 * which, so the title says only what holds for all of them.
 */
export const installEnding = (install: {
  readonly build: string;
  readonly status: "connected" | "installed" | "failed";
  readonly waited_ms: number | null;
  readonly message?: string | null | undefined;
}): { readonly tone: "ok" | "warn" | "error"; readonly title: string; readonly text: string } => {
  const { build, status } = install;
  const waited = latency(install.waited_ms ?? 0);
  const message = install.message ?? "";
  if (status === "connected") {
    return {
      tone: "ok",
      title: `Build ${build} is installed and the bridge connected`,
      text: `The server restarted and the bridge connected after ${waited}.`,
    };
  }
  if (status === "failed") {
    return {
      tone: "error",
      // Not always true that the build is not there: a restart that Podman refused leaves it.
      title: `The install of build ${build} failed`,
      text: message === "" ? "The host reported no reason." : message,
    };
  }
  return message === ""
    ? {
        tone: "warn",
        title: `Build ${build} is installed, but the bridge has not connected`,
        text: `The server restarted on the build; the bridge's connected marker did not appear within ${waited}. Read the server log.`,
      }
    : {
        tone: "error",
        title: `Build ${build} is installed, but the host did not see its bridge connect`,
        text: message,
      };
};

/** What the Host page says about one of the addon's bridges to the Commander. */
export interface BridgeLine {
  /** What the bridge is called: with both HQ seats on, by its side. */
  readonly name: string;
  readonly tone: Tone;
  readonly label: string;
  /** When the server log last said something about the bridge. */
  readonly lastLineAtMs: number | null;
}

export interface BridgeView {
  /** The only bridge, or one for each side on a server with both HQ seats on. */
  readonly lines: ReadonlyArray<BridgeLine>;
  /** The mission epoch the bridge announced, when the host could read it. */
  readonly epoch: number | null;
  /** The bridges that stopped, in a few words, and whether none is left; `null` while none did. */
  readonly stopped: { readonly text: string; readonly all: boolean } | null;
  /** Each stop: what the log said and the usual cause. */
  readonly stops: ReadonlyArray<{ readonly title: string; readonly explanation: string }>;
}

const ONLY = "Stavka bridge";

const bridgeLabel = (bridge: BridgeStatus): Pick<BridgeLine, "tone" | "label"> => {
  switch (bridge.state) {
    case "connected":
      return { tone: "green", label: "Connected" };
    case "connecting":
      return { tone: "orange", label: "Connecting" };
    case "unknown":
      return { tone: "neutral", label: "Unknown" };
    case "stopped": {
      const status = bridge.stopped_http_status;
      return { tone: "red", label: status === null ? "Stopped" : `Stopped after HTTP ${status}` };
    }
  }
};

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The bridge as the host reports it. An agent older than the `bridge` field
 * only says whether the connected marker is in the log, which stays true
 * after the bridge stops; that is shown as what it is.
 */
export const bridgeView = (server: ServerStatus): BridgeView => {
  const { bridge, bridges } = server;
  if (bridge === undefined || bridge === null) {
    const label =
      bridge === null
        ? "Server not running"
        : server.bridge_connected === null
          ? "Unknown"
          : server.bridge_connected
            ? "Connected at some point since the last start"
            : "Not connected since the last start";
    const tone = bridge === undefined && server.bridge_connected === false ? "orange" : "neutral";
    const line = { name: ONLY, tone, label, lastLineAtMs: null } as const;
    return { lines: [line], epoch: null, stopped: null, stops: [] };
  }
  const line = (name: string, of: BridgeStatus): BridgeLine => ({
    name,
    ...bridgeLabel(of),
    lastLineAtMs: of.last_line_at_ms,
  });
  const stops = bridgeStops(server);
  const lines =
    bridges === undefined || bridges === null || bridges.length === 0
      ? [line(ONLY, bridge)]
      : bridges.map((of) => line(capital(bridgeName([of.side])), of));
  return {
    lines,
    epoch: bridge.mission_epoch,
    stopped:
      stops.length === 0
        ? null
        : {
            text: `${bridgeName(stops.flatMap(({ sides }) => sides))} stopped`,
            all: lines.every(({ tone }) => tone === "red"),
          },
    stops: stops.map(({ sides, bridge: of }) => {
      const status = of.stopped_http_status;
      const said = status === null && of.stopped_reason !== null ? ` ${of.stopped_reason}` : "";
      const stay = sides.length > 1 ? "The bridges stay" : "The bridge stays";
      return {
        title: `The ${bridgeName(sides, ONLY)} stopped${status === null ? "" : ` after HTTP ${status}`}`,
        explanation: `${bridgeStopCause(status)}${said} ${stay} stopped until the server is restarted.`,
      };
    }),
  };
};

/** What the Host page says about the errors in the addon's scripts. */
export interface ScriptErrorsView {
  readonly label: string;
  /** `null` while there was none. */
  readonly note: { readonly title: string; readonly text: string } | null;
}

/** `null` when the host does not say: the server is not running, or the agent is older than 0.7.0. */
export const scriptErrorsView = (server: ServerStatus): ScriptErrorsView | null => {
  const errors = server.script_errors;
  if (errors === undefined || errors === null) return null;
  const { last, partial } = errors;
  if (last === null) {
    return { label: partial ? "None in the part of the log the host read" : "None", note: null };
  }
  return {
    label: `${partial ? "At least " : ""}${errors.count}`,
    note: {
      title: scriptErrorsTitle(errors),
      text: `Last at ${dateTime(last.at_ms)}: ${scriptErrorText(last)}`,
    },
  };
};

/** What the Host page says of a server Podman had to start again; `null` when it had not, or the host does not say. */
export const restartsView = (
  server: ServerStatus,
): { readonly title: string; readonly text: string } | null => {
  const restarts = server.restarts ?? 0;
  return restarts === 0 ? null : { title: restartsTitle(restarts), text: RESTARTS_COST };
};

export const checkTone: Record<CheckStatus, Tone> = {
  passed: "green",
  failed: "red",
  blocked: "orange",
  timeout: "orange",
  queued: "neutral",
  running: "neutral",
};

export const isActive = (run: CheckRun): boolean =>
  run.status === "queued" || run.status === "running";

/** How long a run took, or has been going, in milliseconds; `null` before it starts. */
export const runElapsedMs = (run: CheckRun, now: number): number | null => {
  if (run.started_at_ms === null) return null;
  return Math.max(0, (run.finished_at_ms ?? now) - run.started_at_ms);
};

/** One choice of the Host page's check select. */
export interface CheckChoice {
  readonly value: CheckScenarioName;
  readonly label: string;
  /** One line: what the scenario does. */
  readonly description: string;
  /** How long a passing run usually takes. */
  readonly aside: string;
}

/** Every scenario of the contract's list, in its order: one entry there is one choice here. */
export const checkChoices: ReadonlyArray<CheckChoice> = CHECK_SCENARIOS.map((scenario) => ({
  value: scenario.name,
  label: scenario.name,
  description: scenario.summary,
  aside: expectedDuration(scenario.expected_seconds),
}));

/** What the page says under the select about the chosen scenario: its limit and its network. */
export const checkNote = (name: CheckScenarioName): string => {
  const scenario = scenarioOf(name);
  const network =
    scenario.network === "none"
      ? "The container has no network."
      : "The container has outbound network only and no published port; inside it the addon's origin is pinned to a loopback endpoint, so nothing reaches the live backend.";
  return `Usually ${expectedDuration(scenario.expected_seconds)}; ended as a timeout after ${span(scenario.timeout_seconds)}. ${network}`;
};

/**
 * When a run happened and how long it took or has been going. A run in
 * progress is set against what its scenario usually takes, when this copy of
 * the list knows the scenario.
 */
export const runTiming = (run: CheckRun, now: number): string => {
  const elapsed = runElapsedMs(run, now);
  if (elapsed === null) return "not started";
  const lasted = span(elapsed / 1000);
  if (run.finished_at_ms !== null) return `took ${lasted}`;
  const scenario = checkScenario(runScenario(run));
  return scenario === undefined
    ? `running ${lasted}`
    : `running ${lasted}, usually ${expectedDuration(scenario.expected_seconds)}`;
};

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** What a finished run says when it reported neither a message nor a count. */
const NO_RUN_DETAILS = "No details reported";

/** One line that says what a run found: its message, or counts of what failed. */
export const runSummary = (run: CheckRun): string => {
  if (run.message !== null && run.message !== "") return run.message;
  const failed = run.assertions.filter((assertion) => !assertion.passed).length;
  const parts: Array<string> = [];
  if (run.diagnostics.length > 0) parts.push(plural(run.diagnostics.length, "diagnostic"));
  if (run.assertions.length > 0) {
    parts.push(
      failed === 0
        ? `${plural(run.assertions.length, "assertion")} passed`
        : `${failed} of ${plural(run.assertions.length, "assertion")} failed`,
    );
  }
  if (parts.length > 0) return parts.join(", ");
  return isActive(run) ? "In progress" : NO_RUN_DETAILS;
};

/** Whether any of the runs has a line to show: without one the table needs no column for it. */
export const runsSayMore = (runs: ReadonlyArray<CheckRun>): boolean =>
  runs.some((run) => runSummary(run) !== NO_RUN_DETAILS);

export const unreachableTitle: Record<HostUnreachableReason, string> = {
  HOST_NOT_CONFIGURED: "The host agent is not configured in this deployment",
  HOST_UNREACHABLE: "The game host is unreachable",
  HOST_TIMEOUT: "The game host did not answer in time",
  HOST_REFUSED: "The host agent refused the app",
  HOST_BAD_REPLY: "The host agent answered outside its contract",
};

export const unreachableAdvice: Record<HostUnreachableReason, string> = {
  HOST_NOT_CONFIGURED:
    "The app needs the HOST_AGENT binding in its Wrangler configuration and the HOST_AGENT_BEARER secret.",
  HOST_UNREACHABLE:
    "Check that the stavka-cloudflared and stavka-host-agent units are running on the game host.",
  HOST_TIMEOUT:
    "The app stopped waiting. The tunnel or the host may be slow or down; an action that was sent may still have run, so read the status before repeating it.",
  HOST_REFUSED: "Set HOST_AGENT_BEARER on the app to the bearer the host agent was installed with.",
  HOST_BAD_REPLY: "The app and the host agent may be built from different contract versions.",
};

/** Where a build came from, as its upload recorded it: "06cc0c1b7960, dirty · label". */
export const buildSource = (build: Build): string | null => {
  const commit = build.commit === null ? null : build.commit.slice(0, 12);
  const tree = commit === null ? null : build.dirty === true ? `${commit}, dirty` : commit;
  const parts = [tree, build.label].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
};

const isSlug = Schema.is(Slug);

/** A build or run id as the agent accepts it; `undefined` for anything else. */
export const parseSlug = (text: string): string | undefined => {
  const trimmed = text.trim();
  return isSlug(trimmed) ? trimmed : undefined;
};

/** Seconds to wait for the bridge after an install: a whole number from 0 to 300. */
export const parseWaitSeconds = (text: string): number | undefined => {
  const value = Number(text);
  return text.trim() !== "" && Number.isInteger(value) && value >= 0 && value <= 300
    ? value
    : undefined;
};

export interface LogFilter {
  readonly source: LogSource;
  readonly level: LogLevel;
  readonly limit: number;
  readonly contains: string;
  readonly runId: string;
}

/** What the page shows first: the server's errors, bounded. */
export const defaultLogFilter: LogFilter = {
  source: "server",
  level: "error",
  limit: 100,
  contains: "",
  runId: "",
};

/**
 * What an answer from a log leaves out, and what an empty one means; `null`
 * for lines with nothing left out. The host searches only the newest part of a
 * long log, so that nothing was found there does not say that there is nothing.
 */
export const logNote = (page: LogPage, limit: number): string | null => {
  const found = page.lines.length;
  if (page.truncated && found >= limit) {
    return `Older matching lines were dropped: only the last ${found} are shown. Narrow the filter to see further back.`;
  }
  const cut = "The log is longer than the part the host searched, so older lines may match too.";
  if (found > 0) return page.truncated ? cut : null;
  const none =
    page.level === "error"
      ? "No error lines match. Widen the level to see warnings or everything."
      : "Nothing in this log matches the filter.";
  if (!page.truncated) return none;
  return page.level === "error" ? `${cut} Widen the level to see warnings or everything.` : cut;
};

export interface LogQueryInput {
  readonly source: LogSource;
  readonly level: LogLevel;
  readonly limit: number;
  readonly contains?: string;
  readonly run_id?: string;
}

/**
 * The query for a filter, or why there is none yet. The agent bounds the
 * reply itself; this only keeps the request inside what its contract accepts.
 */
export const logQuery = (
  filter: LogFilter,
):
  | { readonly ok: true; readonly query: LogQueryInput }
  | { readonly ok: false; readonly hint: string } => {
  const limit = Math.min(MAX_LOG_LINES, Math.max(1, Math.floor(filter.limit)));
  const contains = filter.contains.trim().slice(0, 128).trim();
  const base = {
    source: filter.source,
    level: filter.level,
    limit,
    ...(contains === "" ? {} : { contains }),
  };
  if (filter.source !== "check") return { ok: true, query: base };
  const runId = parseSlug(filter.runId);
  return runId === undefined
    ? { ok: false, hint: "Enter the id of a check run, or open a run's log from the list above." }
    : { ok: true, query: { ...base, run_id: runId } };
};
