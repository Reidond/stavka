// Pass 1. A deployment without `ACCESS_AUD` serves nothing: it cannot tell who
// asks. Its answers do not say which variable is missing, only the log does.
//
// - nothing-served: every request is answered 503 `APP_MISCONFIGURED`.
// - logged-with-a-request: the missing variable is logged once, by the first
//   request, where the log of an invocation has it. A line written while the
//   script starts belongs to no request and carries no time.
import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { type Answer, errorCode, send } from "./support/gate.ts";
import { deployWithout, type Unconfigured } from "./support/unconfigured.ts";

const PATHS = ["/", "/api/connect", "/api/operator/me", "/nothing-here"] as const;

interface Act {
  readonly op: "ask";
  readonly path: (typeof PATHS)[number];
}

interface Reply {
  readonly answer: Answer;
  /** Nobody asked this app anything before. */
  readonly first: boolean;
  /** How often the log names the variable, before the request and after its answer. */
  readonly before: number;
  readonly after: number;
}

interface Trial {
  readonly app: Unconfigured;
  asked: number;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
const count = (app: Unconfigured, pattern: RegExp): number => app.log().match(pattern)?.length ?? 0;
const named = (app: Unconfigured): number =>
  count(app, /configuration is incomplete[^[]*\["ACCESS_AUD"\]/g);

const deployment = host<Trial, Act, Reply, null>({
  async open() {
    const app = await deployWithout("ACCESS_AUD");
    // What the start of the script logged has arrived by then.
    await sleep(200);
    return { app, asked: 0 };
  },
  async act(trial, { path }) {
    const first = trial.asked === 0;
    const before = named(trial.app);
    const answer = await send(trial.app.info, {
      method: "GET",
      path,
      transport: "http",
      jwt: null,
      bearer: "none",
      origin: "none",
    });
    trial.asked += 1;
    // The app logs each answer it sends, after whatever the request logged.
    for (let waited = 0; waited < 2000; waited += 20) {
      if (count(trial.app, /Sent HTTP response/g) >= trial.asked) break;
      await sleep(20);
    }
    return { answer, first, before, after: named(trial.app) };
  },
  settle: async () => {},
  observe: async () => null,
  close: (trial) => trial.app.stop(),
});

export default test<Act, undefined, { deployment: typeof deployment }>({
  id: "app-unconfigured",
  maxSteps: 3,
  hosts: { deployment },
  choices: (): Choice<Act>[] => [
    generated<Act>("ask", g.object({ op: "ask" as const, path: g.element(PATHS) }) as never),
  ],
  act(w, action) {
    w.hosts.deployment.send(action);
  },
  reply(_w, _sent, raw) {
    const { answer, first, before, after } = raw as Reply;
    expect({ status: answer.status, code: errorCode(answer.body) }, "nothing-served").toEqual({
      status: 503,
      code: "APP_MISCONFIGURED",
    });
    expect({ before, after }, "logged-with-a-request").toEqual({
      before: first ? 0 : 1,
      after: 1,
    });
  },
});
