import { DurableObject } from "cloudflare:workers";
import { Effect, Layer, ManagedRuntime } from "effect";

import type { RegistryCall } from "../api/sessions-live";
import { type CallResult, unknownOperation } from "../api/sessions";
import { CommanderConfigDefault } from "../config";
import type { Env } from "../env";
import { TimeLive } from "../services";
import { Registry, RegistryLive } from "../session/registry";
import { layerRegistryRepository } from "../session/registry-repository";
import type { SqlValue } from "../storage/sql";

/** The single object behind `listSessions`. */
export class CommanderRegistry extends DurableObject<Env> {
  private readonly runtime: ManagedRuntime.ManagedRuntime<Registry, unknown>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.runtime = ManagedRuntime.make(
      RegistryLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerRegistryRepository({
              run: (statement, ...bindings: ReadonlyArray<SqlValue>) =>
                ctx.storage.sql.exec(statement, ...bindings).toArray() as ReadonlyArray<
                  Record<string, SqlValue>
                >,
            }),
            TimeLive,
            CommanderConfigDefault,
          ),
        ),
      ),
    );
  }

  invoke(call: string): Promise<string> {
    return this.runtime.runPromise(
      Effect.gen(function* () {
        const registry = yield* Registry;
        const request = JSON.parse(call) as RegistryCall;
        const work: Effect.Effect<unknown, { readonly operation: string }> | null =
          request.op === "upsert"
            ? Effect.as(registry.upsert(request.summary), null)
            : request.op === "remove"
              ? registry.remove(request)
              : request.op === "list"
                ? registry.list
                : request.op === "grantHolders"
                  ? registry.grantHolders
                  : null;
        // Not the list: the caller would take it for the answer it asked for.
        if (work === null) return JSON.stringify(unknownOperation(request.op));
        const result: CallResult<unknown> = yield* work.pipe(
          Effect.map((value): CallResult<unknown> => ({ ok: true, value })),
          Effect.catch((error) =>
            Effect.succeed<CallResult<unknown>>({
              ok: false,
              error: { code: "INTERNAL", message: `storage failed during ${error.operation}` },
            }),
          ),
        );
        return JSON.stringify(result);
      }),
    );
  }
}
