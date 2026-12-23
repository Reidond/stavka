// Pass 1. The agent's container is killed and started again (`host/agent/README.md`
// "When the agent stops in the middle"): at rest, while a check runs, while an
// install waits for Podman, or while Podman itself is away. Nothing the
// earlier process was doing holds a lock, counts as running or leaves a check
// container, and the agent reaches Podman once Podman is back.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { BUILDS, type Reply } from "./support/agent.ts";
import { checkCall, type CheckAct, checkChoice, live } from "./support/checks.ts";
import { CHECK_PREFIX } from "./support/fake-podman.ts";
import { agentHost, type Call } from "./support/host.ts";
import { type LifecycleAct, lifecycleChoice, serverCall } from "./support/server.ts";

type Act =
  | CheckAct
  | LifecycleAct
  | { readonly op: "restart"; readonly during: "rest" | "install" | "outage" };

/**
 * The step the agent was last restarted in, and whether a check container may
 * still be there: Podman was away then, and no check has started since.
 */
interface State {
  restarted: number;
  lingering: boolean;
}

const agent = agentHost();

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-restarts",
  maxSteps: 5,
  hosts: { agent },
  state: () => ({ restarted: -1, lingering: false }),
  choices: (): Choice<Act>[] => [
    checkChoice(["sources", "uploaded"], 2),
    lifecycleChoice(1),
    choice<Act>({ op: "restart", during: "rest" }, 2),
    choice<Act>({ op: "restart", during: "install" }),
    choice<Act>({ op: "restart", during: "outage" }),
  ],
  act(w, action) {
    if (action.op === "restart") {
      w.state.restarted = w.step;
      w.state.lingering = action.during === "outage";
      w.hosts.agent.send({
        as: "agent-restart",
        ...(action.during === "install" ? { install: BUILDS[2] } : {}),
        outage: action.during === "outage",
      });
    } else w.hosts.agent.send(action.op === "check" ? checkCall(action) : serverCall(action));
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    if (call.as === "api" && call.path === "/v1/checks" && (raw as Reply).status === 202) {
      w.state.lingering = false;
    }
  },
  check(w) {
    const snap = w.snapshots.agent;
    assert(
      snap.server.state !== null,
      "podman-is-found-again",
      "the agent does not answer for the server although Podman does",
    );
    const running = live(snap).map((run) => run.run);
    const leftovers = snap.podman.containers
      .map((entry) => entry.name)
      .filter(
        (name) =>
          name.startsWith(CHECK_PREFIX) && !running.includes(name.slice(CHECK_PREFIX.length)),
      );
    assert(
      leftovers.length === 0 || w.state.lingering,
      "ended-runs-leave-no-container",
      `${leftovers.join(", ")} outlived the run`,
    );
    if (w.state.restarted !== w.step) return;
    const install = snap.install as { status?: unknown } | null;
    assert(
      snap.locks.length === 0 && running.length === 0 && install?.status !== "running",
      "a-restart-ends-what-ran",
      `after the restart: locks ${snap.locks.join(", ")}; live runs ${running.join(", ")}; install ${String(install?.status)}`,
    );
  },
});
