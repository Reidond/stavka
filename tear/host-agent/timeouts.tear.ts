// Pass 1. A check that does not end in time (`host/agent/README.md` "Check
// scenarios and limits"): with `STAVKA_CHECK_TIMEOUT_SECONDS` set, the agent
// waits that long for the container, then records `timeout`. One second
// here, so that a trial sees runs end by themselves; a trial ends once one has.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { LIVE, live } from "./support/checks.ts";
import { agentHost, type Call } from "./support/host.ts";

const WAIT_SECONDS = 1;
/** How long past its wait a run may still be live: the agent's poll and removal, generously. */
const SLACK_MS = 3000;

type Act =
  | { readonly op: "check"; readonly scenario: "smoke" | "compile" }
  | { readonly op: "exit"; readonly run: string }
  | { readonly op: "wait"; readonly ms: number };

/** Per run: how much time the test let pass since it was admitted, and whether the test ended it. */
interface State {
  runs: Record<string, { waitedMs: number; exited: boolean }>;
}

const agent = agentHost({ env: { STAVKA_CHECK_TIMEOUT_SECONDS: String(WAIT_SECONDS) } });

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-timeouts",
  maxSteps: 4,
  hosts: { agent },
  state: () => ({ runs: {} }),
  choices(w): Choice<Act>[] {
    // A run the agent ended by itself was seen through: the trial has shown what it is for.
    const timedOut = w.snapshots.agent.runs.some(
      (run) => !LIVE.has(String(run.status)) && w.state.runs[run.run]?.exited === false,
    );
    if (timedOut) return [];
    const running = live(w.snapshots.agent);
    // Mostly a check when none runs, and mostly time passing while one does.
    const idle = running.length === 0;
    const out: Choice<Act>[] = [
      choice<Act>({ op: "check", scenario: "smoke" }, idle ? 4 : 1),
      choice<Act>({ op: "check", scenario: "compile" }, idle ? 2 : 1),
      choice<Act>({ op: "wait", ms: 700 }),
      choice<Act>({ op: "wait", ms: 1500 }, idle ? 1 : 4),
    ];
    for (const run of running) out.push(choice<Act>({ op: "exit", run: run.run }));
    return out;
  },
  act(w, action) {
    for (const run of w.snapshots.agent.runs) {
      w.state.runs[run.run] ??= { waitedMs: 0, exited: false };
    }
    let call: Call;
    switch (action.op) {
      case "check":
        call = {
          as: "api",
          method: "POST",
          path: "/v1/checks",
          body: { kind: action.scenario, scenario: action.scenario },
        };
        break;
      case "exit": {
        const entry = w.state.runs[action.run];
        if (entry !== undefined) entry.exited = true;
        call = { as: "exit", run: action.run, outcome: "passed" };
        break;
      }
      case "wait":
        for (const entry of Object.values(w.state.runs)) entry.waitedMs += action.ms;
        call = { as: "wait", ms: action.ms };
        break;
    }
    w.hosts.agent.send(call);
  },
  check(w) {
    const snap = w.snapshots.agent;
    for (const run of snap.runs) {
      const entry = w.state.runs[run.run] ?? { waitedMs: 0, exited: false };
      if (LIVE.has(String(run.status))) {
        assert(
          entry.waitedMs <= WAIT_SECONDS * 1000 + SLACK_MS,
          "run-ends-at-its-wait",
          `${run.run} is still ${String(run.status)} ${entry.waitedMs} ms after it was admitted`,
        );
      } else if (!entry.exited) {
        // Nothing ended its container: the agent's wait did.
        expect({ run: run.run, status: run.status }, "unended-run-is-timeout").toEqual({
          run: run.run,
          status: "timeout",
        });
      }
    }
  },
});
