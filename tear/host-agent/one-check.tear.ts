// Pass 1. One check at a time (`host/agent/README.md` "What it can and cannot
// do"): a check request while a run is live is refused 409 `BUSY`, never two
// runs or two check containers are live together, and the `check` lock goes
// when the run ends, however its container ended or failed to start.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import type { Reply } from "./support/agent.ts";
import {
  checkCall,
  type CheckAct,
  checkChoice,
  type ExitAct,
  exitChoice,
  live,
} from "./support/checks.ts";
import { CHECK_PREFIX } from "./support/fake-podman.ts";
import { agentHost, type Call } from "./support/host.ts";
import { underRace } from "./support/race.ts";

type Act = CheckAct | ExitAct | { readonly op: "podman"; readonly failCreate: boolean };

/**
 * Only what a reply cannot be judged without: the step a check container was
 * ended in, the run that was live before the step's requests went out, and
 * the step each run was admitted in.
 */
interface State {
  exitStep: number;
  liveBefore: { step: number; run: string | null };
  admitted: Record<string, number>;
}

const agent = agentHost();

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-one-check",
  maxSteps: 6,
  // Two requests of one round are on the wire together, as the app's and the CLI's can be.
  concurrency: 2,
  hosts: { agent },
  state: () => ({ exitStep: -1, liveBefore: { step: -1, run: null }, admitted: {} }),
  choices: (w): Choice<Act>[] => [
    checkChoice(["sources", "uploaded"], 3),
    ...exitChoice(w.snapshots.agent),
    choice<Act>({ op: "podman", failCreate: true }),
    choice<Act>({ op: "podman", failCreate: false }),
  ],
  act(w, action) {
    if (w.state.liveBefore.step !== w.step) {
      w.state.liveBefore = { step: w.step, run: live(w.snapshots.agent)[0]?.run ?? null };
    }
    let call: Call;
    if (action.op === "check") call = checkCall(action);
    else if (action.op === "exit") {
      w.state.exitStep = w.step;
      call = { as: "exit", run: action.run, outcome: action.outcome };
    } else call = { as: "fault", failCreate: action.failCreate };
    w.hosts.agent.send(call);
  },
  reply(w, sent, raw) {
    return underRace(w.state.admitted, () => {
      const reply = raw as Reply;
      const call = sent.action as Call;
      if (call.as !== "api" || reply.status !== 202) return;
      const runId = (reply.body as { run_id?: unknown } | null)?.run_id;
      if (typeof runId === "string") w.state.admitted[runId] = sent.step;
      // A run ends only when the test ends its container: without that in
      // this step, a run seen before the request still holds the slot.
      const before = w.state.liveBefore;
      assert(
        w.state.exitStep === sent.step || before.step !== sent.step || before.run === null,
        "one-check-at-a-time",
        `a check was admitted while ${String(before.run)} was running`,
      );
    });
  },
  check(w) {
    return underRace(w.state.admitted, () => {
      const snap = w.snapshots.agent;
      const running = live(snap);
      const containers = snap.podman.containers.filter(
        (container) => container.name.startsWith(CHECK_PREFIX) && container.state !== "exited",
      );
      assert(
        running.length <= 1 && containers.length <= 1,
        "one-check-at-a-time",
        `runs ${running.map((run) => run.run).join(", ")} and containers ${containers
          .map((container) => container.name)
          .join(", ")} are live at once`,
      );
      assert(
        running.length > 0 || !snap.locks.includes("check"),
        "check-lock-released",
        `no check runs, but the check lock is held (${snap.locks.join(", ")})`,
      );
    });
  },
});
