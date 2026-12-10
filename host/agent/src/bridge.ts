import type { BridgeStatus } from "@stavka/host-api";

import type { RawLogLine } from "./podman";

/**
 * The addon's own log lines (`mods/Stavka/scripts/Game/Stavka/StavkaRuntime.c`),
 * read at the start of a script line only, so text a player can put in the
 * log elsewhere on a line is never taken for one.
 */
const STAVKA_LINE = /^\s*(?:SCRIPT\s*(?:\([A-Z]\))?\s*:\s*)?\[Stavka\] (.*)$/s;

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
/** Every other way the addon gives up: each sets `active = false` for good. */
const STOPPED_OTHER = /bridge (?:stopped|disabled)|^REST headers rejected\./;

export const UNKNOWN_BRIDGE: BridgeStatus = {
  state: "unknown",
  mission_epoch: null,
  stopped_http_status: null,
  stopped_reason: null,
  last_line_at_ms: null,
};

/**
 * One log line applied to what was known. Lines that say nothing about the
 * bridge's state (a retry, an order, a receipt, anything not the addon's)
 * leave it as it was.
 */
export const applyBridgeLine = (bridge: BridgeStatus, line: RawLogLine): BridgeStatus => {
  const text = STAVKA_LINE.exec(line.text)?.[1];
  if (text === undefined) return bridge;
  const at = line.atMs ?? bridge.last_line_at_ms;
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
  if (http !== undefined || STOPPED_OTHER.test(text)) {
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

/** What the agent keeps between two reads of the log of one server process. */
export interface BridgeScan {
  /** The start of the server process the lines belong to. */
  readonly started_at_ms: number;
  /** The time of the newest line read so far. */
  readonly scanned_to_ms: number | null;
  readonly bridge: BridgeStatus;
}

/**
 * Continue a scan with the newest `tail` lines of the same process, oldest
 * first. Lines at or after the last one read are applied; applying the lines
 * of that same millisecond again changes nothing. When the window is full and
 * starts after the last line read, lines were missed: the state is then only
 * what this window shows, and `unknown` if it shows nothing.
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
  const missed = cursor !== null && lines.length >= tail && oldest !== null && oldest > cursor;
  let bridge: BridgeStatus = !same
    ? UNKNOWN_BRIDGE
    : missed
      ? { ...UNKNOWN_BRIDGE, mission_epoch: previous.bridge.mission_epoch }
      : previous.bridge;
  let scannedTo = cursor;
  for (const line of lines) {
    if (cursor !== null && (line.atMs === null || line.atMs < cursor)) continue;
    bridge = applyBridgeLine(bridge, line);
    if (line.atMs !== null && (scannedTo === null || line.atMs > scannedTo)) scannedTo = line.atMs;
  }
  return { started_at_ms: startedAtMs, scanned_to_ms: scannedTo, bridge };
};
