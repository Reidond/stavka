import {
  DEFAULT_LOG_LINES,
  type LogLevel,
  type LogLine,
  MAX_LOG_LINE_LENGTH,
} from "@stavka/host-api";

import type { RawLogLine } from "./podman";

/**
 * Podman's log endpoint multiplexes stdout and stderr as frames of an 8-byte
 * header (stream, three zero bytes, big-endian length) and a payload. A
 * trailing partial frame is dropped.
 */
export const demuxLogStream = (data: Uint8Array): ReadonlyArray<string> => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const decoder = new TextDecoder("utf-8");
  const lines: Array<string> = [];
  let pending = "";
  let offset = 0;
  while (offset + 8 <= data.byteLength) {
    const length = view.getUint32(offset + 4);
    const end = offset + 8 + length;
    if (end > data.byteLength) break;
    pending += decoder.decode(data.subarray(offset + 8, end));
    offset = end;
    const parts = pending.split("\n");
    pending = parts.pop() ?? "";
    lines.push(...parts);
  }
  if (pending !== "") lines.push(pending);
  return lines.map((line) => line.replace(/\r$/, ""));
};

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(\.\d+)?(Z|[+-]\d{2}:\d{2}) (.*)$/s;

/** Split the RFC 3339 timestamp Podman prepends (`timestamps=true`) from the text. */
export const parseTimestamped = (line: string): RawLogLine => {
  const match = TIMESTAMP.exec(line);
  if (match === null) return { atMs: null, text: line };
  const [, seconds, fraction, zone, text] = match;
  const atMs = Date.parse(`${seconds}${(fraction ?? "").slice(0, 4)}${zone}`);
  return { atMs: Number.isNaN(atMs) ? null : atMs, text: text ?? "" };
};

const ERROR = /\(E\)|\bERROR\b|\bFATAL\b|\bcrash(ed)?\b|\bexception\b|\bpanic\b/i;
const WARNING = /\(W\)|\bWARN(ING)?\b/i;

/** The engine marks script and engine lines with `(E)` and `(W)`. */
export const classify = (text: string): LogLine["level"] =>
  ERROR.test(text) ? "error" : WARNING.test(text) ? "warning" : "info";

export interface LogFilter {
  readonly level: LogLevel;
  readonly limit: number | undefined;
  readonly sinceMs: number | undefined;
  readonly contains: string | undefined;
}

/** Filter and bound: the newest `limit` matching lines, oldest first. */
export const selectLines = (
  raw: ReadonlyArray<RawLogLine>,
  filter: LogFilter,
): { readonly lines: ReadonlyArray<LogLine>; readonly truncated: boolean } => {
  const needle = filter.contains?.toLowerCase();
  const limit = filter.limit ?? DEFAULT_LOG_LINES;
  const matched: Array<LogLine> = [];
  for (const line of raw) {
    if (filter.sinceMs !== undefined && line.atMs !== null && line.atMs < filter.sinceMs) continue;
    const level = classify(line.text);
    if (filter.level === "error" && level !== "error") continue;
    if (filter.level === "warning" && level === "info") continue;
    if (needle !== undefined && !line.text.toLowerCase().includes(needle)) continue;
    matched.push({ at_ms: line.atMs, level, text: line.text.slice(0, MAX_LOG_LINE_LENGTH) });
  }
  return { lines: matched.slice(-limit), truncated: matched.length > limit };
};

/**
 * The `-logStats` line of 1.9.0.47, as the server on the host writes it:
 * `DEFAULT      : FPS: 60.0, frame time (avg: 16.7 ms, …), Mem: 207974 kB, Player: 0, AI: 54, …`.
 * Only a line that starts as that one does is read, so `Player: 3` in a chat
 * message or a script line is not a count.
 */
const PLAYERS = /^\s*(?:[A-Z]+\s*(?:\([A-Z]\))?\s*:\s*)?FPS: [\d.]+,.*?\bPlayer: (\d+)\b/;

/**
 * The newest statistics line wins; `null` when the lines hold none (a server
 * started without `-logStats`, or one that has not written its first yet).
 */
export const lastPlayerCount = (raw: ReadonlyArray<RawLogLine>): number | null => {
  for (let index = raw.length - 1; index >= 0; index -= 1) {
    const match = PLAYERS.exec(raw[index]?.text ?? "");
    if (match?.[1] !== undefined) return Number(match[1]);
  }
  return null;
};
