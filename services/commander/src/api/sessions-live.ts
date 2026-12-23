import type { SessionList, SessionSummary } from "@stavka/commander-api";
import { Effect, Layer } from "effect";

import { type Env, type ObjectNamespace, REGISTRY_NAME, sessionName } from "../env";
import type { GrantHolder } from "../session/registry";
import {
  type CallError,
  type CallResult,
  forgetting,
  type SessionCall,
  Sessions,
  stopping,
} from "./sessions";

/** What the registry object accepts. */
export type RegistryCall =
  | { readonly op: "upsert"; readonly summary: SessionSummary }
  /** Answers whether there was a row. */
  | { readonly op: "remove"; readonly session_id: string; readonly faction: string }
  | { readonly op: "list" }
  | { readonly op: "grantHolders" };

const unavailable = (cause: unknown): CallError => ({
  code: "INTERNAL",
  message: `the session object did not answer: ${cause instanceof Error ? cause.message : String(cause)}`,
});

const invoke = <A>(namespace: ObjectNamespace, name: string, call: SessionCall | RegistryCall) =>
  Effect.tryPromise({
    try: () => namespace.get(namespace.idFromName(name) as never).invoke(JSON.stringify(call)),
    catch: unavailable,
  }).pipe(
    Effect.flatMap((text) =>
      Effect.try({ try: () => JSON.parse(text) as CallResult<A>, catch: unavailable }),
    ),
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed(result.value) : Effect.fail(result.error),
    ),
  );

/** Sessions as Durable Objects, reached through the Worker's bindings. */
export const makeSessions = (env: Env): typeof Sessions.Service => ({
  call: (address, call) =>
    invoke<never>(env.SESSION, sessionName(address.session_id, address.faction), call),
  list: invoke<SessionList>(env.REGISTRY, REGISTRY_NAME, { op: "list" }),
  stopAll: stopping(
    invoke<ReadonlyArray<GrantHolder>>(env.REGISTRY, REGISTRY_NAME, { op: "grantHolders" }),
    ({ session_id, faction }) =>
      invoke<unknown>(env.SESSION, sessionName(session_id, faction), { op: "stopAi" }),
  ),
  forget: (address) =>
    forgetting(
      address,
      invoke<never>(env.SESSION, sessionName(address.session_id, address.faction), {
        op: "forgetSession",
      }),
      invoke<boolean>(env.REGISTRY, REGISTRY_NAME, {
        op: "remove",
        session_id: address.session_id,
        faction: address.faction,
      }),
    ),
});

export const layerSessions = (env: Env) => Layer.succeed(Sessions, makeSessions(env));

export const publishToRegistry = (env: Env, summary: SessionSummary) =>
  invoke<null>(env.REGISTRY, REGISTRY_NAME, { op: "upsert", summary });
