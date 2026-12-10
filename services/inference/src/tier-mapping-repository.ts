import { ProbeResult, type Tier, type TierSetting } from "@stavka/inference-api";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { type RepositoryError, repositoryEffect, SqlClient } from "./sql";

/** A tier the owner saved. It always carries the probe that allowed the save. */
export interface SavedTier extends TierSetting {
  readonly last_probe: ProbeResult;
}

export interface SavedMapping {
  readonly tiers: Readonly<Record<Tier, SavedTier | null>>;
  readonly updated_at_ms: number;
}

export interface TierMappingRepositoryShape {
  /** `None` until the owner saves a mapping for the first time. */
  readonly read: Effect.Effect<Option.Option<SavedMapping>, RepositoryError>;
  readonly replace: (mapping: SavedMapping) => Effect.Effect<void, RepositoryError>;
}

export class TierMappingRepository extends Context.Service<
  TierMappingRepository,
  TierMappingRepositoryShape
>()("stavka/inference/TierMappingRepository") {}

interface TierRow extends Record<string, string | number | null> {
  readonly tier: string;
  readonly model: string;
  readonly daily_spend_cap_usd: number;
  readonly last_probe_json: string;
}

interface MetaRow extends Record<string, string | number | null> {
  readonly updated_at_ms: number;
}

const TIERS = ["stavka/sergeant", "stavka/commander", "stavka/heavy"] as const;
const decodeProbe = Schema.decodeUnknownSync(ProbeResult);

export const TierMappingRepositoryLive = Layer.effect(
  TierMappingRepository,
  Effect.gen(function* () {
    const sql = yield* SqlClient;

    yield* repositoryEffect("tiers.initialize", () => {
      sql.exec(`CREATE TABLE IF NOT EXISTS tier_mapping (
        tier TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        daily_spend_cap_usd REAL NOT NULL,
        last_probe_json TEXT NOT NULL
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS tier_mapping_meta (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        updated_at_ms INTEGER NOT NULL
      )`);
    });

    const read = repositoryEffect("tiers.read", (): Option.Option<SavedMapping> => {
      const meta = sql.exec<MetaRow>(
        `SELECT updated_at_ms FROM tier_mapping_meta WHERE singleton = 1`,
      )[0];
      if (meta === undefined) return Option.none();
      const rows = sql.exec<TierRow>(
        `SELECT tier, model, daily_spend_cap_usd, last_probe_json FROM tier_mapping`,
      );
      const tiers: Record<Tier, SavedTier | null> = {
        "stavka/sergeant": null,
        "stavka/commander": null,
        "stavka/heavy": null,
      };
      for (const row of rows) {
        const tier = TIERS.find((candidate) => candidate === row.tier);
        if (tier === undefined) continue;
        tiers[tier] = {
          model: row.model,
          daily_spend_cap_usd: row.daily_spend_cap_usd,
          last_probe: decodeProbe(JSON.parse(row.last_probe_json)),
        };
      }
      return Option.some({ tiers, updated_at_ms: meta.updated_at_ms });
    });

    // One synchronous block: Durable Object storage commits the statements of
    // one event together, so a reader never sees a half-replaced mapping.
    const replace = (mapping: SavedMapping) =>
      repositoryEffect("tiers.replace", () => {
        sql.exec(`DELETE FROM tier_mapping`);
        for (const tier of TIERS) {
          const saved = mapping.tiers[tier];
          if (saved === null) continue;
          sql.exec(
            `INSERT INTO tier_mapping (tier, model, daily_spend_cap_usd, last_probe_json)
             VALUES (?, ?, ?, ?)`,
            tier,
            saved.model,
            saved.daily_spend_cap_usd,
            JSON.stringify(saved.last_probe),
          );
        }
        sql.exec(
          `INSERT INTO tier_mapping_meta (singleton, updated_at_ms) VALUES (1, ?)
           ON CONFLICT(singleton) DO UPDATE SET updated_at_ms = excluded.updated_at_ms`,
          mapping.updated_at_ms,
        );
      });

    return { read, replace };
  }),
);
