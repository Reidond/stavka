// Pass 1. The `server` lock (`host/agent/README.md` "What it can and cannot
// do", "Installing without holding a request open"): start, stop, restart and
// installs, through the API and the CLI, run one at a time, so no Podman
// operation on the server's container begins while another runs; and the
// lock goes when the operation ends. `STAVKA_KEEP_BUILDS=1` makes every
// install prune.
import { assert, type Choice, test } from "@anomaly/tear/mbt";

import type { Reply } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";
import { agentHost, type Call } from "./support/host.ts";
import { underRace } from "./support/race.ts";
import {
  admitted,
  type InstallAct,
  installChoice,
  type LifecycleAct,
  lifecycleChoice,
  serverCall,
} from "./support/server.ts";

type Act = LifecycleAct | InstallAct;

/** Only what the agent cannot tell: the step each admitted operation was sent in. */
interface State {
  admitted: Record<string, number>;
}

const agent = agentHost({ env: { STAVKA_KEEP_BUILDS: "1" } });

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-server-lock",
  maxSteps: 5,
  // The app's request and an operator's CLI command can be on the wire together.
  concurrency: 2,
  hosts: { agent },
  state: () => ({ admitted: {} }),
  choices: (): Choice<Act>[] => [lifecycleChoice(), installChoice()],
  act(w, action) {
    w.hosts.agent.send(serverCall(action));
  },
  reply(w, sent, raw) {
    const reply = raw as Reply;
    if (admitted(sent.action as Call, reply.status)) w.state.admitted[sent.id] = sent.step;
  },
  check(w) {
    return underRace(w.state.admitted, () => {
      const snap = w.snapshots.agent;
      const overlapped = snap.podman.calls.filter(
        (call) => call.container === SERVER && call.overlapped,
      );
      assert(
        overlapped.length === 0,
        "server-ops-exclusive",
        `Podman ${overlapped.map((call) => call.op).join(", ")} of ${SERVER} began while another was running`,
      );
      assert(
        !snap.locks.includes("server"),
        "server-lock-released",
        `no server operation runs, but the server lock is held (${snap.locks.join(", ")})`,
      );
    });
  },
});
