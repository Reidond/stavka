import { CommanderApi } from "@stavka/commander-api";
import { InferenceApi } from "@stavka/inference-api";
import { Context, Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";

/** What the app needs of a Cloudflare service or assets binding. */
export interface FetchBinding {
  readonly fetch: (request: Request) => Promise<Response>;
}

/**
 * The Workers VPC service binding, called as its documentation shows: an
 * absolute URL and an init. The URL's host only becomes the `Host` header.
 */
export interface HostAgentBinding {
  readonly fetch: (input: string | Request, init?: RequestInit) => Promise<Response>;
}

/** The Worker's bindings. Any of them may be absent in a broken deployment. */
export interface WorkerBindings {
  readonly COMMANDER?: FetchBinding | undefined;
  readonly INFERENCE?: FetchBinding | undefined;
  readonly ASSETS?: FetchBinding | undefined;
  /** The Workers VPC service in front of the host agent; see `host-agent.ts`. */
  readonly HOST_AGENT?: HostAgentBinding | undefined;
}

export class Bindings extends Context.Service<Bindings, WorkerBindings>()("stavka/app/Bindings") {}

/**
 * An `HttpClient` whose transport is a service binding. The host name is a
 * placeholder: a binding routes by the binding, not by the URL. A missing
 * binding fails as a transport error, which callers answer with 502.
 */
export const overBinding =
  (name: string, binding: FetchBinding | undefined) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient =>
    HttpClient.transform(client, (effect) =>
      Effect.provideService(effect, FetchHttpClient.Fetch, (input, init) =>
        binding === undefined
          ? Promise.reject(new Error(`${name} binding is not configured`))
          : binding.fetch(new Request(input, init)),
      ),
    );

const makeCommanderClient = (binding: FetchBinding | undefined) =>
  HttpApiClient.make(CommanderApi, {
    baseUrl: "https://commander.internal",
    transformClient: overBinding("COMMANDER", binding),
  });

const makeInferenceClient = (binding: FetchBinding | undefined) =>
  HttpApiClient.make(InferenceApi, {
    baseUrl: "https://inference.internal",
    transformClient: overBinding("INFERENCE", binding),
  });

export type CommanderClient = Effect.Success<ReturnType<typeof makeCommanderClient>>;
export type InferenceClient = Effect.Success<ReturnType<typeof makeInferenceClient>>;

/** The Commander, called through the `COMMANDER` binding with its own contract. */
export class Commander extends Context.Service<Commander, CommanderClient>()(
  "stavka/app/Commander",
) {}

/** Inference, called through the `INFERENCE` binding with its own contract. */
export class Inference extends Context.Service<Inference, InferenceClient>()(
  "stavka/app/Inference",
) {}

export const CommanderLive = Layer.effect(
  Commander,
  Effect.gen(function* () {
    const bindings = yield* Bindings;
    return yield* makeCommanderClient(bindings.COMMANDER);
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

export const InferenceLive = Layer.effect(
  Inference,
  Effect.gen(function* () {
    const bindings = yield* Bindings;
    return yield* makeInferenceClient(bindings.INFERENCE);
  }),
).pipe(Layer.provide(FetchHttpClient.layer));

/**
 * One line for the log about a failed upstream call: the kind of failure and
 * the HTTP status if there was one. Never the request, its headers or its body.
 */
export const describeFailure = (error: unknown): string => {
  if (typeof error !== "object" || error === null) return "unknown failure";
  const tag = "_tag" in error && typeof error._tag === "string" ? error._tag : "failure";
  if ("reason" in error && typeof error.reason === "object" && error.reason !== null) {
    const reason = error.reason;
    const kind = "_tag" in reason && typeof reason._tag === "string" ? reason._tag : "unknown";
    const status =
      "response" in reason &&
      typeof reason.response === "object" &&
      reason.response !== null &&
      "status" in reason.response
        ? ` status ${String(reason.response.status)}`
        : "";
    return `${tag} ${kind}${status}`;
  }
  return tag;
};
