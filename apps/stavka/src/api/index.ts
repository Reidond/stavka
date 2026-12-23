import {
  AlarmGroup,
  DeploymentGroup,
  HostGroup,
  MeGroup,
  ModelsGroup,
  SessionsGroup,
} from "@stavka/operator-api";
import { HttpApi } from "effect/unstable/httpapi";

import { GameIngressGroup } from "./game-api";

// The operator API's contract lives in `@stavka/operator-api`, which the
// `stavka` CLI imports too. `OperatorApi` is what the operator UI calls.
export * from "@stavka/operator-api";
export * from "./game-api";
export * from "./identity";

/** Everything the public origin serves besides static assets. */
export const AppApi = HttpApi.make("stavka-app")
  .add(GameIngressGroup)
  .add(MeGroup)
  .add(SessionsGroup)
  .add(ModelsGroup)
  .add(HostGroup)
  .add(DeploymentGroup)
  .add(AlarmGroup);
