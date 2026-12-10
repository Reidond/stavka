import { Effect, Layer, ManagedRuntime } from "effect";

import { type Harness, makeHarness } from "../../eval/support/harness";
import { memorySql } from "../../eval/support/memory-sql";
import {
  type CallError,
  runCall,
  type SessionAddress,
  type SessionCall,
  Sessions,
} from "../../src/api/sessions";
import { CommanderConfigDefault } from "../../src/config";
import type { Inference } from "../../src/inference/inference";
import { Time } from "../../src/services";
import { Registry, RegistryLive } from "../../src/session/registry";
import { layerRegistryRepository } from "../../src/session/registry-repository";

/**
 * `Sessions` without Cloudflare: one engine per session and faction and one
 * registry, all in this process, as the Durable Objects hold them live.
 */
export const makeLocalSessions = async (inference: Layer.Layer<Inference>) => {
  const clock = { now: 1_800_000_000_000 };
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
  };
  return {
    clock,
    service,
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
