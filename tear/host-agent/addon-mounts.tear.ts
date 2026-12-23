// Pass 1. What a check container gets to play (`host/agent/README.md` "What it
// can and cannot do"): the addon under test at `/addons/Stavka` and the
// development-only one at `/addons/StavkaTools`, both read-only, whichever
// build and scenario were asked for.
import { assert, type Choice, test } from "@anomaly/tear/mbt";

import { BUILDS } from "./support/agent.ts";
import {
  checkCall,
  type CheckAct,
  checkChoice,
  type ExitAct,
  exitChoice,
} from "./support/checks.ts";
import { agentHost } from "./support/host.ts";

type Act = CheckAct | ExitAct;

const agent = agentHost({ tools: true });

export default test<Act, Record<string, never>, { agent: typeof agent }>({
  id: "host-agent-addon-mounts",
  maxSteps: 6,
  hosts: { agent },
  state: () => ({}),
  choices: (w): Choice<Act>[] => [
    checkChoice(["sources", "uploaded"], 3),
    ...exitChoice(w.snapshots.agent, ["passed", "failed"]),
  ],
  act(w, action) {
    w.hosts.agent.send(
      action.op === "check"
        ? checkCall(action)
        : { as: "exit", run: action.run, outcome: action.outcome },
    );
  },
  check(w) {
    // Every check container of the trial, the removed ones too.
    for (const container of w.snapshots.agent.podman.checks) {
      const at = (destination: string) =>
        container.create?.mounts?.find((mount) => mount.destination === destination);
      const readOnly = (destination: string) =>
        at(destination)?.options?.some((option) => option === "ro") === true;
      const tested = String(at("/addons/Stavka")?.source);
      assert(
        (tested.endsWith("/sources") || tested.endsWith(`/builds/${BUILDS[0]}`)) &&
          readOnly("/addons/Stavka"),
        "addon-under-test-mounted",
        `${container.name} has ${JSON.stringify(at("/addons/Stavka"))}`,
      );
      assert(
        String(at("/addons/StavkaTools")?.source).endsWith("/tools") &&
          readOnly("/addons/StavkaTools"),
        "development-addon-mounted",
        `${container.name} has ${JSON.stringify(at("/addons/StavkaTools"))}`,
      );
    }
  },
});
