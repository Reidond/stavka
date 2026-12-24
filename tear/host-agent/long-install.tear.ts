// Pass 1. An install that takes its whole time (`host/agent/README.md`
// "Installing without holding a request open", "The way back from a build that
// does not work"). The bridge of the new build stays silent, and then that of
// the build the host goes back to, so the install waits twice, here for longer
// than an operation without a wait may hold the server. The clock of the agent is
// moved from outside (`support/clock.ts`).
//
// - alone-to-the-end: for all that time the install reads as `running` and
//   nothing else may touch the server; when the second wait is over it is
//   `failed`, and the server is free.
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";

import { movableClock } from "../support/clock.ts";
import { Agent, BUILDS, codeOf } from "./support/agent.ts";

/** How long each of the two waits lasts: the longer of this and what the caller asks. */
const WAY_BACK_SECONDS = 400;
const [OLD, NEW] = BUILDS;

type Act =
  | { readonly op: "install" }
  /** So many seconds pass, and somebody restarts the server. */
  | { readonly op: "later"; readonly seconds: 250 | 410 };

interface Seen {
  readonly install: string;
  /** What the restart was answered. */
  readonly restart: number | string | null;
}

interface State {
  /** The seconds the wait that is on has lasted; `null` before the install. */
  waited: number | null;
  /** The waits that are over. */
  over: number;
}

const clock = movableClock();
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const restarts = (agent: Agent): number =>
  agent.podman.view().calls.filter((call) => call.op === "restart").length;

const agent = host<Agent, Act & { readonly ends?: boolean }, Seen, null>({
  async open(ctx) {
    const trial = await Agent.start(ctx.seed, {
      env: { ...clock.env, STAVKA_WAY_BACK_SECONDS: String(WAY_BACK_SECONDS) },
    });
    const body = { build: OLD, wait_seconds: 5 };
    const ready = await trial.request("POST", "/v1/server/addon", { body });
    const { status } = ready.body as { readonly status?: string };
    if (status !== "connected") throw new Error(`the first install ended ${status}`);
    trial.podman.game = "unanswered";
    return trial;
  },
  async act(trial, action) {
    const read = async (): Promise<string> => {
      const { body } = await trial.request("GET", "/v1/server/addon");
      return (body as { readonly install: { readonly status: string } }).install.status;
    };
    const before = restarts(trial);
    if (action.op === "install") {
      const body = { build: NEW, wait_seconds: 90 };
      const started = await trial.request("POST", "/v1/server/addon/start", { body });
      if (started.status !== 202) throw new Error(`the install was answered ${started.status}`);
    } else clock.forward(action.seconds);
    // The agent sees that a wait is over when it next looks, within two seconds.
    const until = Date.now() + 5_000;
    const moved = async (): Promise<boolean> =>
      restarts(trial) > before && trial.podman.activeRequests() === 0
        ? true
        : action.op === "later" && (await read()) !== "running";
    if (action.op === "install" || action.ends === true) {
      while (!(await moved()) && Date.now() < until) await sleep(20);
    }
    const install = await read();
    if (action.op === "install") return { install, restart: null };
    const other = await trial.request("POST", "/v1/server/restart");
    return { install, restart: codeOf(other) ?? other.status };
  },
  observe: () => Promise.resolve(null),
  close: (trial) => trial.close(),
});

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-long-install",
  maxSteps: 3,
  hosts: { agent },
  state: () => ({ waited: null, over: 0 }),
  choices: ({ state }): Choice<Act>[] =>
    state.waited === null
      ? [choice<Act>({ op: "install" })]
      : state.over === 2
        ? []
        : [
            choice<Act>({ op: "later", seconds: 250 }, 2),
            choice<Act>({ op: "later", seconds: 410 }),
          ],
  act(w, action) {
    const { state } = w;
    if (action.op === "install") {
      state.waited = 0;
      w.hosts.agent.send(action);
      return;
    }
    const waited = (state.waited ?? 0) + action.seconds;
    const ends = waited >= WAY_BACK_SECONDS;
    state.waited = ends ? 0 : waited;
    if (ends) state.over += 1;
    w.hosts.agent.send({ ...action, ends });
  },
  reply(w, _sent, raw) {
    const { install, restart } = raw as Seen;
    if (w.state.over === 2) {
      expect({ install, restart }, "alone-to-the-end").toEqual({ install: "failed", restart: 200 });
      return;
    }
    expect({ install, restart }, "alone-to-the-end").toEqual({
      install: "running",
      restart: restart === null ? null : "BUSY",
    });
  },
  check() {},
});
