// Pass 1. A host whose clock was wrong when the game started
// (`host/agent/README.md`, "The bridge's state"): the PC comes up two hours
// ahead, the network time arrives late, and the clock is set back under the
// running game. Podman's time of the start then lies in the future, and every
// line the game writes after that is older than it. The test moves the clock of
// the agent, of Podman and of the game together.
//
// - the-log-is-still-read: the bridge's state and the number of players are what
//   the last lines of the process that runs now say.
import { choice, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { type Clock, movableClock } from "../support/clock.ts";
import { Agent } from "./support/agent.ts";
import { STATISTICS } from "./support/fake-podman.ts";

/** No issue could be filed: GitHub's sign-in was away on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch host/install-falls-back)";

const HOUR_S = 3600;
/** How far the clock is ahead until the network time arrives. */
const AHEAD_S = 2 * HOUR_S;

/** A line of the bridge, and the state the README gives for it. */
const BRIDGE_LINES = {
  connected: "SCRIPT       : [Stavka] Commander connected.",
  stopped: "SCRIPT       : [Stavka] Bridge stopped after HTTP 401: the service refused api_key.",
} as const;
type Said = keyof typeof BRIDGE_LINES;

type Act =
  /** The game writes a line of its bridge, and some time later one of its statistics. */
  | {
      readonly op: "says";
      readonly bridge: Said | null;
      readonly players: number;
      readonly seconds: 0 | 40;
    }
  /** The clock is set to the right time, or the machine comes up with the wrong one. */
  | { readonly op: "clock"; readonly to: "right" | "ahead" }
  /** The server is restarted: a new process, whose bridge has no answer yet. */
  | { readonly op: "restart" }
  | { readonly op: "later" };

interface Snap {
  readonly bridge: string | null;
  readonly players: number | null;
}

interface Trial {
  readonly agent: Agent;
  readonly clock: Clock;
  /** How far the clock is ahead because it is wrong, in seconds. */
  wrong: number;
}

const machine = host<Trial, Act, null, Snap>({
  async open(ctx) {
    const clock = movableClock();
    clock.forward(AHEAD_S);
    const agent = await Agent.start(ctx.seed, { env: clock.env });
    agent.podman.now = clock.now;
    agent.podman.game = "unanswered";
    await agent.request("POST", "/v1/server/start");
    return { agent, clock, wrong: AHEAD_S };
  },
  async act(trial, action) {
    const { agent, clock } = trial;
    if (action.op === "clock") {
      const wrong = action.to === "right" ? 0 : AHEAD_S;
      clock.forward(wrong - trial.wrong);
      trial.wrong = wrong;
    } else if (action.op === "restart") await agent.request("POST", "/v1/server/restart");
    else if (action.op === "later") clock.forward(AHEAD_S);
    else {
      clock.forward(1);
      if (action.bridge !== null) agent.podman.serverSays(BRIDGE_LINES[action.bridge]);
      clock.forward(action.seconds);
      agent.podman.serverSays(STATISTICS(action.players));
    }
    return null;
  },
  async observe({ agent }) {
    const server = (await agent.request("GET", "/v1/server")).body as {
      bridge: { state: string } | null;
      player_count: number | null;
    };
    return {
      bridge: server.bridge?.state ?? null,
      players: server.player_count,
    };
  },
  close: ({ agent }) => agent.close(),
});

interface State {
  bridge: string;
  players: number;
  clock: "right" | "ahead";
  setBack: boolean;
}

export default test<Act, State, { machine: typeof machine }>({
  id: "host-agent-clock-set-back",
  maxSteps: 8,
  hosts: { machine },
  state: () => ({ bridge: "connecting", players: 0, clock: "ahead", setBack: false }),
  choices: (w): Choice<Act>[] => [
    generated<Act>(
      "says",
      g.object({
        op: "says" as const,
        bridge: g.element(["connected", "stopped", null] as const),
        players: g.int(0, 9),
        seconds: g.element([0, 40] as const),
      }) as never,
      4,
    ),
    choice<Act>({ op: "clock", to: w.state.clock === "ahead" ? "right" : "ahead" }, 2),
    choice<Act>({ op: "restart" }),
    choice<Act>({ op: "later" }),
  ],
  act(w, action) {
    if (action.op === "clock") {
      w.state.clock = action.to;
      w.state.setBack ||= action.to === "right";
    }
    if (action.op === "restart") {
      w.state.bridge = "connecting";
      w.state.players = 0;
    }
    if (action.op === "says") {
      w.state.bridge = action.bridge ?? w.state.bridge;
      w.state.players = action.players;
    }
    w.hosts.machine.send(action);
  },
  check(w) {
    const { bridge, players } = w.snapshots.machine;
    if (w.state.setBack && (bridge !== w.state.bridge || players !== w.state.players)) {
      knownBug("blind-after-the-clock-was-set-back", { issue: ISSUE });
    }
    expect({ bridge, players }, "the-log-is-still-read").toEqual({
      bridge: w.state.bridge,
      players: w.state.players,
    });
  },
});
