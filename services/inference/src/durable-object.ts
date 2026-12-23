import { readRevision } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer } from "effect";

import { configProviderFromEnv, InferenceConfigLive } from "./config";
import { DetachedCalls } from "./detached-calls";
import { makeWebHandler } from "./http";
import { inferenceLayer } from "./layers";
import { SqlClient, type SqlRow, type SqlValue } from "./sql";
import { AiBinding, type WorkersAi, WorkersAiBackendLive } from "./workers-ai-backend";

/** The parts of the Durable Object runtime this class touches. */
interface SqlStorageLike {
  readonly exec: (
    query: string,
    ...bindings: ReadonlyArray<SqlValue>
  ) => { readonly toArray: () => Array<Record<string, unknown>> };
}
interface DurableObjectStateLike {
  readonly storage: {
    readonly sql: SqlStorageLike;
    readonly setAlarm: (scheduledTimeMs: number) => Promise<void>;
  };
}

export interface InferenceEnv {
  readonly AI: WorkersAi;
  readonly INFERENCE_STORE: {
    readonly idFromName: (name: string) => unknown;
    readonly get: (id: unknown) => { readonly fetch: (request: Request) => Promise<Response> };
  };
}

/**
 * The one instance that serves the contract. It owns the SQLite storage for
 * the tier mapping, idempotency records and usage, so every request sees the
 * same spend and the same stored results. Model calls are I/O, so requests
 * still overlap inside it. Every model call, Jev or Anthropic, is started from
 * the alarm (see `DetachedCalls`); nothing else uses the alarm.
 */
export class InferenceStore {
  readonly #handler: (request: Request) => Promise<Response>;
  readonly #detached: DetachedCalls;

  constructor(state: DurableObjectStateLike, env: InferenceEnv) {
    const sql = Layer.succeed(SqlClient, {
      exec: <Row extends SqlRow>(query: string, ...bindings: ReadonlyArray<SqlValue>) =>
        state.storage.sql.exec(query, ...bindings).toArray() as Array<Row>,
    });
    const run = env.AI.run.bind(env.AI);
    const detached = new DetachedCalls(() => state.storage.setAlarm(Date.now()));
    this.#detached = detached;
    const backend = WorkersAiBackendLive.pipe(
      Layer.provide(
        Layer.succeed(AiBinding, {
          // The binding gets its own options only: the others are ours.
          runDetached: (model, inputs, { gateway, signal, startWithinMs, started }) =>
            detached.run(
              () => {
                started?.();
                return run(model, inputs, { gateway, signal });
              },
              signal,
              startWithinMs,
            ),
        }),
      ),
      Layer.provide(InferenceConfigLive),
    );
    const variables = configProviderFromEnv(env);
    const service = inferenceLayer(backend, sql).pipe(
      Layer.provide(ConfigProvider.layer(variables)),
      // A bad variable or a failed table creation is a deployment defect.
      Layer.orDie,
    );
    const { handler } = makeWebHandler(
      service,
      // Which commit this Worker was deployed from, from the deploy task's variables.
      Effect.provideService(readRevision, ConfigProvider.ConfigProvider, variables),
    );
    this.#handler = (request) => handler(request);
  }

  fetch(request: Request): Promise<Response> {
    return this.#handler(request);
  }

  /**
   * Any alarm starts every waiting call. It must not throw: the runtime would
   * retry it with a growing delay while the calls it was for are already gone.
   */
  alarm(): void {
    try {
      this.#detached.startWaiting();
    } catch {
      // `startWaiting` fails each call on its own; there is nothing left to do.
    }
  }
}
