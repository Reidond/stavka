import type { SessionSummary } from "@stavka/commander-api";
import { Context, Effect, Layer } from "effect";

/** Wall clock in epoch milliseconds. Tests and replay drive it by hand. */
export class Time extends Context.Service<Time, { readonly now: Effect.Effect<number> }>()(
  "@stavka/commander/Time",
) {}

export const TimeLive = Layer.succeed(Time, { now: Effect.sync(() => Date.now()) });

/** The Durable Object alarm. `set` replaces any alarm already scheduled. */
export class Alarm extends Context.Service<
  Alarm,
  { readonly set: (atMs: number) => Effect.Effect<void> }
>()("@stavka/commander/Alarm") {}

/**
 * Runs work that must not hold a request open: a model call started by an
 * alarm, a registry update after a tick. Live, it is a detached fiber kept
 * alive by the Durable Object; in tests and replay it runs inline.
 */
export class Background extends Context.Service<
  Background,
  { readonly run: (work: Effect.Effect<void>) => Effect.Effect<void> }
>()("@stavka/commander/Background") {}

export const BackgroundInline = Layer.succeed(Background, { run: (work) => work });

/**
 * One storage transaction around `work`: what it wrote, and the alarm it set,
 * are kept only if it succeeds. Its result and its failure are `work`'s own.
 * Live, it is the Durable Object's; in tests and replay nothing is undone.
 */
export class Transaction extends Context.Service<
  Transaction,
  { readonly run: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E> }
>()("@stavka/commander/Transaction") {}

export const TransactionNone = Layer.succeed(Transaction, { run: (work) => work });

/** Where a session publishes its summary so `listSessions` can find it. */
export class RegistrySink extends Context.Service<
  RegistrySink,
  { readonly publish: (summary: SessionSummary) => Effect.Effect<void> }
>()("@stavka/commander/RegistrySink") {}
