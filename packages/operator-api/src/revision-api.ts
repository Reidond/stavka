import { Revision, UNKNOWN_COMMIT } from "@stavka/inference-api";
import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/unstable/httpapi";

import { OwnerGate, RefusedRequest } from "./operator-api";

/**
 * Whether the three services run the same commit.
 *
 * - `match`: all three report the same commit.
 * - `mismatch`: at least two report different commits. Seen while a deploy is
 *   between services, or after only some of them were deployed.
 * - `unknown`: the ones that report a commit agree, but at least one did not
 *   answer or was deployed without a stamp.
 */
export const DeploymentState = Schema.Literals(["match", "mismatch", "unknown"]);
export type DeploymentState = typeof DeploymentState.Type;

/** `null` for a service that did not answer `GET /v1/revision`. */
const ServiceRevision = Schema.NullOr(Revision);

/** Which commit each service of this deployment was deployed from. */
export const Deployment = Schema.Struct({
  app: Revision,
  commander: ServiceRevision,
  inference: ServiceRevision,
  state: DeploymentState,
});
export type Deployment = typeof Deployment.Type;

export const deploymentState = (revisions: ReadonlyArray<Revision | null>): DeploymentState => {
  const commits = new Set<string>();
  let missing = false;
  for (const revision of revisions) {
    if (revision === null || revision.commit === UNKNOWN_COMMIT) missing = true;
    else commits.add(revision.commit);
  }
  if (commits.size > 1) return "mismatch";
  return missing ? "unknown" : "match";
};

export const describeDeployment = (services: Omit<Deployment, "state">): Deployment => ({
  ...services,
  state: deploymentState([services.app, services.commander, services.inference]),
});

/** `GET /api/operator/revision`: the app's own stamp and the two it reads over its bindings. */
export const DeploymentGroup = HttpApiGroup.make("deployment")
  .add(HttpApiEndpoint.get("get", "/revision", { success: Deployment }))
  .middleware(OwnerGate)
  .middleware(RefusedRequest)
  .prefix("/api/operator");
