// Pass 1. A caller that gives up (the app does after its timeout) does not cut
// an operation short (`host/agent/README.md` "What it can and cannot do"): the
// `server` lock is held until Podman is done, so the next operation never
// begins beside it, and it goes when the operation ends.
import { type Choice, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { BUILDS } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";
import { agentHost } from "./support/host.ts";
import { type LifecycleAct, lifecycleChoice, serverCall } from "./support/server.ts";

type Act =
  | LifecycleAct
  | { readonly op: "give-up"; readonly on: "stop" | "restart" | "addon/start" };

const agent = agentHost();

/** A caller that gives up cuts the operation short: issue #120. */
const ISSUE = "https://github.com/Reidond/stavka/issues/120";

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-callers-give-up",
  maxSteps: 4,
  hosts: { agent },
  choices: (): Choice<Act>[] => [
    lifecycleChoice(1),
    generated<Act>(
      "give-up",
      g.object({
        op: "give-up" as const,
        on: g.element(["stop", "restart", "addon/start"] as const),
      }) as never,
      2,
    ),
  ],
  act(w, action) {
    w.hosts.agent.send(
      action.op === "give-up"
        ? {
            as: "give-up",
            path: `/v1/server/${action.on}`,
            ...(action.on === "addon/start" ? { body: { build: BUILDS[2], wait_seconds: 0 } } : {}),
          }
        : serverCall(action),
    );
  },
  check(w) {
    const snap = w.snapshots.agent;
    const overlapped = snap.podman.calls.filter(
      (call) => call.container === SERVER && call.overlapped,
    );
    if (overlapped.length > 0) knownBug("given-up-operations-stay-exclusive", { issue: ISSUE });
    if (snap.locks.includes("server")) {
      knownBug("given-up-operations-release-the-lock", { issue: ISSUE });
    }
  },
});
