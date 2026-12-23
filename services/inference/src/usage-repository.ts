import type { Tier } from "@stavka/inference-api";
import { Context, Effect, Layer } from "effect";

import { type RepositoryError, repositoryEffect, SqlClient } from "./sql";

/** Spend is kept in whole nano-dollars so sums stay exact. */
export const NANO_USD = 1_000_000_000;

export interface UsageDelta {
  readonly day: string;
  readonly tier: Tier;
  readonly model: string;
  readonly calls: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly spend_nano_usd: number;
}

/** What probes used. A probe is of a model, not of a tier. */
export type ProbeUsageDelta = Omit<UsageDelta, "tier">;

export interface UsageRepositoryShape {
  readonly add: (delta: UsageDelta) => Effect.Effect<void, RepositoryError>;
  /** Spend of one tier on one UTC day, over every model it was mapped to. */
  readonly spendNanoUsd: (tier: Tier, day: string) => Effect.Effect<number, RepositoryError>;
  /** Rows ordered by day, tier and model. Either bound may be left open. */
  readonly report: (range: {
    readonly from: string | undefined;
    readonly to: string | undefined;
  }) => Effect.Effect<ReadonlyArray<UsageDelta>, RepositoryError>;
  readonly addProbe: (delta: ProbeUsageDelta) => Effect.Effect<void, RepositoryError>;
  /** Spend of every probe on one UTC day. */
  readonly probeSpendNanoUsd: (day: string) => Effect.Effect<number, RepositoryError>;
  /** Rows ordered by day and model. Either bound may be left open. */
  readonly reportProbes: (range: {
    readonly from: string | undefined;
    readonly to: string | undefined;
  }) => Effect.Effect<ReadonlyArray<ProbeUsageDelta>, RepositoryError>;
}

export class UsageRepository extends Context.Service<UsageRepository, UsageRepositoryShape>()(
  "stavka/inference/UsageRepository",
) {}

interface ProbeUsageRow extends Record<string, string | number | null> {
  readonly day: string;
  readonly model: string;
  readonly calls: number;
  readonly input_tokens: number;
  readonly output_tokens: number;
  readonly spend_nano_usd: number;
}

interface UsageRow extends ProbeUsageRow {
  readonly tier: string;
}

interface SpendRow extends Record<string, string | number | null> {
  readonly spend: number;
}

export const UsageRepositoryLive = Layer.effect(
  UsageRepository,
  Effect.gen(function* () {
    const sql = yield* SqlClient;

    yield* repositoryEffect("usage.initialize", () => {
      sql.exec(`CREATE TABLE IF NOT EXISTS usage_daily (
        day TEXT NOT NULL,
        tier TEXT NOT NULL,
        model TEXT NOT NULL,
        calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        spend_nano_usd INTEGER NOT NULL,
        PRIMARY KEY (day, tier, model)
      )`);
      // Its own table: a version from before it reads every row of `usage_daily`
      // as a tier's.
      sql.exec(`CREATE TABLE IF NOT EXISTS probe_usage_daily (
        day TEXT NOT NULL,
        model TEXT NOT NULL,
        calls INTEGER NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        spend_nano_usd INTEGER NOT NULL,
        PRIMARY KEY (day, model)
      )`);
    });

    return {
      add: (delta) =>
        repositoryEffect("usage.add", () => {
          sql.exec(
            `INSERT INTO usage_daily
               (day, tier, model, calls, input_tokens, output_tokens, spend_nano_usd)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(day, tier, model) DO UPDATE SET
               calls = calls + excluded.calls,
               input_tokens = input_tokens + excluded.input_tokens,
               output_tokens = output_tokens + excluded.output_tokens,
               spend_nano_usd = spend_nano_usd + excluded.spend_nano_usd`,
            delta.day,
            delta.tier,
            delta.model,
            delta.calls,
            delta.input_tokens,
            delta.output_tokens,
            delta.spend_nano_usd,
          );
        }),
      spendNanoUsd: (tier, day) =>
        repositoryEffect("usage.spend", () => {
          const row = sql.exec<SpendRow>(
            `SELECT COALESCE(SUM(spend_nano_usd), 0) AS spend FROM usage_daily
             WHERE tier = ? AND day = ?`,
            tier,
            day,
          )[0];
          return row?.spend ?? 0;
        }),
      report: ({ from, to }) =>
        repositoryEffect("usage.report", () =>
          sql
            .exec<UsageRow>(
              `SELECT day, tier, model, calls, input_tokens, output_tokens, spend_nano_usd
               FROM usage_daily
               WHERE (? IS NULL OR day >= ?) AND (? IS NULL OR day <= ?)
               ORDER BY day, tier, model`,
              from ?? null,
              from ?? null,
              to ?? null,
              to ?? null,
            )
            .map((row) => ({ ...row, tier: row.tier as Tier })),
        ),
      addProbe: (delta) =>
        repositoryEffect("usage.addProbe", () => {
          sql.exec(
            `INSERT INTO probe_usage_daily
               (day, model, calls, input_tokens, output_tokens, spend_nano_usd)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(day, model) DO UPDATE SET
               calls = calls + excluded.calls,
               input_tokens = input_tokens + excluded.input_tokens,
               output_tokens = output_tokens + excluded.output_tokens,
               spend_nano_usd = spend_nano_usd + excluded.spend_nano_usd`,
            delta.day,
            delta.model,
            delta.calls,
            delta.input_tokens,
            delta.output_tokens,
            delta.spend_nano_usd,
          );
        }),
      probeSpendNanoUsd: (day) =>
        repositoryEffect("usage.probeSpend", () => {
          const row = sql.exec<SpendRow>(
            `SELECT COALESCE(SUM(spend_nano_usd), 0) AS spend FROM probe_usage_daily
             WHERE day = ?`,
            day,
          )[0];
          return row?.spend ?? 0;
        }),
      reportProbes: ({ from, to }) =>
        repositoryEffect("usage.reportProbes", () =>
          sql.exec<ProbeUsageRow>(
            `SELECT day, model, calls, input_tokens, output_tokens, spend_nano_usd
             FROM probe_usage_daily
             WHERE (? IS NULL OR day >= ?) AND (? IS NULL OR day <= ?)
             ORDER BY day, model`,
            from ?? null,
            from ?? null,
            to ?? null,
            to ?? null,
          ),
        ),
    };
  }),
);
