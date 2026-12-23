import { DurableObject } from "cloudflare:workers";
import { ConfigProvider, Effect, Exit, Layer, ManagedRuntime } from "effect";

import { publishToRegistry } from "../api/sessions-live";
import { runCall, type SessionCall } from "../api/sessions";
import { CommanderConfigLive } from "../config";
import { type Env, variablesOf } from "../env";
import { layerBinding } from "../inference/inference";
import { Alarm, Background, RegistrySink, TimeLive, Transaction } from "../services";
import { SessionEngine, SessionEngineLive } from "../session/engine";
import { layerSessionRepository } from "../session/session-repository";
import type { SqlValue } from "../storage/sql";

/**
 * One Commander session: a `session_id` and a `faction`. The class is only the
 * runtime adapter; everything it does is the `SessionEngine`.
 */
export class CommanderSession extends DurableObject<Env> {
  private readonly runtime: ManagedRuntime.ManagedRuntime<SessionEngine, unknown>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const dependencies = Layer.mergeAll(
      layerSessionRepository({
        run: (statement, ...bindings: ReadonlyArray<SqlValue>) =>
          ctx.storage.sql.exec(statement, ...bindings).toArray() as ReadonlyArray<
            Record<string, SqlValue>
          >,
      }),
      layerBinding(env.INFERENCE),
      TimeLive,
      Layer.succeed(Alarm, {
        set: (atMs) => Effect.promise(() => ctx.storage.setAlarm(atMs)),
      }),
      Layer.succeed(Transaction, {
        // The engine's awaits and Effect's own yields end the implicit
        // transaction of a request, so an operation needs an explicit one.
        run: (work) =>
          Effect.promise(() =>
            ctx.storage.transaction(async (transaction) => {
              const exit = await Effect.runPromiseExit(work);
              if (Exit.isFailure(exit)) transaction.rollback();
              return exit;
            }),
          ).pipe(Effect.flatten),
      }),
      Layer.succeed(Background, {
        // The object stays alive while this work has I/O pending.
        run: (work) => Effect.sync(() => ctx.waitUntil(Effect.runPromise(work))),
      }),
      Layer.succeed(RegistrySink, {
        publish: (summary) =>
          publishToRegistry(env, summary).pipe(
            Effect.catch((error) => Effect.logWarning("registry publish failed", error)),
            Effect.asVoid,
          ),
      }),
      CommanderConfigLive.pipe(
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(variablesOf(env)))),
      ),
    );
    this.runtime = ManagedRuntime.make(SessionEngineLive.pipe(Layer.provide(dependencies)));
  }

  /** One call from the Worker, as JSON; the reply is a `CallResult` as JSON. */
  invoke(call: string): Promise<string> {
    return this.runtime.runPromise(
      Effect.gen(function* () {
        const engine = yield* SessionEngine;
        return JSON.stringify(yield* runCall(engine, JSON.parse(call) as SessionCall));
      }),
    );
  }

  override alarm(): Promise<void> {
    // A failure here rejects, and the platform retries the alarm.
    return this.runtime.runPromise(
      Effect.gen(function* () {
        const engine = yield* SessionEngine;
        yield* engine.alarm;
      }),
    );
  }
}
