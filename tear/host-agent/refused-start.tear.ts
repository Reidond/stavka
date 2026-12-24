// Pass 1. A start by hand of a server that does not stay up
// (`host/agent/README.md`, "What it can and cannot do"): the image finds no
// profile, says why and ends a moment after Podman has started it. Podman's
// answer to the start comes before that.
//
// - a-start-that-ends-is-told: `start` and `restart` never answer that the
//   server runs when it is already going down, through the API or the CLI.
import { choice, type Choice, expect, g, generated, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent } from "./support/agent.ts";

/** No issue could be filed: GitHub's sign-in was away on 2026-12-24. The fix follows on this branch. */
const ISSUE = "not filed (branch host/install-falls-back)";

type Act =
  | { readonly op: "profile"; readonly there: boolean }
  | {
      readonly op: "ask";
      readonly action: "start" | "restart";
      readonly via: "api" | "cli";
    };

interface Answer {
  readonly said: string;
  /** The server's state once the image has had the time to refuse. */
  readonly state: string;
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

const agent = host<Agent, Act, Answer | null, null>({
  open: (ctx) => Agent.start(ctx.seed),
  async act(trial, action) {
    if (action.op === "profile") {
      trial.podman.game = action.there ? "connects" : "no-profile";
      return null;
    }
    const answer =
      action.via === "api"
        ? (await trial.request("POST", `/v1/server/${action.action}`)).body
        : (JSON.parse((await trial.cli([action.action])).stdout) as unknown);
    await sleep(500);
    const status = (await trial.request("GET", "/v1/server")).body;
    const state = (body: unknown) => (body as { state: string }).state;
    return { said: state(answer), state: state(status) };
  },
  observe: () => null,
  close: (trial) => trial.close(),
});

export default test<Act, { there: boolean }, { agent: typeof agent }>({
  id: "host-agent-refused-start",
  maxSteps: 6,
  hosts: { agent },
  state: () => ({ there: true }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "profile", there: !w.state.there }, 2),
    generated<Act>(
      "ask",
      g.object({
        op: "ask" as const,
        action: g.element(["start", "restart"] as const),
        via: g.frequency<"api" | "cli">(
          [3, g.constant<"api">("api")],
          [1, g.constant<"cli">("cli")],
        ),
      }) as never,
      3,
    ),
  ],
  act(w, action) {
    if (action.op === "profile") w.state.there = action.there;
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    if ((sent.action as Act).op !== "ask") return;
    const { said, state } = raw as Answer;
    if (said === "running" && state !== "running") {
      knownBug("a-start-that-ends-is-told-as-running", { issue: ISSUE });
    }
    expect(said, "a-start-that-ends-is-told").toEqual(state);
  },
  check() {},
});
