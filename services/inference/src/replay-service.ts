import type { ReplayCase, Tier } from "@stavka/inference-api";
import { TIER_OPERATION } from "@stavka/inference-api";
import { Clock, Effect, Layer } from "effect";

import { InferenceConfig, InferenceConfigLive } from "./config";
import { inferenceLayer } from "./layers";
import { memorySqlLayer } from "./node-sqlite";
import { replayBackendLayer } from "./replay-backend";
import {
  type SavedTier,
  TierMappingRepository,
  TierMappingRepositoryLive,
} from "./tier-mapping-repository";

const TIERS = ["stavka/sergeant", "stavka/commander", "stavka/heavy"] as const;

/**
 * The whole service for replay evaluation under Node: recordings instead of a
 * provider, in-memory SQLite, and the proposed tier mapping saved as if its
 * probes had passed (replay has no recording of a probe). Nothing in this
 * layer can reach a model.
 */
export const replayInferenceLayer = (cases: ReadonlyArray<ReplayCase>) => {
  const sql = memorySqlLayer();
  const seed = Layer.effectDiscard(
    Effect.gen(function* () {
      const config = yield* InferenceConfig;
      const repository = yield* TierMappingRepository;
      const now = yield* Clock.currentTimeMillis;
      const tiers: Record<Tier, SavedTier | null> = {
        "stavka/sergeant": null,
        "stavka/commander": null,
        "stavka/heavy": null,
      };
      for (const tier of TIERS) {
        const setting = config.proposedTiers[tier];
        if (setting === null) continue;
        tiers[tier] = {
          ...setting,
          last_probe: {
            status: "ok",
            operation: TIER_OPERATION[tier],
            model: setting.model,
            latency_ms: 0,
            probed_at_ms: now,
            message: "assumed for replay",
          },
        };
      }
      yield* repository.replace({ tiers, updated_at_ms: now });
    }),
  ).pipe(
    Layer.provide(TierMappingRepositoryLive.pipe(Layer.provide(sql))),
    Layer.provide(InferenceConfigLive),
  );
  return Layer.merge(inferenceLayer(replayBackendLayer(cases), sql), seed);
};
