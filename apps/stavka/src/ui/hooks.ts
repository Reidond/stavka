import type { Effect } from "effect";
import { useCallback, useEffect, useRef, useState } from "react";

import { type Failure, type OperatorClient, request } from "./client";

export interface Polled<A> {
  readonly data: A | undefined;
  readonly error: Failure | undefined;
  readonly loading: boolean;
  readonly updatedAt: number | undefined;
  readonly refresh: () => void;
}

/**
 * Load a value and keep it fresh. With an interval, the next read is scheduled
 * after the previous one finishes and only while the tab is visible. `key`
 * identifies what is being read: changing it discards the old value.
 */
export function usePolled<A>(
  key: string,
  load: (api: OperatorClient) => Effect.Effect<A, unknown>,
  intervalMs?: number,
): Polled<A> {
  const [state, setState] = useState<{
    readonly key: string;
    readonly data: A | undefined;
    readonly error: Failure | undefined;
    readonly updatedAt: number | undefined;
  }>({ key, data: undefined, error: undefined, updatedAt: undefined });
  const [generation, setGeneration] = useState(0);
  const loader = useRef(load);
  loader.current = load;

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (intervalMs !== undefined && !cancelled) timer = setTimeout(tick, intervalMs);
    };
    const tick = () => {
      if (document.visibilityState === "hidden") return schedule();
      void request(loader.current).then((outcome) => {
        if (cancelled) return;
        setState((previous) =>
          outcome.ok
            ? { key, data: outcome.value, error: undefined, updatedAt: Date.now() }
            : {
                key,
                data: previous.key === key ? previous.data : undefined,
                error: outcome.error,
                updatedAt: previous.key === key ? previous.updatedAt : undefined,
              },
        );
        schedule();
      });
    };
    tick();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [key, intervalMs, generation]);

  const current = state.key === key;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !current || (state.data === undefined && state.error === undefined),
    updatedAt: current ? state.updatedAt : undefined,
    refresh: useCallback(() => setGeneration((value) => value + 1), []),
  };
}

export interface Action<Input> {
  readonly run: (input: Input) => Promise<boolean>;
  readonly pending: boolean;
  readonly error: Failure | undefined;
  readonly clear: () => void;
}

/** One write: tracks that it is running and keeps its failure for display. */
export function useAction<Input, A>(
  perform: (api: OperatorClient, input: Input) => Effect.Effect<A, unknown>,
  onDone?: (value: A) => void,
): Action<Input> {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Failure | undefined>(undefined);
  const latest = useRef({ perform, onDone });
  latest.current = { perform, onDone };
  const run = useCallback(async (input: Input) => {
    setPending(true);
    setError(undefined);
    const outcome = await request((api) => latest.current.perform(api, input));
    setPending(false);
    if (outcome.ok) latest.current.onDone?.(outcome.value);
    else setError(outcome.error);
    return outcome.ok;
  }, []);
  return { run, pending, error, clear: useCallback(() => setError(undefined), []) };
}

/** Re-render on a fixed beat, so relative times ("12 s ago") stay true between reads. */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
