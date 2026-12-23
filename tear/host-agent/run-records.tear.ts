// Pass 1. What a check run records (`host/README.md` "Check scenarios and
// limits", `host/agent/README.md`, `packages/host-api/README.md`): its
// scenario is one of the list, with that scenario's kind and limit, and once
// its container ends the run's status is what the result says (no result file
// or an unreadable one is `blocked`). Its command is given the scenario's limit,
// inside the agent's own wait, so a check that is too slow still says what it saw.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import { SCENARIOS, type Scenario } from "./support/agent.ts";
import {
  checkCall,
  type CheckAct,
  checkChoice,
  type ExitAct,
  exitChoice,
  LIVE,
  RECORDED,
} from "./support/checks.ts";
import { CHECK_PREFIX } from "./support/fake-podman.ts";
import { agentHost } from "./support/host.ts";

type Act = CheckAct | ExitAct;

const agent = agentHost();

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-run-records",
  maxSteps: 5,
  hosts: { agent },
  choices: (w): Choice<Act>[] => [checkChoice(), ...exitChoice(w.snapshots.agent, undefined, 3)],
  act(w, action) {
    w.hosts.agent.send(
      action.op === "check"
        ? checkCall(action)
        : { as: "exit", run: action.run, outcome: action.outcome },
    );
  },
  check(w) {
    const snap = w.snapshots.agent;
    for (const run of snap.runs) {
      const spec = SCENARIOS[run.scenario as Scenario];
      assert(
        spec !== undefined,
        "run-agrees-with-list",
        `${run.run} has scenario ${String(run.scenario)}`,
      );
      expect(
        { run: run.run, kind: run.kind, timeout_seconds: run.timeout_seconds },
        "run-agrees-with-list",
      ).toEqual({ run: run.run, kind: spec.kind, timeout_seconds: spec.limit });
    }
    for (const check of snap.podman.checks) {
      const run = snap.runs.find((entry) => `${CHECK_PREFIX}${entry.run}` === check.name);
      if (run === undefined) continue;
      const command = check.create?.command ?? [];
      expect(
        [command[1], command[command.indexOf("--timeout") + 1]],
        "command-has-the-scenarios-limit",
      ).toEqual([String(run.scenario), String(run.timeout_seconds)]);
      if (LIVE.has(String(run.status)) || check.outcome === null) continue;
      expect({ run: run.run, status: run.status }, "status-from-result").toEqual({
        run: run.run,
        status: RECORDED[check.outcome],
      });
    }
  },
});
