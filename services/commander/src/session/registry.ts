import type { AiGrant, SessionList, SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer } from "effect";

import { CommanderConfig } from "../config";
import { Time } from "../services";
import { grantCanPay } from "./model";
import { RegistryRepository } from "./registry-repository";
import type { StorageError } from "./session-repository";

/**
 * `listSessions` returns every connected session, then this many of the
 * others, each kind newest first: a session that plays is never left out,
 * however many others there are.
 */
export const REGISTRY_LIMIT = 200;
/** A row is dropped after this long without a change: 60 days. */
export const REGISTRY_DEAD_MS = 60 * 86_400_000;
/** The row of a session that never sent a tick has nothing to show: a day. */
export const REGISTRY_UNUSED_MS = 86_400_000;
/** How often the old rows are looked for: an hour, and at the object's first call. */
const PRUNE_EVERY_MS = 3_600_000;

/** A session "Stop all AI" asks, and the grant its row shows. */
export interface GrantHolder {
  readonly session_id: string;
  readonly faction: string;
  readonly grant: AiGrant | null;
}

export interface RegistryShape {
  readonly upsert: (summary: SessionSummary) => Effect.Effect<void, StorageError>;
  readonly list: Effect.Effect<SessionList, StorageError>;
  /**
   * The sessions that may have a grant a model can still be called under. A
   * session publishes its row after it has changed, so a connected one is
   * among them whatever its row says.
   */
  readonly grantHolders: Effect.Effect<ReadonlyArray<GrantHolder>, StorageError>;
  /** Takes a session's row off the list; answers whether there was one. */
  readonly remove: (address: {
    readonly session_id: string;
    readonly faction: string;
  }) => Effect.Effect<boolean, StorageError>;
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
    let prunedAt: number | null = null;
    /** Before a publish and before a list, so old rows go whether a game plays or not. */
    const pruned = (now: number) =>
      Effect.gen(function* () {
        if (prunedAt !== null && now - prunedAt < PRUNE_EVERY_MS) return;
        yield* repo.prune(now - REGISTRY_DEAD_MS, now - REGISTRY_UNUSED_MS);
        prunedAt = now;
      });
    return {
      upsert: (summary) =>
        Effect.gen(function* () {
          const now = yield* time.now;
          yield* pruned(now);
          yield* repo.upsert(summary, now);
        }),
      grantHolders: Effect.gen(function* () {
        const now = yield* time.now;
        const rows = yield* repo.listGrants;
        return rows
          .filter(
            ({ connected, grant, mission_ended }) =>
              connected || grant === null || grantCanPay(grant, mission_ended, now),
          )
          .map(({ session_id, faction, grant }) => ({ session_id, faction, grant }));
      }),
      remove: (address) => repo.remove(address.session_id, address.faction),
      list: Effect.gen(function* () {
        const now = yield* time.now;
        yield* pruned(now);
        const entries = yield* repo.list(REGISTRY_LIMIT, now - settings.connectionTimeoutMs);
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
