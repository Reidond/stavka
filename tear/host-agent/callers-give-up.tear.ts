// Pass 1. A caller that gives up (the app does after its timeout) does not cut
// an operation short (`host/agent/README.md` "What it can and cannot do"): the
// `server` lock is held until Podman is done, so the next operation never
// begins beside it, and it goes when the operation ends. An install given up
// in the middle of its wait ends as any other.
import { assert, type Choice, g, generated, test } from "@anomaly/tear/mbt";

import { BUILDS } from "./support/agent.ts";
import { SERVER } from "./support/fake-podman.ts";
import { agentHost } from "./support/host.ts";
import { type LifecycleAct, lifecycleChoice, serverCall } from "./support/server.ts";

type Act =
  | LifecycleAct
  | { readonly op: "give-up"; readonly on: "stop" | "restart" | "addon/start" | "addon" };

const agent = agentHost();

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
        on: g.element(["stop", "restart", "addon/start", "addon"] as const),
      }) as never,
      2,
    ),
  ],
  act(w, action) {
    // The call that waits is given up while its bridge gets no answer.
    if (action.op === "give-up") {
      w.hosts.agent.send({ as: "game", game: action.on === "addon" ? "unanswered" : "connects" });
    }
    w.hosts.agent.send(
      action.op === "give-up"
        ? {
            as: "give-up",
            path: `/v1/server/${action.on}`,
            ...(action.on === "addon/start" ? { body: { build: BUILDS[2], wait_seconds: 0 } } : {}),
            ...(action.on === "addon" ? { body: { build: BUILDS[2], wait_seconds: 1 } } : {}),
          }
        : serverCall(action),
    );
  },
  check(w) {
    const snap = w.snapshots.agent;
    const overlapped = snap.podman.calls.filter(
      (call) => call.container === SERVER && call.overlapped,
    );
    assert(
      overlapped.length === 0,
      "given-up-operations-stay-exclusive",
      `Podman ${overlapped.map((call) => call.op).join(", ")} of ${SERVER} began while another was running`,
    );
    const install = snap.install as { status: string; message: string | null } | null;
    assert(
      install?.status !== "failed",
      "given-up-installs-end",
      `the install is failed: ${String(install?.message)}`,
    );
    assert(
      !snap.locks.includes("server"),
      "given-up-operations-release-the-lock",
      `no server operation runs, but the server lock is held (${snap.locks.join(", ")})`,
    );
  },
});
