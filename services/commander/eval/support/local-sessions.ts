import { Effect, Layer, ManagedRuntime } from "effect";

import {
  type CallError,
  forgetting,
  runCall,
  type SessionAddress,
  type SessionCall,
  Sessions,
  stopping,
} from "../../src/api/sessions";
import { CommanderConfigDefault, type CommanderSettings } from "../../src/config";
import type { Inference } from "../../src/inference/inference";
import { Time } from "../../src/services";
import { Registry, RegistryLive } from "../../src/session/registry";
import { layerRegistryRepository } from "../../src/session/registry-repository";
import { type Harness, makeHarness } from "./harness";
import { memorySql } from "./memory-sql";

export interface LocalSessionsOptions {
  readonly startMs?: number;
  /** Overrides for every session, as Worker variables would set them. */
  readonly settings?: Partial<CommanderSettings>;
  /** Run background work as the Durable Objects do: started, not awaited. */
  readonly detach?: boolean;
}

/**
 * `Sessions` without Cloudflare: one engine per session and faction and one
 * registry, all in this process, as the Durable Objects hold them live.
 */
export const makeLocalSessions = async (
  inference: Layer.Layer<Inference>,
  options: LocalSessionsOptions = {},
) => {
  const clock = { now: options.startMs ?? 1_800_000_000_000 };
  const registryRuntime = ManagedRuntime.make(
    RegistryLive.pipe(
      Layer.provide(
        Layer.mergeAll(
          layerRegistryRepository(memorySql()),
          Layer.succeed(Time, { now: Effect.sync(() => clock.now) }),
          CommanderConfigDefault,
        ),
      ),
    ),
  );
  const registry = await registryRuntime.runPromise(
    Effect.gen(function* () {
      return yield* Registry;
    }),
  );
  const engines = new Map<string, Promise<Harness>>();
  const internal = (message: string): CallError => ({ code: "INTERNAL", message });
  const engineFor = (address: SessionAddress) => {
    const key = `${address.session_id}\n${address.faction}`;
    const existing = engines.get(key);
    if (existing !== undefined) return existing;
    const created = makeHarness({
      inference,
      clock,
      ...(options.settings === undefined ? {} : { settings: options.settings }),
      ...(options.detach === undefined ? {} : { detach: options.detach }),
      publish: (summary) => Effect.orDie(registry.upsert(summary)),
    });
    engines.set(key, created);
    return created;
  };
  const service: typeof Sessions.Service = {
    call: (address, call: SessionCall) =>
      Effect.promise(() => engineFor(address)).pipe(
        Effect.flatMap((harness) => runCall(harness.engine, call)),
        Effect.flatMap((result) =>
          result.ok ? Effect.succeed(result.value as never) : Effect.fail(result.error),
        ),
      ),
    list: registry.list.pipe(Effect.mapError(() => internal("the registry failed"))),
    stopAll: stopping(
      registry.grantHolders.pipe(Effect.mapError(() => internal("the registry failed"))),
      (address) => service.call(address, { op: "stopAi" }),
    ),
    forget: (address) =>
      forgetting(
        address,
        service.call(address, { op: "forgetSession" }),
        registry.remove(address).pipe(Effect.mapError(() => internal("the registry failed"))),
      ),
  };
  return {
    clock,
    service,
    /** The session's engine with the alarms it set, as its Durable Object would hold it. */
    harness: (address: SessionAddress) => engineFor(address),
    alarm: async (address: SessionAddress) => {
      const harness = await engineFor(address);
      await Effect.runPromise(harness.engine.alarm);
    },
    dispose: async () => {
      for (const harness of engines.values()) await (await harness).dispose();
      await registryRuntime.dispose();
    },
  };
};
