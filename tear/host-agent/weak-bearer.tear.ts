// Pass 1. The secret the agent is given (`host/agent/README.md`, "Podman
// secret `stavka-host-agent-bearer`": required for `serve`): the command that
// makes it can fail and leave an empty secret, and an operator can type a short
// one. The agent can restart the live server, so it does not serve then.
//
// - no-weak-bearer: the agent serves with a bearer of 64 characters and ends,
//   saying what is wrong, with one that is empty, blank or short.
import { type Choice, choice, expect, host, test } from "@anomaly/tear/mbt";

import { Agent } from "./support/agent.ts";

const BEARERS = { empty: "", blank: "  \n", short: "letmein", whole: "5e".repeat(32) } as const;
type Kind = keyof typeof BEARERS;

interface Act {
  readonly op: "serve";
  readonly bearer: Kind;
}

const agent = host<bigint, Act, string, null>({
  open: (ctx) => Promise.resolve(ctx.seed),
  async act(seed, action) {
    try {
      const started = await Agent.start(seed, { bearer: BEARERS[action.bearer] });
      await started.close();
      return "serves";
    } catch (error) {
      return /exited with [1-9]\d*:.*bearer/is.test(String(error)) ? "refuses" : "hangs";
    }
  },
  observe: () => Promise.resolve(null),
  close: () => Promise.resolve(),
});

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-weak-bearer",
  maxSteps: 2,
  hosts: { agent },
  choices: (): Choice<Act>[] =>
    (Object.keys(BEARERS) as ReadonlyArray<Kind>).map((bearer) =>
      choice<Act>({ op: "serve", bearer }),
    ),
  act(w, action) {
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    const { bearer } = sent.action as Act;
    expect([bearer, raw], "no-weak-bearer").toEqual([
      bearer,
      bearer === "whole" ? "serves" : "refuses",
    ]);
  },
});
