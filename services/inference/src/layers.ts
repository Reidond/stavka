import { Layer } from "effect";

import { InferenceConfigLive } from "./config";
import { IdempotencyRepositoryLive } from "./idempotency-repository";
import { InferenceService, InferenceServiceLive } from "./inference-service";
import type { ModelBackend } from "./model-backend";
import { ObservationRepositoryLive } from "./observation-repository";
import type { SqlClient } from "./sql";
import { TierMappingRepositoryLive } from "./tier-mapping-repository";
import { UsageRepositoryLive } from "./usage-repository";

export const RepositoriesLive = Layer.mergeAll(
  TierMappingRepositoryLive,
  IdempotencyRepositoryLive,
  UsageRepositoryLive,
  ObservationRepositoryLive,
);

/**
 * The service over any backend and any SQL storage. Configuration is read
 * from the ambient `ConfigProvider`. The backend is not memoized into the
 * result, so the caller chooses exactly one: there is no second backend to
 * fall through to.
 */
export const inferenceLayer = <E1, E2>(
  backend: Layer.Layer<ModelBackend, E1, never>,
  sql: Layer.Layer<SqlClient, E2>,
) =>
  InferenceServiceLive.pipe(
    Layer.provide(backend),
    Layer.provide(RepositoriesLive.pipe(Layer.provide(sql))),
    Layer.provide(InferenceConfigLive),
  ) satisfies Layer.Layer<InferenceService, unknown, never>;
