import { Config, Effect, Layer, Option, Schema } from "effect";
import { HttpServer } from "effect/unstable/http";
import { HttpApi, HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi";

/**
 * Which commit a deployed service was built from. The production task
 * (`tools/tasks/src/deploy.ts`) writes the four values as text variables into
 * the Build Output that `cf deploy` uploads; nothing is written to a tracked file. A service deployed any
 * other way has none of them and reports `unknown`.
 *
 * The stamp lives in this package because all three services and the tasks
 * package already depend on it, so the variable names exist exactly once.
 */
export const Revision = Schema.Struct({
  /** The full commit SHA, or `unknown`. */
  commit: Schema.String,
  /** The first characters of the same commit, or `unknown`. */
  commit_short: Schema.String,
  /** Whether the tree had uncommitted changes when it was deployed; `null` when unknown. */
  dirty: Schema.NullOr(Schema.Boolean),
  /** When the production task ran, as an ISO 8601 UTC time; `null` when unknown. */
  deployed_at: Schema.NullOr(Schema.String),
});
export type Revision = typeof Revision.Type;

export const UNKNOWN_COMMIT = "unknown";

export const UNKNOWN_REVISION: Revision = {
  commit: UNKNOWN_COMMIT,
  commit_short: UNKNOWN_COMMIT,
  dirty: null,
  deployed_at: null,
};

/** The Worker variables that carry the stamp, as the deploy task names them. */
export const REVISION_VARIABLES = {
  commit: "STAVKA_COMMIT",
  commitShort: "STAVKA_COMMIT_SHORT",
  dirty: "STAVKA_COMMIT_DIRTY",
  deployedAt: "STAVKA_DEPLOYED_AT",
} as const;

/** How many characters of the commit the short form keeps. */
export const SHORT_COMMIT_LENGTH = 7;

const present = (name: string) => Config.option(Config.nonEmptyString(name));

/** The stamp as Effect Config. A variable that is absent is `unknown` or `null`. */
export const revisionConfig: Config.Config<Revision> = Config.all({
  commit: present(REVISION_VARIABLES.commit),
  commitShort: present(REVISION_VARIABLES.commitShort),
  dirty: Config.option(Config.boolean(REVISION_VARIABLES.dirty)),
  deployedAt: present(REVISION_VARIABLES.deployedAt),
}).pipe(
  Config.map(({ commit, commitShort, dirty, deployedAt }) => {
    const full = Option.getOrElse(commit, () => UNKNOWN_COMMIT);
    return {
      commit: full,
      commit_short: Option.getOrElse(commitShort, () =>
        full === UNKNOWN_COMMIT ? UNKNOWN_COMMIT : full.slice(0, SHORT_COMMIT_LENGTH),
      ),
      dirty: Option.getOrNull(dirty),
      deployed_at: Option.getOrNull(deployedAt),
    };
  }),
);

/**
 * The stamp from the ambient `ConfigProvider`. It never fails: a malformed
 * variable makes the whole stamp `unknown` rather than breaking the service
 * that reports it.
 */
export const readRevision: Effect.Effect<Revision> = Effect.gen(function* () {
  return yield* revisionConfig;
}).pipe(Effect.orElseSucceed(() => UNKNOWN_REVISION));

export const RevisionGroup = HttpApiGroup.make("revision").add(
  HttpApiEndpoint.get("get", "/v1/revision", { success: Revision }),
);

/**
 * `GET /v1/revision`, the same on the Commander and on inference. It is its
 * own `HttpApi`, served next to each service's contract, so adding it changed
 * neither `CommanderApi` nor `InferenceApi`. The app calls it over the
 * `COMMANDER` and `INFERENCE` service bindings.
 */
export const RevisionApi = HttpApi.make("stavka-revision").add(RevisionGroup);

/** `RevisionApi`, implemented: answers with what `revision` reads. */
export const revisionRoutes = (revision: Effect.Effect<Revision>) =>
  HttpApiBuilder.layer(RevisionApi).pipe(
    Layer.provide(
      HttpApiBuilder.group(RevisionApi, "revision", (handlers) =>
        handlers.handle("get", () => revision),
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );
