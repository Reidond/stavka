import { HttpApi } from "effect/unstable/httpapi";

import { GameIngressGroup } from "./game-api";
import { HostGroup } from "./host-api";
import { MeGroup, ModelsGroup, SessionsGroup } from "./operator-api";
import { DeploymentGroup } from "./revision-api";

export * from "./errors";
export * from "./game-api";
export * from "./host-api";
export * from "./identity";
export * from "./operator-api";
export * from "./revision-api";

/** What the operator UI calls. The UI derives its client from this. */
export const OperatorApi = HttpApi.make("stavka-operator")
  .add(MeGroup)
  .add(SessionsGroup)
  .add(ModelsGroup)
  .add(HostGroup)
  .add(DeploymentGroup);

/** Everything the public origin serves besides static assets. */
export const AppApi = HttpApi.make("stavka-app")
  .add(GameIngressGroup)
  .add(MeGroup)
  .add(SessionsGroup)
  .add(ModelsGroup)
  .add(HostGroup)
  .add(DeploymentGroup);
