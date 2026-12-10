import {
  type CommanderSettings,
  type InProcessCommander,
  makeInProcessCommander,
} from "@stavka/commander/in-process";
import {
  type ClassifyCall,
  type DecideCall,
  inferenceLayer,
  InferenceService,
  makeWebHandler,
  memorySqlLayer,
  type Script,
  scriptedBackend,
} from "@stavka/inference/service";
import { Clock, ConfigProvider, Effect, Layer, References } from "effect";

import { makeApp, type WorkerEnv } from "../../src/worker/app";
import {
  accessToken,
  AUDIENCE,
  BEARER,
  fakeAssets,
  ORIGIN,
  OWNER,
  TEAM,
  TestAccessKeys,
} from "../harness";

/** One request that crossed a service binding. */
export interface BindingCall {
  readonly method: string;
  readonly path: string;
  readonly status: number;
}

export interface StackOptions {
  /** The session's clock at the start, epoch milliseconds. */
  readonly startMs: number;
  /** What the models answer. Nothing else in the stack can answer for one. */
  readonly models: Script;
  /** Commander tuning, as its Worker variables would set it. */
  readonly commander?: Partial<CommanderSettings>;
}

/**
 * The three services in one process, wired as production wires them:
 *
 *     app (`makeApp`)  --COMMANDER-->  Commander (`makeWebHandler`)
 *          |                                |
 *          +-----------INFERENCE------------+-->  Inference (`makeWebHandler`)
 *
 * Each arrow is the service binding's `fetch`: a `Request` in, a `Response`
 * out, through the same `HttpApiClient` and `HttpApiBuilder` code the Workers
 * run. What stands in for Cloudflare is storage (in-memory SQLite instead of
 * Durable Object storage), the clock and the alarm (both driven by the test),
 * the Access key set (a local one), and the model backend (scripted).
 */
export const makeStack = async (options: StackOptions) => {
  const backend = scriptedBackend(options.models);
  const commanderCalls: Array<BindingCall> = [];
  const inferenceCalls: Array<BindingCall> = [];

  // Inference reads the Commander's clock, which exists only once the Commander does.
  const clockRef: { current: { now: number } } = { current: { now: options.startMs } };
  const now = (): number => clockRef.current.now;
  const system = Clock.Clock.defaultValue();
  const sessionClock: Clock.Clock = {
    currentTimeMillisUnsafe: now,
    currentTimeMillis: Effect.sync(now),
    currentTimeNanosUnsafe: () => BigInt(now()) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(now()) * 1_000_000n),
    sleep: (duration) => system.sleep(duration),
  };
  // The service logs one line of metadata per call; a test run has no use for it.
  const onSessionClock = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    effect.pipe(
      Effect.provideService(Clock.Clock, sessionClock),
      Effect.provideService(References.MinimumLogLevel, "Warn"),
    );

  // The inference service as its Durable Object builds it, with a scripted
  // backend in place of the Workers AI one and the session's clock for the
  // usage day, the spend-cap reset and latency.
  const service = inferenceLayer(backend.layer, memorySqlLayer()).pipe(
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))),
    Layer.orDie,
  );
  const timedService = Layer.effect(
    InferenceService,
    Effect.gen(function* () {
      const inner = yield* InferenceService;
      return {
        classify: (request) => onSessionClock(inner.classify(request)),
        decide: (request) => onSessionClock(inner.decide(request)),
        probe: (request) => onSessionClock(inner.probe(request)),
        getTiers: onSessionClock(inner.getTiers),
        putTiers: (settings) => onSessionClock(inner.putTiers(settings)),
        usage: (range) => onSessionClock(inner.usage(range)),
      };
    }),
  ).pipe(Layer.provide(service));
  const inference = makeWebHandler(timedService);

  const record =
    (log: Array<BindingCall>, handle: (request: Request) => Promise<Response>) =>
    async (request: Request): Promise<Response> => {
      const response = await handle(request);
      log.push({
        method: request.method,
        path: new URL(request.url).pathname,
        status: response.status,
      });
      return response;
    };
  const inferenceBinding = record(inferenceCalls, inference.handler);

  const commander: InProcessCommander = await makeInProcessCommander(
    { fetch: (input, init) => inferenceBinding(new Request(input, init)) },
    {
      startMs: options.startMs,
      ...(options.commander === undefined ? {} : { settings: options.commander }),
    },
  );
  clockRef.current = commander.clock;

  const env: WorkerEnv = {
    ACCESS_TEAM_DOMAIN: TEAM,
    ACCESS_AUD: AUDIENCE,
    OWNER_EMAILS: OWNER,
    GAME_BEARER: BEARER,
    COMMANDER: { fetch: record(commanderCalls, commander.fetch) },
    INFERENCE: { fetch: inferenceBinding },
    ASSETS: fakeAssets,
  };
  const app = makeApp(env, { accessKeys: TestAccessKeys, disableLogger: true });
  const serviceToken = await accessToken({ kind: "service" });
  const ownerToken = await accessToken();

  return {
    clock: commander.clock,
    commander,
    /** Every model call the scripted backend received, probes included. */
    backend: {
      classify: backend.classifyCalls as ReadonlyArray<ClassifyCall>,
      decide: backend.decideCalls as ReadonlyArray<DecideCall>,
    },
    /** What crossed the `COMMANDER` and `INFERENCE` bindings, in order. */
    bindings: { commander: commanderCalls, inference: inferenceCalls },
    /**
     * A game call as the engine makes it: the bytes as a streamed body with no
     * declared length, the form media type, the Access service token and the
     * machine bearer.
     */
    game: (path: string, bytes: Uint8Array): Promise<Response> => {
      const init: RequestInit & { readonly duplex: "half" } = {
        method: "POST",
        body: new ReadableStream<Uint8Array>({
          start: (controller) => {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        duplex: "half",
        headers: {
          accept: "*/*",
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": "Arma Reforger/1.9.0.47 (Headless; LINUX)",
          "cf-access-jwt-assertion": serviceToken,
          authorization: `Bearer ${BEARER}`,
        },
      };
      return app.handler(new Request(`${ORIGIN}${path}`, init));
    },
    /** An operator call as the UI makes it: the owner's Access identity, same origin. */
    operator: (method: "GET" | "PUT" | "DELETE", path: string, body?: unknown): Promise<Response> =>
      app.handler(
        new Request(`${ORIGIN}/api/operator${path}`, {
          method,
          headers: {
            "cf-access-jwt-assertion": ownerToken,
            ...(method === "GET" ? {} : { origin: ORIGIN }),
            ...(body === undefined ? {} : { "content-type": "application/json" }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      ),
    dispose: async () => {
      await app.dispose();
      await commander.dispose();
      await inference.dispose();
    },
  };
};

export type Stack = Awaited<ReturnType<typeof makeStack>>;
