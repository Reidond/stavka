import type { ReceiptEntry } from "@stavka/commander-api";
import type { Effect } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";

import { BROKEN, type Failure, type OperatorClient, request, TIMED_OUT } from "./client";
import { serverNow, serverTime } from "./format";
import { DEPLOYMENT_DOWN } from "./outage-view";

export interface PollOptions {
  /**
   * How long one read may take. Past it the read is cancelled, its fetch
   * aborted, and it counts as failed. Default 30 s, above the app's own
   * longest wait for a read (15 s for the host agent).
   */
  readonly timeoutMs?: number;
  /** The longest pause between two attempts after failures. Default 30 s. */
  readonly maxBackoffMs?: number;
}

export interface Polled<A> {
  readonly data: A | undefined;
  readonly error: Failure | undefined;
  readonly loading: boolean;
  /** When the last read that succeeded was answered. */
  readonly updatedAt: number | undefined;
  /** Reads in a row that failed, since the last one that succeeded. */
  readonly failures: number;
  /** Whether a read is on the wire now. */
  readonly reading: boolean;
  /** When the next read starts, while none is on the wire; `undefined` when none is planned. */
  readonly nextAt: number | undefined;
  /** Read now: a read still on the wire is cancelled and the pause after failures is dropped. */
  readonly refresh: () => void;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_BACKOFF_MS = 30_000;
/** How often the poller looks at its own clock: the bound on a lost or throttled timer. */
const HEARTBEAT_MS = 1000;
/** A read this much past its own timeout has lost its answer (a frozen page): start another. */
const STUCK_MARGIN_MS = 2000;
/** On a resync, a read on the wire for less than this is left to finish. */
const FRESH_READ_MS = 1500;

/**
 * The pause before the next attempt after `failures` reads in a row failed:
 * 1 s, 2 s, 4 s and so on up to `maxMs`, less up to a fifth at random so that
 * pages opened together do not retry together.
 */
export const backoffMs = (failures: number, maxMs: number, random = Math.random()): number => {
  const full = Math.min(maxMs, 1000 * 2 ** Math.max(0, failures - 1));
  return Math.round(full * (1 - 0.2 * random));
};

interface View<A> {
  readonly key: string;
  readonly data: A | undefined;
  readonly error: Failure | undefined;
  readonly updatedAt: number | undefined;
  readonly failures: number;
  readonly reading: boolean;
  readonly nextAt: number | undefined;
}

const empty = <A>(key: string): View<A> => ({
  key,
  data: undefined,
  error: undefined,
  updatedAt: undefined,
  failures: 0,
  reading: false,
  nextAt: undefined,
});

/**
 * Load a value and keep it fresh. `key` identifies what is being read:
 * changing it discards the old value.
 *
 * With an interval, the next read starts that long after the last one
 * succeeded, and only while the page is visible. Nothing can stop the loop
 * for good: every read has a timeout, after which its fetch is aborted; a
 * failed read is tried again after a pause that doubles up to `maxBackoffMs`;
 * a heartbeat every second starts a read whose timer a background tab lost,
 * and replaces a read that outlived its timeout without an answer. When the
 * page is shown again, comes back online or is restored from the back-forward
 * cache, and the last good read is older than the interval, a full read
 * starts at once, whatever the pause said. Without an interval the value is
 * read until a read succeeds, in the same way, and then not again.
 */
export function usePolled<A>(
  key: string,
  load: (api: OperatorClient) => Effect.Effect<A, unknown>,
  intervalMs?: number,
  options: PollOptions = {},
): Polled<A> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const [view, setView] = useState<View<A>>(() => empty(key));
  const [generation, setGeneration] = useState(0);
  const loader = useRef(load);
  loader.current = load;
  /** What the loop knows across a refresh of the same key. */
  const memory = useRef({ key, updatedAt: undefined as number | undefined, failures: 0 });
  if (memory.current.key !== key) memory.current = { key, updatedAt: undefined, failures: 0 };

  useEffect(() => {
    const known = memory.current;
    let stopped = false;
    let running: { readonly controller: AbortController; readonly startedAt: number } | null = null;
    /** Read at once on start and on a refresh. */
    let nextAt: number | undefined = 0;

    const visible = () => document.visibilityState !== "hidden";

    const publish = (patch: Partial<View<A>>) =>
      setView((previous) => ({
        ...(previous.key === key ? previous : empty<A>(key)),
        ...patch,
        failures: known.failures,
        updatedAt: known.updatedAt,
      }));

    const start = () => {
      running?.controller.abort();
      const controller = new AbortController();
      const mine = { controller, startedAt: Date.now() };
      running = mine;
      nextAt = undefined;
      publish({ reading: true, nextAt: undefined });
      void request(loader.current, { timeoutMs, signal: controller.signal }).then((outcome) => {
        // A read that was replaced or cancelled reports nothing.
        if (stopped || running !== mine) return;
        running = null;
        const now = Date.now();
        if (outcome.ok) {
          known.failures = 0;
          known.updatedAt = now;
          nextAt = intervalMs === undefined ? undefined : now + intervalMs;
          publish({ data: outcome.value, error: undefined, reading: false, nextAt });
        } else {
          known.failures += 1;
          nextAt = now + backoffMs(known.failures, maxBackoffMs);
          publish({ error: outcome.error, reading: false, nextAt });
        }
      });
    };

    const beat = () => {
      if (stopped || !visible()) return;
      const now = Date.now();
      if (running !== null) {
        if (now - running.startedAt > timeoutMs + STUCK_MARGIN_MS) start();
        return;
      }
      if (nextAt !== undefined && now >= nextAt) start();
    };

    /**
     * The page may have missed updates while it was away: read now if the
     * view is behind. `replace`: a read on the wire since before the page went
     * away may hang on a connection that is gone, so it is replaced.
     */
    const resync = (replace: boolean) => {
      if (stopped || !visible()) return;
      // A value read once is not read again once a read has succeeded.
      if (intervalMs === undefined && known.updatedAt !== undefined) return;
      const now = Date.now();
      if (running !== null) {
        if (replace && now - running.startedAt > FRESH_READ_MS) start();
        return;
      }
      if (
        known.updatedAt === undefined ||
        (intervalMs !== undefined && now - known.updatedAt >= intervalMs)
      ) {
        start();
      }
    };
    const returned = () => resync(true);
    const focused = () => resync(false);

    const heartbeat = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", returned);
    window.addEventListener("pageshow", returned);
    window.addEventListener("online", returned);
    window.addEventListener("focus", focused);
    if (visible()) start();
    return () => {
      stopped = true;
      clearInterval(heartbeat);
      document.removeEventListener("visibilitychange", returned);
      window.removeEventListener("pageshow", returned);
      window.removeEventListener("online", returned);
      window.removeEventListener("focus", focused);
      running?.controller.abort();
    };
  }, [key, intervalMs, timeoutMs, maxBackoffMs, generation]);

  const current = view.key === key;
  return {
    data: current ? view.data : undefined,
    error: current ? view.error : undefined,
    loading: !current || (view.data === undefined && view.error === undefined),
    updatedAt: current ? serverTime(view.updatedAt) : undefined,
    failures: current ? view.failures : 0,
    reading: current ? view.reading : false,
    nextAt: current ? serverTime(view.nextAt) : undefined,
    refresh: useCallback(() => {
      memory.current.failures = 0;
      setGeneration((value) => value + 1);
    }, []),
  };
}

/**
 * The rows of a page that is read once, each in its place and as the live read
 * last had it. The live list is bounded, so a row keeps what it was last seen
 * as when that list has gone on without it.
 */
export function useLatest<A>(
  rows: ReadonlyArray<A> | undefined,
  live: ReadonlyArray<A>,
  idOf: (row: A) => string,
): ReadonlyArray<A> | undefined {
  const seen = useRef({ rows, latest: rows });
  if (seen.current.rows !== rows) seen.current = { rows, latest: rows };
  if (seen.current.latest !== undefined) {
    const now = new Map(live.map((row) => [idOf(row), row]));
    seen.current.latest = seen.current.latest.map((row) => now.get(idOf(row)) ?? row);
  }
  return seen.current.latest;
}

/**
 * Reads an open page of the log again once more commands have changed between
 * two live reads than the live list holds, as when the tab comes back from the
 * background: what became of the page's rows meanwhile is in neither.
 */
export function useCaughtUp(live: ReadonlyArray<ReceiptEntry>, refresh: () => void): void {
  const newest = useRef<number | undefined>(undefined);
  useEffect(() => {
    const seen = newest.current;
    newest.current = live[0]?.updated_at_ms;
    const oldest = live.at(-1)?.updated_at_ms;
    if (seen !== undefined && oldest !== undefined && oldest > seen) refresh();
  }, [live, refresh]);
}

export interface Action<Input> {
  readonly run: (input: Input) => Promise<boolean>;
  readonly pending: boolean;
  readonly error: Failure | undefined;
  readonly clear: () => void;
}

/** A write without an answer may still have reached the server: nothing may call it failed. */
const UNANSWERED = "No answer: it is not known whether this was done";
const MAY_BE_MADE =
  "The change may still have been made: check what the page shows before repeating it.";
const writeFailure = (error: Failure): Failure =>
  error === TIMED_OUT
    ? { ...error, title: UNANSWERED, message: `No answer in time. ${MAY_BE_MADE}` }
    : error === BROKEN || error.code === DEPLOYMENT_DOWN
      ? { ...error, title: UNANSWERED, message: `${error.message} ${MAY_BE_MADE}` }
      : error;

/**
 * One write: tracks that it is running and keeps its failure for display. It
 * has the same time limit as a read, so a connection that died does not leave
 * its controls waiting for good; a write the server itself takes longer over
 * says so with `timeoutMs`.
 */
export function useAction<Input, A>(
  perform: (api: OperatorClient, input: Input) => Effect.Effect<A, unknown>,
  onDone?: (value: A) => void,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Action<Input> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure | undefined>(undefined);
  const latest = useRef({ perform, onDone });
  latest.current = { perform, onDone };
  const run = useCallback(
    async (input: Input) => {
      setPending(true);
      setError(undefined);
      const outcome = await request((api) => latest.current.perform(api, input), { timeoutMs });
      setPending(false);
      if (outcome.ok) latest.current.onDone?.(outcome.value);
      else setError(writeFailure(outcome.error));
      return outcome.ok;
    },
    [timeoutMs],
  );
  return { run, pending, error, clear: useCallback(() => setError(undefined), []) };
}

/** Re-render on a fixed beat, so relative times ("12 s ago") stay true between reads. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => serverNow());
  useEffect(() => {
    const timer = setInterval(() => setNow(serverNow()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
