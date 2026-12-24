// Pass 1. An install that nobody could judge, and the next one
// (`host/agent/README.md`, "The way back from a build that does not work"):
// Podman refuses its restart, or the agent's container is killed while the
// install waits for the bridge. The owner reads that the install failed or was
// interrupted, and installs again, that build or another.
//
// - the-way-back-is-kept: an install after such a one still goes back, when its
//   build does not work, to the last build that did.
// - the-way-back-is-named: the install that could not be judged says which
//   build that is.
import { assert, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

type Build = (typeof BUILDS)[number];

interface Act {
  readonly op: "install";
  readonly build: Build;
  readonly game: "connects" | "unanswered" | "crashes";
  /** What becomes of it, whatever the build does. */
  readonly how: "judged" | "refused" | "cut";
}

interface Snap {
  readonly status: string | null;
  readonly message: string | null;
  readonly records: string | null;
  readonly bridge: string | null;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const restartsOf = (trial: Agent): number =>
  trial.podman.view().calls.filter((call) => call.op === "restart").length;

const installOf = async (trial: Agent) => {
  const { body } = await trial.request("GET", "/v1/server/addon");
  return (body as { install: { status: string; message: string | null } | null }).install;
};

const agent = host<Agent, Act, null, Snap>({
  open: (ctx) => Agent.start(ctx.seed, { env: { STAVKA_WAY_BACK_SECONDS: "1" } }),
  async act(trial, action) {
    // A build that crashes ends the wait, so only a silent one can be cut in it.
    trial.podman.games.set(action.build, action.how === "cut" ? "unanswered" : action.game);
    trial.podman.refuses = action.how === "refused";
    const before = restartsOf(trial);
    // One that is cut is waiting for the bridge then, however long the machine takes.
    const body = { build: action.build, wait_seconds: action.how === "cut" ? 60 : 1 };
    await trial.request("POST", "/v1/server/addon/start", { body });
    if (action.how === "cut") {
      while (restartsOf(trial) === before) await sleep(5);
      await sleep(150);
      await trial.restart();
    }
    const giveUp = Date.now() + 15_000;
    while ((await installOf(trial))?.status === "running" && Date.now() < giveUp) await sleep(20);
    trial.podman.refuses = false;
    return null;
  },
  async observe(trial) {
    const install = await installOf(trial);
    const server = (await trial.request("GET", "/v1/server")).body as {
      addon_build: string | null;
      bridge: { state: string } | null;
    };
    return {
      status: install?.status ?? null,
      message: install?.message ?? null,
      records: server.addon_build,
      bridge: server.bridge?.state ?? null,
    };
  },
  close: (trial) => trial.close(),
});

interface State {
  /** The build that works: the first one, which is installed before any other. */
  good: Build | null;
  /** The last install after that. */
  last: Act | null;
}

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-install-again",
  maxSteps: 5,
  hosts: { agent },
  state: () => ({ good: null, last: null }),
  choices(w): Choice<Act>[] {
    const { good, last } = w.state;
    // First a good build; then builds that do not work, most often the same one twice.
    if (good === null) {
      return [
        generated<Act>(
          "first",
          g.constant({
            op: "install",
            build: BUILDS[0],
            game: "connects",
            how: "judged",
          } as const) as never,
        ),
      ];
    }
    const others = BUILDS.filter((build) => build !== good);
    const again =
      last === null || last.how === "judged" ? others : [last.build, last.build, ...others];
    return [
      generated<Act>(
        "install",
        g.object({
          op: "install" as const,
          build: g.element(again),
          game: g.element(["unanswered", "crashes"] as const),
          how: g.element(["judged", "refused", "cut"] as const),
        }) as never,
      ),
    ];
  },
  act(w, action) {
    if (w.state.good === null) w.state.good = action.build;
    else w.state.last = action;
    w.hosts.agent.send(action);
  },
  check(w) {
    const { last, good } = w.state;
    if (last === null || good === null) return;
    const { status, message, records, bridge } = w.snapshots.agent;
    const text = String(message);
    if (last.how === "judged") {
      expect({ status, records, bridge }, "the-way-back-is-kept").toEqual({
        status: "failed",
        records: good,
        bridge: "connected",
      });
      return;
    }
    expect(status, "ends-as-failed").toEqual("failed");
    assert(text.includes(good), "the-way-back-is-named", text);
  },
});
