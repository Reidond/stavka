import { readRevision, type Revision, RevisionApi } from "@stavka/inference-api";
import { Duration, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import { HttpApiBuilder, HttpApiClient } from "effect/unstable/httpapi";

import { AppApi, describeDeployment } from "../api";
import { Bindings, describeFailure, type FetchBinding, overBinding } from "./upstream";

/** A service that has not answered by then is reported as not answering. */
export const REVISION_TIMEOUT = Duration.seconds(5);

const makeRevisionClient = (name: string, binding: FetchBinding | undefined) =>
  HttpApiClient.make(RevisionApi, {
    baseUrl: "https://revision.internal",
    transformClient: overBinding(name, binding),
  });

type RevisionClient = Effect.Success<ReturnType<typeof makeRevisionClient>>;

/**
 * A service that cannot say which commit it runs (a missing binding, a
 * timeout, a Worker deployed before the endpoint existed) is `null`; the
 * endpoint still answers, with the state `unknown`.
 */
const ask = (service: string, client: RevisionClient): Effect.Effect<Revision | null> =>
  client.revision.get().pipe(
    Effect.timeout(REVISION_TIMEOUT),
    Effect.catch((error) =>
      Effect.logWarning(`${service} revision unavailable: ${describeFailure(error)}`).pipe(
        Effect.as(null),
      ),
    ),
  );

export const DeploymentHandlersLive = HttpApiBuilder.group(AppApi, "deployment", (handlers) =>
  Effect.gen(function* () {
    const bindings = yield* Bindings;
    // The app's own stamp: the deploy task's variables, read once.
    const app = yield* readRevision;
    const commander = yield* makeRevisionClient("COMMANDER", bindings.COMMANDER);
    const inference = yield* makeRevisionClient("INFERENCE", bindings.INFERENCE);
    return handlers.handle("get", () =>
      Effect.all([ask("commander", commander), ask("inference", inference)], {
        concurrency: 2,
      }).pipe(
        Effect.map(([commanderRevision, inferenceRevision]) =>
          describeDeployment({ app, commander: commanderRevision, inference: inferenceRevision }),
        ),
      ),
    );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
