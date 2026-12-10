import { ConfigProvider, Context } from "effect";

import { type Env, variablesOf } from "../env";
import { Sessions } from "./sessions";
import { makeSessions } from "./sessions-live";

/**
 * What the Worker supplies with every request: the sessions behind its
 * Durable Object bindings, and its string variables as the `ConfigProvider`
 * the revision endpoint reads the deploy task's stamp from.
 */
export const requestContext = (env: Env): Context.Context<Sessions> =>
  Context.make(Sessions, makeSessions(env)).pipe(
    Context.add(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(variablesOf(env))),
  );
