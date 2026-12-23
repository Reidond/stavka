import { heardAt } from "@stavka/app/view/format";
import { OperatorApi } from "@stavka/operator-api";
import { Context, Effect, Layer, Redacted } from "effect";
import { FetchHttpClient, Headers, HttpClient, HttpClientRequest } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";
import { ChildProcessSpawner } from "effect/unstable/process";

import { ACCESS_TOKEN_HEADER, accessToken } from "./access";
import { type CliFailure, fromCallError } from "./failure";
import { readSettings } from "./settings";

/** The typed client of the operator API: the same derivation the web UI uses. */
export type OperatorClient = HttpApiClient.ForApi<typeof OperatorApi>;

/**
 * The deployment, as the owner. The first call reads the settings, asks
 * `cloudflared` for the Access token and builds the client; `--help` and a
 * usage error never get that far.
 */
export class Operator extends Context.Service<
  Operator,
  {
    /** Run one operator API call; every failure comes back as a `CliFailure`. */
    readonly call: <A>(
      run: (api: OperatorClient) => Effect.Effect<A, unknown>,
    ) => Effect.Effect<A, CliFailure>;
    /** The origin the calls go to. */
    readonly origin: Effect.Effect<string, CliFailure>;
  }
>()("stavka/cli/Operator") {}

export const OperatorLive = Layer.effect(
  Operator,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const http = yield* HttpClient.HttpClient;
    const redacted = yield* Headers.CurrentRedactedNames;
    const connect = yield* Effect.cached(
      Effect.gen(function* () {
        const settings = yield* readSettings;
        const token = yield* accessToken(settings).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        );
        const api = yield* HttpApiClient.make(OperatorApi, {
          baseUrl: settings.origin,
          transformClient: (client) =>
            client.pipe(
              HttpClient.mapRequest(
                HttpClientRequest.setHeader(ACCESS_TOKEN_HEADER, Redacted.value(token)),
              ),
              HttpClient.tap((response) => Effect.sync(() => heardAt(response.headers["date"]))),
            ),
        }).pipe(Effect.provideService(HttpClient.HttpClient, http));
        return { settings, api };
      }),
    );
    return {
      origin: Effect.map(connect, ({ settings }) => settings.origin),
      call: (run) =>
        Effect.flatMap(connect, ({ settings, api }) =>
          run(api).pipe(
            Effect.mapError(fromCallError(settings.origin)),
            // A redirect is Access sending a rejected token to its login page:
            // it is an answer to report, never a page to follow.
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            Effect.provideService(Headers.CurrentRedactedNames, [...redacted, ACCESS_TOKEN_HEADER]),
          ),
        ),
    };
  }),
);
