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

/** What a daily cap bounds: the calls of one tier, or all probes. */
export type Capped = Tier | "probes";

/** A call about to be made, with the most it can cost. */
export interface OpenCall {
  readonly day: string;
  readonly capped: Capped;
  readonly model: string;
  readonly ceiling_nano_usd: number;
}

export interface UsageRepositoryShape {
  readonly add: (delta: UsageDelta) => Effect.Effect<void, RepositoryError>;
  /**
   * Holds the most a call can cost until it is released, unless the day's spend
   * and what is held for other calls reach the cap: `held` is then `null`. What
   * is still held when the object starts belongs to calls that were open when
   * it stopped, and is added to the usage as what they cost.
   */
  readonly hold: (
    call: OpenCall,
    capNanoUsd: number,
  ) => Effect.Effect<
    { readonly held: number | null; readonly spent_nano_usd: number },
    RepositoryError
  >;
  /**
   * The call ended and what it cost was not learned: it was added to the usage
   * at this much, and `lost` counts it.
   */
  readonly lose: (held: number, spend_nano_usd: number) => Effect.Effect<void, RepositoryError>;
  /** The call ended; one that was lost stays recorded as such. */
  readonly release: (held: number) => Effect.Effect<void, RepositoryError>;
  /** Of the usage, the calls whose cost was not learned. */
  readonly lost: (range: {
    readonly from: string | undefined;
    readonly to: string | undefined;
  }) => Effect.Effect<{ readonly calls: number; readonly spend_nano_usd: number }, RepositoryError>;
  /** Rows ordered by day, tier and model. Either bound may be left open. */
  readonly report: (range: {
    readonly from: string | undefined;
    readonly to: string | undefined;
  }) => Effect.Effect<ReadonlyArray<UsageDelta>, RepositoryError>;
  readonly addProbe: (delta: ProbeUsageDelta) => Effect.Effect<void, RepositoryError>;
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
  readonly calls: number;
  readonly spend: number;
}

interface OpenCallRow extends Record<string, string | number | null> {
  readonly id: number;
  readonly day: string;
  readonly capped: string;
  readonly model: string;
  readonly ceiling_nano_usd: number;
}

export const UsageRepositoryLive = Layer.effect(
  UsageRepository,
  Effect.gen(function* () {
    const sql = yield* SqlClient;

    const add = (delta: UsageDelta): void => {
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
    };
    const addProbe = (delta: ProbeUsageDelta): void => {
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
    };
    const total = (query: string, ...bindings: ReadonlyArray<string>): number =>
      sql.exec<SpendRow>(query, ...bindings)[0]?.spend ?? 0;
    /** A tier's spend on one UTC day over every model it was mapped to, or that of all probes. */
    const spend = (day: string, capped: Capped): number =>
      capped === "probes"
        ? total(
            `SELECT COALESCE(SUM(spend_nano_usd), 0) AS spend FROM probe_usage_daily WHERE day = ?`,
            day,
          )
        : total(
            `SELECT COALESCE(SUM(spend_nano_usd), 0) AS spend FROM usage_daily
             WHERE day = ? AND tier = ?`,
            day,
            capped,
          );
    const openCeilings = (day: string, capped: Capped): number =>
      total(
        `SELECT COALESCE(SUM(ceiling_nano_usd), 0) AS spend FROM open_call
         WHERE lost = 0 AND day = ? AND capped = ?`,
        day,
        capped,
      );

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
      sql.exec(`CREATE TABLE IF NOT EXISTS open_call (
        id INTEGER PRIMARY KEY,
        day TEXT NOT NULL,
        capped TEXT NOT NULL,
        model TEXT NOT NULL,
        ceiling_nano_usd INTEGER NOT NULL,
        lost INTEGER NOT NULL
      )`);
      // Nobody waits for the calls that were open when the object stopped. What
      // they cost is not known, so they count as the most it can be.
      const left = sql.exec<OpenCallRow>(
        `UPDATE open_call SET lost = 1 WHERE lost = 0 RETURNING *`,
      );
      for (const { day, capped, model, ceiling_nano_usd } of left) {
        const usage = {
          day,
          model,
          calls: 1,
          input_tokens: 0,
          output_tokens: 0,
          spend_nano_usd: ceiling_nano_usd,
        };
        if (capped === "probes") addProbe(usage);
        else add({ ...usage, tier: capped as Tier });
      }
    });

    return {
      add: (delta) => repositoryEffect("usage.add", () => add(delta)),
      hold: ({ day, capped, model, ceiling_nano_usd }, capNanoUsd) =>
        repositoryEffect("usage.hold", () => {
          const spent_nano_usd = spend(day, capped);
          if (spent_nano_usd + openCeilings(day, capped) >= capNanoUsd) {
            return { held: null, spent_nano_usd };
          }
          const row = sql.exec<OpenCallRow>(
            `INSERT INTO open_call (day, capped, model, ceiling_nano_usd, lost)
             VALUES (?, ?, ?, ?, 0) RETURNING *`,
            day,
            capped,
            model,
            ceiling_nano_usd,
          )[0];
          return { held: row?.id ?? null, spent_nano_usd };
        }),
      lose: (held, spend_nano_usd) =>
        repositoryEffect("usage.lose", () => {
          sql.exec(
            `UPDATE open_call SET lost = 1, ceiling_nano_usd = ? WHERE id = ?`,
            spend_nano_usd,
            held,
          );
        }),
      release: (held) =>
        repositoryEffect("usage.release", () => {
          sql.exec(`DELETE FROM open_call WHERE id = ? AND lost = 0`, held);
        }),
      lost: ({ from, to }) =>
        repositoryEffect("usage.lost", () => {
          const row = sql.exec<SpendRow>(
            `SELECT COUNT(*) AS calls, COALESCE(SUM(ceiling_nano_usd), 0) AS spend FROM open_call
             WHERE lost = 1 AND (? IS NULL OR day >= ?) AND (? IS NULL OR day <= ?)`,
            from ?? null,
            from ?? null,
            to ?? null,
            to ?? null,
          )[0];
          return { calls: row?.calls ?? 0, spend_nano_usd: row?.spend ?? 0 };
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
      addProbe: (delta) => repositoryEffect("usage.addProbe", () => addProbe(delta)),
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
