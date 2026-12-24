import { clock, duration } from "./format";

/**
 * How current a polled view is, as the war room's control strip says it.
 * - `connecting`: nothing was read yet.
 * - `live`: the last good read is recent.
 * - `stale`: the last good read is older than it should be, because a read is
 *   slow or one failed; what is shown may be behind the server.
 * - `disconnected`: several reads in a row failed; the page keeps trying.
 */
export type LiveState = "connecting" | "live" | "stale" | "disconnected";

export interface LiveView {
  readonly state: LiveState;
  readonly tone: "green" | "orange" | "red" | "neutral";
  /** The word for the badge. */
  readonly word: string;
  /** What it means, in a sentence or two. */
  readonly text: string;
}

/** What the poller knows about its own reads (`Polled` of `hooks.ts`). */
export interface ReadState {
  readonly updatedAt: number | undefined;
  readonly failures: number;
  readonly reading: boolean;
  readonly nextAt: number | undefined;
  readonly errorCode: string | undefined;
}

/** Reads in a row that must fail before the view says it is disconnected. */
export const DISCONNECTED_AFTER_FAILURES = 2;

/** A view is stale once its last good read is older than two intervals and two seconds. */
export const staleAfterMs = (intervalMs: number): number => 2 * intervalMs + 2000;

/**
 * What a poller read, for a glance that shows no age beside it: `undefined`
 * once the last read failed, or once the last good one is stale. A page that
 * slept for hours shows what it read before that until its reads are answered,
 * which on a dead connection takes as long as their time limit.
 */
export const currentOf = <A>(
  read: {
    readonly data: A | undefined;
    readonly error: unknown;
    readonly updatedAt: number | undefined;
  },
  intervalMs: number,
  now: number,
): A | undefined =>
  read.error !== undefined ||
  read.updatedAt === undefined ||
  now - read.updatedAt > staleAfterMs(intervalMs)
    ? undefined
    : read.data;

/** When the poller tries again, as a sentence; empty when no read is planned. */
export const retryText = (read: Pick<ReadState, "reading" | "nextAt">, now: number): string => {
  if (read.reading) return "Reading again now.";
  if (read.nextAt === undefined) return "";
  const wait = read.nextAt - now;
  return wait <= 500 ? "Trying again now." : `Trying again in ${duration(wait)}.`;
};

export const liveView = (read: ReadState, intervalMs: number, now: number): LiveView => {
  const again = retryText(read, now);
  if (read.updatedAt === undefined) {
    return read.failures === 0
      ? { state: "connecting", tone: "neutral", word: "CONNECTING", text: "Reading the session." }
      : {
          state: "disconnected",
          tone: "red",
          word: "DISCONNECTED",
          text: `No read has succeeded yet (${read.errorCode ?? "no answer"}). ${again}`.trim(),
        };
  }
  const age = Math.max(0, now - read.updatedAt);
  const since = `${duration(age)} ago, at ${clock(read.updatedAt)}`;
  if (read.failures >= DISCONNECTED_AFTER_FAILURES) {
    return {
      state: "disconnected",
      tone: "red",
      word: "DISCONNECTED",
      text: `The last ${read.failures} reads failed (${read.errorCode ?? "no answer"}). This is the read from ${since}; anything later is not shown. ${again}`.trim(),
    };
  }
  if (read.failures > 0 || age > staleAfterMs(intervalMs)) {
    return {
      state: "stale",
      tone: "orange",
      word: "STALE",
      text: `${read.failures > 0 ? `A read failed (${read.errorCode ?? "no answer"})` : "A read is taking long"}. This is the read from ${since}; anything later is not shown. ${again}`.trim(),
    };
  }
  return {
    state: "live",
    tone: "green",
    word: "LIVE",
    text: `Read ${duration(age)} ago; read again every ${duration(intervalMs)}.`,
  };
};
