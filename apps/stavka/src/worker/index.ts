import { env } from "cloudflare:workers";

import { makeApp, type WorkerEnv } from "./app";

// Built once per isolate. Nothing here does I/O until the first request.
const app = makeApp(env as WorkerEnv);

export default {
  fetch: (request: Request): Promise<Response> => app.handler(request),
  scheduled: (): Promise<void> => app.runAlarm(),
};
