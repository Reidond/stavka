// Pass 1. Server operations leave checks alone (`host/agent/README.md` "What
// it can and cannot do"): a start, stop or restart of the game server, also
// while a check runs, touches only the server's container; a check container
// is only created, started and, once its run ends, removed.
import { assert, type Choice, g, generated, test } from "@anomaly/tear/mbt";

import {
  checkCall,
  type CheckAct,
  checkChoice,
  type ExitAct,
  exitChoice,
  LIVE,
} from "./support/checks.ts";
import { CHECK_PREFIX, SERVER } from "./support/fake-podman.ts";
import { agentHost, type Call } from "./support/host.ts";

type Act =
  | CheckAct
  | ExitAct
  | { readonly op: "server"; readonly action: "start" | "stop" | "restart" };

const agent = agentHost();

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-server-spares-checks",
  maxSteps: 6,
  // A server operation and a check can be on the wire together.
  concurrency: 2,
  hosts: { agent },
  choices: (w): Choice<Act>[] => [
    checkChoice(["sources", "uploaded"], 2),
    ...exitChoice(w.snapshots.agent, undefined, 1),
    generated<Act>(
      "server",
      g.object({
        op: "server" as const,
        action: g.element(["start", "stop", "restart"] as const),
      }) as never,
      3,
    ),
  ],
  act(w, action) {
    let call: Call;
    if (action.op === "check") call = checkCall(action);
    else if (action.op === "exit") call = { as: "exit", run: action.run, outcome: action.outcome };
    else call = { as: "api", method: "POST", path: `/v1/server/${action.action}` };
    w.hosts.agent.send(call);
  },
  check(w) {
    const snap = w.snapshots.agent;
    for (const call of snap.podman.calls) {
      const isCheck = call.container?.startsWith(CHECK_PREFIX) ?? false;
      const allowed =
        call.op === "create"
          ? isCheck
          : call.op === "start"
            ? call.container === SERVER || (isCheck && call.stateBefore === "created")
            : call.op === "remove"
              ? isCheck && call.stateBefore !== "running"
              : call.container === SERVER;
      assert(
        allowed,
        "server-ops-spare-checks",
        `Podman ${call.op} of ${String(call.container)} while it was ${String(call.stateBefore)}`,
      );
    }
    for (const check of snap.podman.checks) {
      const run = snap.runs.find((entry) => `${CHECK_PREFIX}${entry.run}` === check.name);
      if (run === undefined || LIVE.has(String(run.status))) continue;
      assert(check.removed, "check-container-removed", `${check.name} outlived ${run.run}`);
    }
  },
});
