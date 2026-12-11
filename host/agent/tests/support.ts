import { Clock, Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { Store, StoreLive, type StoreShape } from "../src/store";

/**
 * What a test waits on instead of the wall clock. The agent finishes installs
 * and checks in fibers no request waits for; these tests learn that one has
 * reached a point from the event it emits there, never from a pause that was
 * probably long enough.
 */
export interface Signals {
  readonly emit: (name: string) => void;
  /** Where the log is now. Events before a mark are not seen by `after`. */
  readonly mark: () => number;
  /** Resolves once an event of that name exists at or after the mark. */
  readonly after: (mark: number, name: string) => Promise<void>;
  readonly seen: (name: string) => number;
}

export const makeSignals = (): Signals => {
  const events: Array<string> = [];
  const waiting: Array<{
    readonly mark: number;
    readonly name: string;
    readonly resolve: () => void;
  }> = [];
  return {
    emit: (name) => {
      events.push(name);
      for (let index = waiting.length - 1; index >= 0; index -= 1) {
        const entry = waiting[index];
        if (entry !== undefined && entry.name === name) {
          waiting.splice(index, 1);
          entry.resolve();
        }
      }
    },
    mark: () => events.length,
    after: (mark, name) =>
      events.indexOf(name, mark) >= 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiting.push({ mark, name, resolve })),
    seen: (name) => events.filter((event) => event === name).length,
  };
};

/** `sleep:<milliseconds>`: a fiber asked the clock to wake it that much later. */
export const sleepSignal = (duration: Duration.Input): string =>
  `sleep:${Duration.toMillis(Duration.fromInputUnsafe(duration))}`;

export interface ControlledClock {
  /** The clock the agent under test runs on. */
  readonly layer: Layer.Layer<never>;
  readonly now: () => number;
  /**
   * Move the time forward and wake every fiber whose sleep ends by then. Call
   * it only after the `sleepSignal` of the sleep it is meant to end: a sleep
   * that starts after the time has moved is counted from the new time.
   */
  readonly advance: (duration: Duration.Input) => Promise<void>;
}

/**
 * Effect's `TestClock`, starting at `startMs`, that announces every sleep. No
 * time passes for the agent unless a test advances it, so a poll interval, a
 * wait for the bridge and a check's time limit take no real time and end
 * exactly when the test says.
 */
export const makeClock = (signals: Signals, startMs: number): Promise<ControlledClock> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const clock = yield* TestClock.make();
      yield* clock.setTime(startMs);
      const observed = {
        ...clock,
        sleep: (duration: Duration.Duration) =>
          Effect.suspend(() => {
            signals.emit(sleepSignal(duration));
            return clock.sleep(duration);
          }),
      };
      return {
        layer: Layer.succeed(Clock.Clock, observed),
        now: () => clock.currentTimeMillisUnsafe(),
        advance: (duration: Duration.Input) => Effect.runPromise(clock.adjust(duration)),
      };
    }).pipe(Effect.scoped),
  );

/** `run:<run_id>:<status>` after a run is recorded, and `finished:<run_id>` after its last record. */
const runSignals = (signals: Signals, runId: string, status: string) => {
  signals.emit(`run:${runId}:${status}`);
  if (status !== "queued" && status !== "running") signals.emit(`finished:${runId}`);
};

/**
 * The real store, announcing the writes that end an operation: a check run
 * recorded, an install recorded (`install:<status>`), a lock released
 * (`released:<name>`). Each is emitted after the write is on disk.
 */
export const announcingStore = (signals: Signals) =>
  Layer.effect(
    Store,
    Effect.gen(function* () {
      const store = yield* Store;
      const announced: StoreShape = {
        ...store,
        saveRun: (run) =>
          Effect.tap(store.saveRun(run), () =>
            Effect.sync(() => runSignals(signals, run.run_id, run.status)),
          ),
        setInstall: (state) =>
          Effect.tap(store.setInstall(state), () =>
            Effect.sync(() => signals.emit(`install:${state.status}`)),
          ),
        releaseLock: (name) =>
          Effect.tap(store.releaseLock(name), () =>
            Effect.sync(() => signals.emit(`released:${name}`)),
          ),
      };
      return announced;
    }),
  ).pipe(Layer.provide(StoreLive));
