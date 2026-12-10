import type { ProviderObservation, ProviderOutcome } from "@stavka/inference-api";
import { Context, Effect, Layer } from "effect";

import { type RepositoryError, repositoryEffect, SqlClient } from "./sql";

/** One call or probe that was sent to a provider, and how it ended. */
export interface ObservedCall {
  readonly provider: string;
  readonly outcome: ProviderOutcome;
  readonly observed_at_ms: number;
  readonly source: "call" | "probe";
  readonly model: string;
  readonly message: string;
}

export interface DetachedCallCounts {
  readonly not_started: number;
  readonly last_not_started_at_ms: number | null;
}

export interface ObservationRepositoryShape {
  /** Replaces the provider's last observation; an `ok` also moves `last_ok_at_ms`. */
  readonly observe: (call: ObservedCall) => Effect.Effect<void, RepositoryError>;
  /** The last observation of every provider that has been called, by provider. */
  readonly providers: Effect.Effect<ReadonlyArray<ProviderObservation>, RepositoryError>;
  /** Counts one call the service's timer did not start. */
  readonly countNotStarted: (atMs: number) => Effect.Effect<void, RepositoryError>;
  readonly detachedCalls: Effect.Effect<DetachedCallCounts, RepositoryError>;
}

export class ObservationRepository extends Context.Service<
  ObservationRepository,
  ObservationRepositoryShape
>()("stavka/inference/ObservationRepository") {}

interface ObservationRow extends Record<string, string | number | null> {
  readonly provider: string;
  readonly outcome: string;
  readonly observed_at_ms: number;
  readonly source: string;
  readonly model: string;
  readonly message: string;
  readonly last_ok_at_ms: number | null;
}

interface CounterRow extends Record<string, string | number | null> {
  readonly count: number;
  readonly last_at_ms: number | null;
}

const OUTCOMES: ReadonlyArray<ProviderOutcome> = [
  "ok",
  "unauthenticated",
  "limited",
  "region_refused",
  "failed",
];
const NOT_STARTED = "detached_not_started";

/**
 * What the service has seen of its providers, next to the mapping and usage
 * in the same storage. Both tables are new and created empty: a Durable
 * Object that already holds a mapping and usage keeps them untouched.
 */
export const ObservationRepositoryLive = Layer.effect(
  ObservationRepository,
  Effect.gen(function* () {
    const sql = yield* SqlClient;

    yield* repositoryEffect("observations.initialize", () => {
      sql.exec(`CREATE TABLE IF NOT EXISTS provider_observation (
        provider TEXT PRIMARY KEY,
        outcome TEXT NOT NULL,
        observed_at_ms INTEGER NOT NULL,
        source TEXT NOT NULL,
        model TEXT NOT NULL,
        message TEXT NOT NULL,
        last_ok_at_ms INTEGER
      )`);
      sql.exec(`CREATE TABLE IF NOT EXISTS service_counter (
        name TEXT PRIMARY KEY,
        count INTEGER NOT NULL,
        last_at_ms INTEGER
      )`);
    });

    return {
      observe: (call) =>
        repositoryEffect("observations.observe", () => {
          sql.exec(
            `INSERT INTO provider_observation
               (provider, outcome, observed_at_ms, source, model, message, last_ok_at_ms)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(provider) DO UPDATE SET
               outcome = excluded.outcome,
               observed_at_ms = excluded.observed_at_ms,
               source = excluded.source,
               model = excluded.model,
               message = excluded.message,
               last_ok_at_ms = COALESCE(excluded.last_ok_at_ms, last_ok_at_ms)`,
            call.provider,
            call.outcome,
            call.observed_at_ms,
            call.source,
            call.model,
            call.message,
            call.outcome === "ok" ? call.observed_at_ms : null,
          );
        }),
      providers: repositoryEffect("observations.providers", () =>
        sql
          .exec<ObservationRow>(
            `SELECT provider, outcome, observed_at_ms, source, model, message, last_ok_at_ms
             FROM provider_observation ORDER BY provider`,
          )
          .map(
            (row): ProviderObservation => ({
              provider: row.provider,
              // A value this version does not know reads as a failure, not a crash.
              outcome: OUTCOMES.find((outcome) => outcome === row.outcome) ?? "failed",
              observed_at_ms: row.observed_at_ms,
              source: row.source === "probe" ? "probe" : "call",
              model: row.model,
              message: row.message,
              last_ok_at_ms: row.last_ok_at_ms,
            }),
          ),
      ),
      countNotStarted: (atMs) =>
        repositoryEffect("observations.countNotStarted", () => {
          sql.exec(
            `INSERT INTO service_counter (name, count, last_at_ms) VALUES (?, 1, ?)
             ON CONFLICT(name) DO UPDATE SET
               count = count + 1,
               last_at_ms = excluded.last_at_ms`,
            NOT_STARTED,
            atMs,
          );
        }),
      detachedCalls: repositoryEffect("observations.detachedCalls", (): DetachedCallCounts => {
        const row = sql.exec<CounterRow>(
          `SELECT count, last_at_ms FROM service_counter WHERE name = ?`,
          NOT_STARTED,
        )[0];
        return { not_started: row?.count ?? 0, last_not_started_at_ms: row?.last_at_ms ?? null };
      }),
    };
  }),
);
