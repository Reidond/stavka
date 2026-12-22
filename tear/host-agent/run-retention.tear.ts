// Pass 1. The host keeps the newest 100 check runs (`host/agent/README.md`
// "Data directory"): however many the data directory held, a new check leaves
// no more than that, records and results alike, and the new one is among them.
// The oldest run left a container that Podman refuses to remove at first: a
// container is known by its run, so while it is there the record stays too.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { checkCall, type CheckAct, checkChoice, live } from "./support/checks.ts";
import { agentHost } from "./support/host.ts";

const KEPT = 100;

type Act = CheckAct | { readonly op: "removable" };

/** Whether Podman removes check containers now, and did so when the check started. */
interface State {
  removable: boolean;
  cleared: boolean;
}

const agent = agentHost({ oldRuns: KEPT + 20, leftover: true });

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-run-retention",
  maxSteps: 2,
  hosts: { agent },
  state: () => ({ removable: false, cleared: false }),
  choices: (w): Choice<Act>[] => [
    ...(live(w.snapshots.agent).length === 0 ? [checkChoice()] : []),
    ...(w.state.removable ? [] : [choice<Act>({ op: "removable" })]),
  ],
  act(w, action) {
    if (action.op === "removable") {
      w.state.removable = true;
      w.hosts.agent.send({ as: "fault", failRemove: false });
      return;
    }
    w.state.cleared = w.state.removable;
    w.hosts.agent.send(checkCall(action));
  },
  check(w) {
    const snap = w.snapshots.agent;
    assert(
      snap.kept.strays === 0,
      "a-container-keeps-its-run",
      `${snap.kept.strays} check container(s) have no run record`,
    );
    if (live(snap).length === 0) return;
    assert(snap.runs.length === 20, "newest-runs-listed", `${snap.runs.length} runs are listed`);
    if (!w.state.cleared) return;
    expect(snap.kept, "old-runs-go").toEqual({ runs: KEPT, results: KEPT, strays: 0 });
  },
});
