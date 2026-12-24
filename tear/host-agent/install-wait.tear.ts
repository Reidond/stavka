// Pass 1. How long an install waits and what it ends as
// (`host/agent/README.md` "What the game server image provides", "The
// bridge's state"; `packages/host-api/README.md`, `installAddon`). The bridge
// of each new server process connects, gets no answer, is refused and stops
// for good, or is not there.
//
// - ends-as-its-bridge: an install is `connected` only when the bridge of the
//   server process it started connected, and `installed` otherwise, with the
//   reason in `message` when that bridge stopped.
// - waits-as-asked: it waits `wait_seconds` for a bridge that may still
//   connect, and ends sooner for one that connected or stopped.
// - bridge-of-this-process: the status shows the bridge of the current server
//   process, never what an earlier one said.
import { type Choice, expect, g, generated, host, test } from "@anomaly/tear/mbt";

import { Agent, BUILDS, type Reply } from "./support/agent.ts";
import type { Game } from "./support/fake-podman.ts";

/** The crashes are `install-truth.tear.ts`'s and `way-back.tear.ts`'s, the other ends `build-that-ends.tear.ts`'s. */
type Up = Exclude<Game, `crashes${string}` | "ends" | "no-profile">;
const GAMES: ReadonlyArray<Up> = ["connects", "unanswered", "refused", "no-addon"];
const STATE: Record<Up, string> = {
  connects: "connected",
  unanswered: "connecting",
  refused: "stopped",
  "no-addon": "unknown",
};
/** The wait each install asks for: long where it must not be waited out, short where it is. */
const WAIT_SECONDS: Record<Up, number> = {
  connects: 5,
  refused: 5,
  unanswered: 1,
  "no-addon": 1,
};
/** Over an install's wait: the restart, the agent's poll every 2 s and a busy machine. */
const SLACK_MS = 3500;

type Act =
  | { readonly op: "install"; readonly game: Up; readonly build: string }
  | { readonly op: "restart"; readonly game: Up };

/** An install as it ended; its wait in words, so that two runs compare equal. */
interface Ended {
  readonly status: unknown;
  readonly reason: boolean;
  readonly waited: "less" | "as asked" | "longer";
}

const endOf = (game: Up): Ended => ({
  status: game === "connects" ? "connected" : "installed",
  reason: game === "refused",
  waited: game === "connects" || game === "refused" ? "less" : "as asked",
});

interface Snap {
  readonly bridge: unknown;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const install = async (trial: Agent, build: string, seconds: number): Promise<Ended | Reply> => {
  const started = await trial.request("POST", "/v1/server/addon/start", {
    body: { build, wait_seconds: seconds },
  });
  if (started.status !== 202) return started;
  const giveUp = Date.now() + seconds * 1000 + SLACK_MS + 500;
  for (;;) {
    const reply = await trial.request("GET", "/v1/server/addon");
    const { install: record } = reply.body as {
      install: { status: string; message: string | null; waited_ms: number | null };
    };
    if (record.status !== "running" || Date.now() > giveUp) {
      const waited = record.waited_ms ?? Number.POSITIVE_INFINITY;
      return {
        status: record.status,
        reason: record.message !== null,
        waited:
          waited < seconds * 1000
            ? "less"
            : waited <= seconds * 1000 + SLACK_MS
              ? "as asked"
              : "longer",
      };
    }
    await sleep(50);
  }
};

const agent = host<Agent, Act, Ended | Reply, Snap>({
  // The way back has a wait of its own, and a model: `way-back.tear.ts`.
  open: (ctx) => Agent.start(ctx.seed, { env: { STAVKA_WAY_BACK_SECONDS: "0" } }),
  async act(trial, action) {
    trial.podman.game = action.game;
    if (action.op === "install") {
      return install(trial, action.build, WAIT_SECONDS[action.game]);
    }
    const reply = await trial.request("POST", "/v1/server/restart");
    return { status: reply.status, body: null };
  },
  async observe(trial) {
    const status = await trial.request("GET", "/v1/server");
    const { bridge } = status.body as { bridge: { state: unknown } | null };
    return { bridge: bridge?.state ?? null };
  },
  close: (trial) => trial.close(),
});

export default test<Act, { game: Up | null }, { agent: typeof agent }>({
  id: "host-agent-install-wait",
  maxSteps: 3,
  hosts: { agent },
  // What the last server process was told to do; the stand-in never says it.
  state: () => ({ game: null }),
  choices: (): Choice<Act>[] => [
    generated<Act>(
      "install",
      g.object({
        op: "install" as const,
        game: g.element(GAMES),
        build: g.element(BUILDS),
      }) as never,
      2,
    ),
    generated<Act>(
      "restart",
      g.object({ op: "restart" as const, game: g.element(GAMES) }) as never,
    ),
  ],
  act(w, action) {
    w.state.game = action.game;
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    const action = sent.action as Act;
    if (action.op !== "install") return;
    const { waited, ...ended } = raw as Ended;
    const due = endOf(action.game);
    expect(ended, "ends-as-its-bridge").toEqual({ status: due.status, reason: due.reason });
    expect(waited, "waits-as-asked").toEqual(due.waited);
  },
  check(w) {
    if (w.state.game === null) return;
    expect(w.snapshots.agent.bridge, "bridge-of-this-process").toEqual(STATE[w.state.game]);
  },
});
