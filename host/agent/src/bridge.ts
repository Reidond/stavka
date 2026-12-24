import type { BridgeSide, BridgeStatus } from "@stavka/host-api";

import type { RawLogLine } from "./podman";
import { applyErrorLine, type ErrorScan, NO_ERRORS, withGap } from "./script-errors";

/**
 * The addon's own log lines (`mods/Stavka/scripts/Game/Stavka/StavkaRuntime.c`),
 * read at the start of a script line only, so text a player can put in the
 * log elsewhere on a line is never taken for one. With both HQ seats on, the
 * line of a bridge names its side: `[Stavka] US: Commander connected.`
 */
const STAVKA_LINE = /^\s*(?:SCRIPT\s*(?:\([A-Z]\))?\s*:\s*)?\[Stavka\] (?:(US|USSR): )?(.*)$/s;
/** The bridges such a server runs, and how it says that it starts them. */
const SIDES: ReadonlyArray<string> = ["US", "USSR"];
const BOTH_STARTED = "HQ dual: both commander seats";
const NOT_STARTED = /^HQ dual: the (US|USSR) bridge did not start/;
/** The whole profile, so no bridge starts, whatever ran in the mission before. */
const REFUSED = "Profile refused: ";

const STARTED = "Authority bridge enabled";
const EPOCH = /^Mission epoch (\d+)\./;
const CONNECTED = "Commander connected.";
/** Lines the addon prints only while the Commander is answering it. */
const ANSWERED: ReadonlyArray<string> = [
  "First snapshot acknowledged.",
  "Snapshot acknowledged: tick=",
  "Commander orders received: ",
  "Native terrain accepted.",
];
const STOPPED_HTTP = /^Bridge stopped after HTTP (\d+)/;
/**
 * Every other way the addon gives up: each sets `active = false` for good. The
 * line that gives the commander seat back to the game after a stop has "(bridge
 * stopped)" for its reason; it is no stop of its own.
 */
const STOPPED_OTHER = /; bridge (?:stopped|disabled)|^REST headers rejected\./;

export const UNKNOWN_BRIDGE: BridgeStatus = {
  state: "unknown",
  mission_epoch: null,
  stopped_http_status: null,
  stopped_reason: null,
  last_line_at_ms: null,
};

/** A state after a line of the bridge it belongs to; the same state when the line says nothing of it. */
const afterText = (bridge: BridgeStatus, text: string, at: number | null): BridgeStatus => {
  // One key order for every state, so equal states serialize the same.
  const running = (
    state: "connecting" | "connected",
    missionEpoch: number | null,
  ): BridgeStatus => ({
    state,
    mission_epoch: missionEpoch,
    stopped_http_status: null,
    stopped_reason: null,
    last_line_at_ms: at,
  });
  // A new bridge: a server start, or a mission restart in the same process.
  if (text.startsWith(STARTED)) return running("connecting", null);
  const epoch = EPOCH.exec(text)?.[1];
  if (epoch !== undefined) {
    const value = Number(epoch);
    return running("connecting", Number.isSafeInteger(value) ? value : null);
  }
  if (text.startsWith(CONNECTED) || ANSWERED.some((prefix) => text.startsWith(prefix))) {
    return running("connected", bridge.mission_epoch);
  }
  const http = STOPPED_HTTP.exec(text)?.[1];
  if (http !== undefined || STOPPED_OTHER.test(text) || NOT_STARTED.test(text)) {
    const status = http === undefined ? Number.NaN : Number(http);
    return {
      state: "stopped",
      mission_epoch: bridge.mission_epoch,
      stopped_http_status: Number.isSafeInteger(status) ? status : null,
      stopped_reason: text.slice(0, 2000),
      last_line_at_ms: at,
    };
  }
  return bridge;
};

/** What the log says of the bridges: `bridge` alone, or with both HQ seats on those of `bridges` too. */
export interface Bridges {
  readonly bridge: BridgeStatus;
  readonly bridges: ReadonlyArray<BridgeSide>;
}

export const UNKNOWN_BRIDGES: Bridges = { bridge: UNKNOWN_BRIDGE, bridges: [] };

/** From the worst to the best. */
const STATES = ["stopped", "unknown", "connecting", "connected"] as const;

/** The bridges of both sides, with the one that is worst off as the state of the whole. */
const ofSides = (bridges: ReadonlyArray<BridgeSide>): Bridges => {
  const [worst] = STATES.flatMap((state) => bridges.filter((side) => side.state === state));
  if (worst === undefined) return UNKNOWN_BRIDGES;
  const { side, ...bridge } = worst;
  const times = bridges.flatMap(({ last_line_at_ms: at }) => (at === null ? [] : [at]));
  return {
    bridge: {
      ...bridge,
      // Both play the same mission.
      mission_epoch: bridges.find((of) => of.mission_epoch !== null)?.mission_epoch ?? null,
      stopped_reason:
        bridge.stopped_reason === null || side === null
          ? bridge.stopped_reason
          : `${side}: ${bridge.stopped_reason}`.slice(0, 2000),
      last_line_at_ms: times.length === 0 ? null : Math.max(...times),
    },
    bridges,
  };
};

const unknownSides = (bridges: ReadonlyArray<BridgeSide>): ReadonlyArray<BridgeSide> =>
  SIDES.map((side) => ({
    side,
    ...UNKNOWN_BRIDGE,
    mission_epoch: bridges.find((of) => of.side === side)?.mission_epoch ?? null,
  }));

/**
 * One log line applied to what was known. Lines that say nothing about a
 * bridge's state (a retry, an order, a receipt, anything not the addon's)
 * leave it as it was.
 */
export const applyBridgeLine = (known: Bridges, line: RawLogLine): Bridges => {
  const [, tag, text] = STAVKA_LINE.exec(line.text) ?? [];
  if (text === undefined) return known;
  if (text.startsWith(BOTH_STARTED)) return ofSides(unknownSides([]));
  const side = tag ?? NOT_STARTED.exec(text)?.[1];
  if (side !== undefined) {
    const sides = known.bridges.length === 0 ? unknownSides([]) : known.bridges;
    return ofSides(
      sides
        // The line before this one said that a bridge did not start, and not whose.
        .filter((of) => tag !== undefined || of.side !== null)
        .map((of) =>
          of.side === side ? { side, ...afterText(of, text, line.atMs ?? of.last_line_at_ms) } : of,
        ),
    );
  }
  const at = line.atMs ?? known.bridge.last_line_at_ms;
  if (known.bridges.length === 0 || text.startsWith(STARTED) || text.startsWith(REFUSED)) {
    return { bridge: afterText(known.bridge, text, at), bridges: [] };
  }
  // With both seats on, a few lines name no side. Such a stop is one of the
  // two, and the log does not say which; what else they say changes nothing.
  const unnamed = afterText(UNKNOWN_BRIDGE, text, at);
  if (unnamed.state !== "stopped") return known;
  return ofSides([...known.bridges.filter((of) => of.side !== null), { side: null, ...unnamed }]);
};

/** What the agent keeps between two reads of the log of one server process. */
export interface BridgeScan extends Bridges {
  /** The start of the server process the lines belong to. */
  readonly started_at_ms: number;
  /** The time of the newest line read so far. */
  readonly scanned_to_ms: number | null;
  /** How many lines of that time were read; the log may get more of the same millisecond. */
  readonly scanned_lines: number;
  readonly script_errors: ErrorScan;
}

/**
 * Continue a scan with the newest `tail` lines of the same process, oldest
 * first. Lines at or after the last one read are applied; applying the lines
 * of that same millisecond again changes nothing in a bridge, and for the
 * script errors those already read are left out. When the window is full and
 * starts after the last line read, lines were missed: the state is then only
 * what this window shows, and `unknown` if it shows nothing. The errors of
 * the lines that were missed are not in the count, which says so.
 */
export const continueScan = (
  previous: BridgeScan | null,
  startedAtMs: number,
  lines: ReadonlyArray<RawLogLine>,
  tail: number,
): BridgeScan => {
  const same = previous !== null && previous.started_at_ms === startedAtMs;
  const cursor = same ? previous.scanned_to_ms : null;
  const oldest = lines.find((line) => line.atMs !== null)?.atMs ?? null;
  const full = lines.length >= tail;
  const missed = cursor !== null && full && oldest !== null && oldest > cursor;
  let known: Bridges = !same
    ? UNKNOWN_BRIDGES
    : !missed
      ? { bridge: previous.bridge, bridges: previous.bridges }
      : previous.bridges.length > 0
        ? ofSides(unknownSides(previous.bridges))
        : {
            bridge: { ...UNKNOWN_BRIDGE, mission_epoch: previous.bridge.mission_epoch },
            bridges: [],
          };
  const read = same && cursor !== null ? previous.scanned_lines : 0;
  let errors = same && cursor !== null ? previous.script_errors : NO_ERRORS;
  if (full && (cursor === null || oldest === null || oldest >= cursor)) errors = withGap(errors);
  let scannedTo = cursor;
  let atScannedTo = 0;
  for (const line of lines) {
    if (cursor !== null && (line.atMs === null || line.atMs < cursor)) continue;
    known = applyBridgeLine(known, line);
    if (line.atMs !== null && (scannedTo === null || line.atMs > scannedTo)) {
      scannedTo = line.atMs;
      atScannedTo = 0;
    }
    if (line.atMs === scannedTo) atScannedTo += 1;
    if (scannedTo !== cursor || atScannedTo > read) errors = applyErrorLine(errors, line);
  }
  return {
    started_at_ms: startedAtMs,
    scanned_to_ms: scannedTo,
    ...known,
    scanned_lines: scannedTo === cursor ? Math.max(read, atScannedTo) : atScannedTo,
    script_errors: errors,
  };
};
