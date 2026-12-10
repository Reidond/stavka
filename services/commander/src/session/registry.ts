import type { SessionList, SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer } from "effect";

import { CommanderConfig } from "../config";
import { Time } from "../services";
import { RegistryRepository } from "./registry-repository";
import type { StorageError } from "./session-repository";

/** How many sessions `listSessions` returns, newest first. */
export const REGISTRY_LIMIT = 200;

export interface RegistryShape {
  readonly upsert: (summary: SessionSummary) => Effect.Effect<void, StorageError>;
  readonly list: Effect.Effect<SessionList, StorageError>;
}

/** The small index behind `listSessions`: one summary per session and faction. */
export class Registry extends Context.Service<Registry, RegistryShape>()(
  "@stavka/commander/Registry",
) {}

export const RegistryLive = Layer.effect(
  Registry,
  Effect.gen(function* () {
    const repo = yield* RegistryRepository;
    const time = yield* Time;
    const settings = yield* CommanderConfig;
    return {
      upsert: (summary) => Effect.flatMap(time.now, (now) => repo.upsert(summary, now)),
      list: Effect.gen(function* () {
        const now = yield* time.now;
        const entries = yield* repo.list(REGISTRY_LIMIT);
        return {
          sessions: entries.map(({ summary, updated_at_ms }) => ({
            ...summary,
            // A session that stopped ticking is not connected, whatever it last said.
            connected:
              summary.connected &&
              now - (summary.last_tick_at_ms ?? updated_at_ms) <= settings.connectionTimeoutMs,
          })),
        };
      }),
    };
  }),
);
