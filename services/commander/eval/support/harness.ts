import type { SessionSummary } from "@stavka/commander-api";
import { Effect, Layer, ManagedRuntime } from "effect";

import { type CommanderSettings, CommanderConfig, defaultSettings } from "../../src/config";
import type { Inference } from "../../src/inference/inference";
import {
  Alarm,
  Background,
  BackgroundInline,
  RegistrySink,
  Time,
  TransactionNone,
} from "../../src/services";
import {
  SessionEngine,
  SessionEngineLive,
  type SessionEngineShape,
} from "../../src/session/engine";
import { layerSessionRepository } from "../../src/session/session-repository";
import { memorySql } from "./memory-sql";

/** A session engine in this process: hand-driven clock, recorded alarms, inline background work. */
export interface Harness {
  readonly engine: SessionEngineShape;
  readonly clock: { now: number };
  /** Every time the engine set its alarm, in order. */
  readonly alarms: Array<number>;
  readonly published: Array<SessionSummary>;
  /** Background work started with `detach: true`; await it to let it finish. */
  readonly pending: Array<Promise<void>>;
  readonly dispose: () => Promise<void>;
}

export interface HarnessOptions {
  readonly inference: Layer.Layer<Inference>;
  readonly startMs?: number;
  readonly settings?: Partial<CommanderSettings>;
  readonly publish?: (summary: SessionSummary) => Effect.Effect<void>;
  /** Share one clock between several sessions. */
  readonly clock?: { now: number };
  /** Run background work as the Durable Object does: started, not awaited. */
  readonly detach?: boolean;
}

export const makeHarness = async (options: HarnessOptions): Promise<Harness> => {
  const clock = options.clock ?? { now: options.startMs ?? 1_800_000_000_000 };
  const pending: Array<Promise<void>> = [];
  const alarms: Array<number> = [];
  const published: Array<SessionSummary> = [];
  const dependencies = Layer.mergeAll(
    layerSessionRepository(memorySql()),
    options.inference,
    Layer.succeed(Time, { now: Effect.sync(() => clock.now) }),
    TransactionNone,
    Layer.succeed(Alarm, {
      set: (atMs) =>
        Effect.sync(() => {
          alarms.push(atMs);
        }),
    }),
    options.detach === true
      ? Layer.succeed(Background, {
          run: (work) =>
            Effect.sync(() => {
              pending.push(Effect.runPromise(work));
            }),
        })
      : BackgroundInline,
    Layer.succeed(RegistrySink, {
      publish: (summary) =>
        Effect.sync(() => {
          published.push(summary);
        }).pipe(Effect.andThen(options.publish?.(summary) ?? Effect.void)),
    }),
    Layer.succeed(CommanderConfig, { ...defaultSettings, ...options.settings }),
  );
  const runtime = ManagedRuntime.make(SessionEngineLive.pipe(Layer.provide(dependencies)));
  const engine = await runtime.runPromise(
    Effect.gen(function* () {
      return yield* SessionEngine;
    }),
  );
  return { engine, clock, alarms, published, pending, dispose: () => runtime.dispose() };
};
