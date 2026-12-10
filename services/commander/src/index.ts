import { Context } from "effect";

import { makeWebHandler } from "./api/handlers";
import { makeSessions } from "./api/sessions-live";
import { Sessions } from "./api/sessions";
import type { Env } from "./env";

export { CommanderRegistry } from "./durable/registry-object";
export { CommanderSession } from "./durable/session-object";

const web = makeWebHandler();

/**
 * The private Commander Worker. It has no route: the Stavka app reaches it
 * over the `COMMANDER` service binding and is its only caller.
 */
export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return web.handler(request, sessionsContext(env));
  },
};

const cache = new WeakMap<Env, Context.Context<Sessions>>();

const sessionsContext = (env: Env): Context.Context<Sessions> => {
  const cached = cache.get(env);
  if (cached !== undefined) return cached;
  const context = Context.make(Sessions, makeSessions(env));
  cache.set(env, context);
  return context;
};
