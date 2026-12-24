// Pass 1. Podman that gives no answer while an install waits
// (`host/agent/README.md`, "Installing without holding a request open"): the
// restart is done, and then a few of the agent's looks at the server are lost,
// or all of them until the wait is over. The clock is the test's, so the wait
// takes no longer than the agent's own pause between two looks.
//
// - a-lost-look-ends-nothing: the install ends as its build does, as it does
//   without the lost looks.
// - not-known-is-said: with no answer at all the build stays, nothing is
//   restarted again, and the install says that it does not know, not that the
//   build was not installed.
import { assert, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { type Clock, movableClock } from "../support/clock.ts";
import { Agent, BUILDS } from "./support/agent.ts";

/** No issue could be filed: GitHub's sign-in was away on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch host/install-falls-back)";

/** How long an install waits, and how far the clock goes: past the wait and whatever the agent adds. */
const WAIT_SECONDS = 60;
const LATER_SECONDS = 300;

interface Act {
  readonly op: "install";
  readonly build: (typeof BUILDS)[number];
  readonly game: "connects" | "unanswered";
  /** How many looks are lost after the restart. */
  readonly lost: 0 | 1 | 4 | "all";
}

interface Snap {
  readonly status: string | null;
  readonly message: string | null;
  readonly runs: string | null;
  readonly bridge: string | null;
  readonly restarts: number;
}

interface Trial {
  readonly agent: Agent;
  readonly clock: Clock;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const restartsOf = ({ agent }: Trial): number =>
  agent.podman.view().calls.filter((call) => call.op === "restart").length;

const installOf = async ({ agent }: Trial) => {
  const { body } = await agent.request("GET", "/v1/server/addon");
  return (body as { install: { status: string; message: string | null } | null }).install;
};

const desk = host<Trial, Act, null, Snap>({
  async open(ctx) {
    const clock = movableClock();
    const agent = await Agent.start(ctx.seed, {
      env: { ...clock.env, STAVKA_WAY_BACK_SECONDS: String(WAIT_SECONDS) },
    });
    agent.podman.now = clock.now;
    return { agent, clock };
  },
  async act(trial, action) {
    const { agent, clock } = trial;
    const before = restartsOf(trial);
    agent.podman.games.set(action.build, action.game);
    agent.podman.looksLostAfterRestart = action.lost === "all" ? Infinity : action.lost;
    const body = { build: action.build, wait_seconds: WAIT_SECONDS };
    await agent.request("POST", "/v1/server/addon/start", { body });
    while (restartsOf(trial) === before) await sleep(10);
    await sleep(300);
    const giveUp = Date.now() + 25_000;
    while ((await installOf(trial))?.status === "running" && Date.now() < giveUp) {
      // A few looks are lost within the wait; only then does it run out.
      const over = action.lost === "all" || agent.podman.looksToLose === 0;
      if (over && (action.lost === "all" || action.game === "unanswered")) {
        clock.forward(LATER_SECONDS);
      }
      await sleep(500);
    }
    agent.podman.answerLooks();
    return null;
  },
  async observe(trial) {
    const install = await installOf(trial);
    const server = (await trial.agent.request("GET", "/v1/server")).body as {
      addon_build: string | null;
      bridge: { state: string } | null;
    };
    return {
      status: install?.status ?? null,
      message: install?.message ?? null,
      runs: server.addon_build,
      bridge: server.bridge?.state ?? null,
      restarts: restartsOf(trial),
    };
  },
  close: ({ agent }) => agent.close(),
});

export default test<Act, { last: { act: Act; before: Snap } | null }, { desk: typeof desk }>({
  id: "host-agent-lost-looks",
  maxSteps: 4,
  hosts: { desk },
  state: () => ({ last: null }),
  choices: (w): Choice<Act>[] => [
    generated<Act>(
      "install",
      g.object({
        op: "install" as const,
        build: g.element(BUILDS.filter((build) => build !== w.snapshots.desk.runs)),
        game: g.element(["connects", "unanswered"] as const),
        lost: g.element([0, 1, 4, "all"] as const),
      }) as never,
    ),
  ],
  act(w, action) {
    w.state.last = { act: action, before: w.snapshots.desk };
    w.hosts.desk.send(action);
  },
  check(w) {
    if (w.state.last === null) return;
    const { act, before } = w.state.last;
    const now = w.snapshots.desk;
    const message = String(now.message);
    const seen = {
      status: now.status,
      runs: now.runs,
      restarts: now.restarts - before.restarts,
    };
    if (act.lost !== 0 && now.status === "failed" && now.runs === act.build) {
      knownBug("one-lost-look-fails-an-install", { issue: ISSUE });
    }
    if (act.lost === "all") {
      expect(seen, "not-known-is-said").toEqual({
        status: "installed",
        runs: act.build,
        restarts: 1,
      });
      assert(message.includes("not known"), "not-known-is-said", message);
      return;
    }
    // Where the bridge before was connected, a silent one is left for that build.
    const back = act.game === "unanswered" && before.bridge === "connected";
    expect(seen, "a-lost-look-ends-nothing").toEqual({
      status: act.game === "connects" ? "connected" : back ? "failed" : "installed",
      runs: back ? before.runs : act.build,
      restarts: back ? 2 : 1,
    });
  },
});
