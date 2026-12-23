// Pass 1. What the status says of a game server whose process is gone
// (`packages/host-api/src/schemas.ts`, `ServerState`: `failed` is one that
// exited non-zero): one that was stopped, or that ended with code 0, is
// `stopped`; one that crashed, or that the kernel ended because its memory ran
// out, is `failed`. Podman reports the last with the exit code of a stop that
// took too long (137) and `OOMKilled`.
import { choice, type Choice, expect, host, knownBug, test } from "@anomaly/tear/mbt";

import { Agent } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";

const ENDS = {
  exits: { code: 0, oom: false, state: "stopped" },
  crashes: { code: 139, oom: false, state: "failed" },
  "runs out of memory": { code: 137, oom: true, state: "failed" },
} as const;
type End = keyof typeof ENDS;

type Act =
  | { readonly op: "ask"; readonly action: "start" | "stop" | "restart" }
  | { readonly op: "end"; readonly how: End };

const agent = host<Agent, Act, number, { readonly state: unknown; readonly runs: boolean }>({
  open: (ctx) => Agent.start(ctx.seed),
  async act(trial, action) {
    if (action.op === "end") {
      trial.podman.endServer(ENDS[action.how].code, ENDS[action.how].oom);
      return 0;
    }
    return (await trial.request("POST", `/v1/server/${action.action}`)).status;
  },
  async observe(trial) {
    const status = await trial.request("GET", "/v1/server");
    return {
      state: (status.body as { state?: unknown }).state,
      runs: trial.podman.container(SERVER)?.state === "running",
    };
  },
  close: (trial) => trial.close(),
});

export default test<Act, { expected: string }, { agent: typeof agent }>({
  id: "host-agent-server-ends",
  maxSteps: 8,
  hosts: { agent },
  state: () => ({ expected: "stopped" }),
  choices: (w): Choice<Act>[] => [
    ...(["start", "stop", "restart"] as const).map((action) => choice<Act>({ op: "ask", action })),
    ...(w.snapshots.agent.runs
      ? (Object.keys(ENDS) as ReadonlyArray<End>).map((how) => choice<Act>({ op: "end", how }, 2))
      : []),
  ],
  act(w, action) {
    if (action.op === "end") w.state.expected = ENDS[action.how].state;
    else if (action.action !== "stop") w.state.expected = "running";
    // Stopping a server that has already ended changes nothing.
    else if (w.snapshots.agent.runs) w.state.expected = "stopped";
    w.hosts.agent.send(action);
  },
  check(w) {
    const { state } = w.snapshots.agent;
    if (w.state.expected === "failed" && state === "stopped") {
      knownBug("a-server-that-died-is-failed", {
        issue: "https://github.com/Reidond/stavka/issues/195",
      });
    }
    expect(state, "the-end-is-told").toEqual(w.state.expected);
  },
});
