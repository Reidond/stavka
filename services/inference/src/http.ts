import { InferenceApi, readRevision, type Revision, revisionRoutes } from "@stavka/inference-api";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import {
  type BadRequestError,
  InferenceService,
  type MappingChangedError,
  type ProbeRejectedError,
} from "./inference-service";
import type { ReplayMiss } from "./model-backend";
import type { RepositoryError } from "./sql";

type Failure =
  | { readonly code: "BAD_REQUEST"; readonly message: string }
  | { readonly code: "INTERNAL"; readonly message: string };
type Rejection = {
  readonly code: "PROBE_REJECTED";
  readonly message: string;
  readonly probes: ProbeRejectedError["probes"];
};

type Changed = { readonly code: "MAPPING_CHANGED"; readonly message: string };

const mappingChanged = (error: MappingChangedError): Effect.Effect<never, Changed> =>
  Effect.fail({
    code: "MAPPING_CHANGED",
    message:
      error.updated_at_ms === null
        ? "this save was made from a mapping that is no longer saved; nothing of it was saved. Read the mapping and save again"
        : `the mapping was saved again at ${new Date(error.updated_at_ms).toISOString()}, after the one this save was made from; nothing of this one was saved. Read the mapping and save again`,
  });

const badRequest = (error: BadRequestError): Effect.Effect<never, Failure> =>
  Effect.fail({ code: "BAD_REQUEST", message: error.message });

/** Storage defects and replay misses are the service's failure, not a model's. */
const internal = (error: RepositoryError | ReplayMiss): Effect.Effect<never, Failure> =>
  Effect.logError("inference request failed", error).pipe(
    Effect.andThen(
      Effect.fail<Failure>({
        code: "INTERNAL",
        message:
          error._tag === "ReplayMiss"
            ? `replay miss: no recording for ${error.operation} request ${error.hash}`
            : `storage failed during ${error.operation}`,
      }),
    ),
  );

/** The message names each failing model and why, since a caller may show only the message. */
const probeRejected = (error: ProbeRejectedError): Effect.Effect<never, Failure | Rejection> =>
  Effect.fail({
    code: "PROBE_REJECTED",
    message:
      "a tier is saved only after a probe of its exact model succeeds; nothing was saved. " +
      error.probes
        .map((probe) => `${probe.model}: ${probe.status}, ${probe.message}`)
        .join(" | ")
        .slice(0, 1200),
    probes: error.probes,
  });

const failure = (
  error: BadRequestError | RepositoryError | ReplayMiss,
): Effect.Effect<never, Failure> =>
  error._tag === "BadRequestError" ? badRequest(error) : internal(error);

/** A save that saved nothing: its probes failed, its mapping was saved over, or the service failed. */
const notSaved = (
  error: BadRequestError | RepositoryError | ReplayMiss | ProbeRejectedError | MappingChangedError,
): Effect.Effect<never, Failure | Rejection | Changed> => {
  switch (error._tag) {
    case "ProbeRejectedError":
      return probeRejected(error);
    case "MappingChangedError":
      return mappingChanged(error);
    default:
      return failure(error);
  }
};

export const InferenceGroupLive = HttpApiBuilder.group(InferenceApi, "inference", (handlers) =>
  Effect.gen(function* () {
    const service = yield* InferenceService;
    return handlers
      .handle("classify", ({ payload }) => service.classify(payload).pipe(Effect.catch(failure)))
      .handle("decide", ({ payload }) => service.decide(payload).pipe(Effect.catch(failure)))
      .handle("probe", ({ payload }) => service.probe(payload).pipe(Effect.catch(failure)))
      .handle("getTiers", () => service.getTiers.pipe(Effect.catch(failure)))
      .handle("putTiers", ({ payload }) => service.putTiers(payload).pipe(Effect.catch(notSaved)))
      .handle("usage", ({ query }) =>
        service.usage({ from: query.from, to: query.to }).pipe(Effect.catch(failure)),
      );
  }),
);

/** The `InferenceApi` routes, still needing an `InferenceService`. */
export const InferenceApiLive = HttpApiBuilder.layer(InferenceApi).pipe(
  Layer.provide(InferenceGroupLive),
  Layer.provide(HttpServer.layerServices),
);

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

/**
 * `HttpApi` answers a payload or query it cannot decode with an empty 400, and
 * a defect with an empty 500. The contract promises a body for both, so the
 * adapter fills them in. Responses that already have a body pass through.
 */
const withErrorBody = (response: Response): Response => {
  if (response.body !== null) return response;
  if (response.status === 400) {
    return json(400, { code: "BAD_REQUEST", message: "the request does not match the contract" });
  }
  if (response.status === 500) {
    return json(500, { code: "INTERNAL", message: "the inference service failed" });
  }
  return response;
};

/**
 * A web-standard handler for the whole contract. `service` supplies
 * `InferenceService`; it is built once and reused for every request.
 * `revision` is what `GET /v1/revision` answers: by default the deploy task's
 * variables as the ambient `ConfigProvider` holds them.
 */
export const makeWebHandler = (
  service: Layer.Layer<InferenceService>,
  revision: Effect.Effect<Revision> = readRevision,
): {
  readonly handler: (request: Request) => Promise<Response>;
  readonly dispose: () => Promise<void>;
} => {
  const web = HttpRouter.toWebHandler(
    Layer.mergeAll(InferenceApiLive.pipe(Layer.provide(service)), revisionRoutes(revision)),
    { disableLogger: true },
  );
  return {
    handler: (request) => web.handler(request).then(withErrorBody),
    dispose: web.dispose,
  };
};
