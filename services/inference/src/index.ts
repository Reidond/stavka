import type { InferenceEnv } from "./durable-object";

export { InferenceStore } from "./durable-object";

/** Every request goes to the same instance, which holds the service's storage. */
const STORE_NAME = "inference";

/**
 * The Worker has no route, no workers.dev host and no preview URL: the only
 * way in is another Worker's service binding. Dispatch is the contract's
 * `HttpApi` router inside the Durable Object; this adapter only forwards.
 */
export default {
  fetch(request: Request, env: InferenceEnv): Promise<Response> {
    const store = env.INFERENCE_STORE;
    return store.get(store.idFromName(STORE_NAME)).fetch(request);
  },
};
