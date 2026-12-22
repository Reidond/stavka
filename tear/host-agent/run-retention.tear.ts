// Pass 1. The host keeps the newest 100 check runs (`host/agent/README.md`
// "Data directory"): however many the data directory held, a new check leaves
// no more than that, records and results alike, and the new one is among them.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import { checkCall, type CheckAct, checkChoice, live } from "./support/checks.ts";
import { agentHost } from "./support/host.ts";

const KEPT = 100;

const agent = agentHost({ oldRuns: KEPT + 20 });

export default test<CheckAct, undefined, { agent: typeof agent }>({
  id: "host-agent-run-retention",
  maxSteps: 1,
  hosts: { agent },
  choices: (): Choice<CheckAct>[] => [checkChoice()],
  act(w, action) {
    w.hosts.agent.send(checkCall(action));
  },
  check(w) {
    const snap = w.snapshots.agent;
    if (live(snap).length === 0) return;
    expect(snap.kept, "old-runs-go").toEqual({ runs: KEPT, results: KEPT });
    assert(snap.runs.length === 20, "newest-runs-listed", `${snap.runs.length} runs are listed`);
  },
});
