// Pass 1. A build the game does not stay up on without a crash
// (`host/agent/README.md`, "The way back from a build that does not work";
// `host/README.md`, "Findings"): its scripts do not compile, the game says so
// and ends by itself with code 0, and Podman leaves it. Or the owner stops the
// server on the host while the install waits, which says nothing about the
// build.
//
// - a-build-that-ends-is-left: an install that waits goes back from such a
//   build, once, to the one that ran before, or, after an install the owner
//   cut short, to the one from before that.
// - an-owners-stop-is-no-fault: it keeps the build when it was the owner who
//   stopped the server, starts nothing again, and says that it was stopped.
import { assert, choice, type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS } from "./support/agent.ts";

/** Long enough for the owner to come in between; a healthy bridge connects at once. */
const WAIT_SECONDS = 4;

interface Install {
  readonly op: "install";
  readonly build: (typeof BUILDS)[number];
  readonly game: "connects" | "ends";
}
type Act =
  | Install
  /** The owner stops the server while an install waits for its bridge: by hand, or with its unit. */
  | { readonly op: "stopped"; readonly build: (typeof BUILDS)[number]; readonly unit: boolean };

interface Snap {
  readonly install: { readonly status: string; readonly message: string | null } | null;
  readonly runs: string | null;
  readonly state: string;
  readonly restarts: number;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const restartsOf = (trial: Agent): number =>
  trial.podman.view().calls.filter((call) => call.op === "restart").length;

const read = async (trial: Agent): Promise<Snap> => {
  const { install } = (await trial.request("GET", "/v1/server/addon")).body as Pick<
    Snap,
    "install"
  >;
  const server = (await trial.request("GET", "/v1/server")).body as {
    addon_build: string | null;
    state: string;
  };
  return {
    install: install === null ? null : { status: install.status, message: install.message },
    runs: server.addon_build,
    state: server.state,
    restarts: restartsOf(trial),
  };
};

const agent = host<Agent, Act, null, Snap>({
  open: (ctx) => Agent.start(ctx.seed, { env: { STAVKA_WAY_BACK_SECONDS: "1" } }),
  async act(trial, action) {
    // Its unit, if the owner stopped that, is started again: the server runs what it ran.
    trial.podman.startUnit();
    trial.podman.games.set(action.build, action.op === "install" ? action.game : "unanswered");
    const restarts = restartsOf(trial);
    const body = { build: action.build, wait_seconds: WAIT_SECONDS };
    await trial.request("POST", "/v1/server/addon/start", { body });
    if (action.op === "stopped") {
      while (restartsOf(trial) === restarts) await sleep(10);
      await sleep(200);
      trial.podman.stopServer(action.unit);
    }
    const giveUp = Date.now() + 15_000;
    while ((await read(trial)).install?.status === "running" && Date.now() < giveUp) {
      await sleep(20);
    }
    return null;
  },
  observe: read,
  close: (trial) => trial.close(),
});

interface State {
  /** The last install, the server before it, and the build it can go back to. */
  last: { act: Act; before: Snap; way: string | null } | null;
  /** The build from before installs that the owner cut short, until one is judged. */
  kept: string | null;
}

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-build-that-ends",
  maxSteps: 4,
  hosts: { agent },
  state: () => ({ last: null, kept: null }),
  choices(w): Choice<Act>[] {
    const others = BUILDS.filter((build) => build !== w.snapshots.agent.runs);
    return [
      generated<Act>(
        "install",
        g.object({
          op: "install" as const,
          build: g.element(others),
          game: g.element(["connects", "ends"] as const),
        }) as never,
        3,
      ),
      ...[false, true].map((unit) => choice<Act>({ op: "stopped", build: others[0]!, unit })),
    ];
  },
  act(w, action) {
    const before = w.snapshots.agent;
    // `missing`: its unit is started again before the install.
    const ran = ["running", "missing"].includes(before.state) ? before.runs : null;
    const { kept } = w.state;
    const way = kept !== null && kept !== action.build ? kept : ran;
    w.state.last = { act: action, before, way };
    w.state.kept = action.op === "stopped" ? (way ?? kept) : null;
    w.hosts.agent.send(action);
  },
  check(w) {
    if (w.state.last === null) return;
    const { act, before, way: old } = w.state.last;
    const now = w.snapshots.agent;
    const seen = {
      status: now.install?.status,
      runs: now.runs,
      state: now.state,
      restarts: now.restarts - before.restarts,
    };
    const message = String(now.install?.message);
    if (act.op === "stopped") {
      const state = act.unit ? "missing" : "stopped";
      expect(seen, "an-owners-stop-is-no-fault").toEqual({
        status: "installed",
        runs: act.build,
        state,
        restarts: 1,
      });
      assert(/was stopped while/.test(message), "an-owners-stop-is-no-fault", message);
      return;
    }
    if (act.game === "connects") {
      expect(seen, "a-good-build-stays").toEqual({
        status: "connected",
        runs: act.build,
        state: "running",
        restarts: 1,
      });
      return;
    }
    expect(seen, "a-build-that-ends-is-left").toEqual(
      old === null
        ? { status: "installed", runs: act.build, state: "stopped", restarts: 1 }
        : { status: "failed", runs: old, state: "running", restarts: 2 },
    );
    assert(
      old === null ||
        (message.includes("ended by itself") && message.includes(`went back to build ${old}`)),
      "a-build-that-ends-is-left",
      message,
    );
  },
});
