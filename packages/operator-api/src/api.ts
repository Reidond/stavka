import { HttpApi } from "effect/unstable/httpapi";

import { AlarmGroup } from "./alarm-api";
import { HostGroup } from "./host-api";
import { MeGroup, ModelsGroup, SessionsGroup } from "./operator-api";
import { DeploymentGroup } from "./revision-api";

/**
 * Everything the owner can do, as one contract. The app's Worker implements
 * it; the operator UI and the `stavka` CLI both derive their client from it,
 * and `pnpm verify` fails when either leaves an endpoint out.
 */
export const OperatorApi = HttpApi.make("stavka-operator")
  .add(MeGroup)
  .add(SessionsGroup)
  .add(ModelsGroup)
  .add(HostGroup)
  .add(DeploymentGroup)
  .add(AlarmGroup);
