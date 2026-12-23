import { env } from "cloudflare:workers";

import { makeApp, type WorkerEnv } from "./app";

// Built once per isolate, by the first event and not while the script
// starts: building reads the configuration and logs what is missing, and the
// log of an invocation is where that is found.
let app: ReturnType<typeof makeApp> | undefined;

export default {
  fetch: (request: Request): Promise<Response> => {
    app ??= makeApp(env as WorkerEnv);
    return app.handler(request);
  },
  scheduled: (): Promise<void> => {
    app ??= makeApp(env as WorkerEnv);
    return app.runAlarm();
  },
};
