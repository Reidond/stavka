// Pass 1. A game server whose unit names the published addon in a server
// configuration loads it from the Workshop and never looks at the directory
// installs go to (`docs/release/server.md`, "What the host agent needs"). An
// install there is refused, says why, and changes nothing: the server is not
// restarted, and no build reads as installed. Start, stop and restart work.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { BUILDS, type Reply } from "./support/agent.ts";
import { agentHost, type Call } from "./support/host.ts";
import { type LifecycleAct, lifecycleChoice, serverCall } from "./support/server.ts";

/** The three ways to install: the app's, the call that waits, and the agent's CLI. */
type Way = "start" | "wait" | "cli";
type Act = LifecycleAct | { readonly op: "install"; readonly way: Way };

const agent = agentHost({ addon: "workshop" });
const body = { build: BUILDS[2], wait_seconds: 0 };
const WAYS: Readonly<Record<Way, Call>> = {
  start: { as: "api", method: "POST", path: "/v1/server/addon/start", body },
  wait: { as: "api", method: "POST", path: "/v1/server/addon", body },
  cli: { as: "cli", args: ["install", body.build, "--wait", "0"] },
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export default test<Act, { restarts: number }, { agent: typeof agent }>({
  id: "host-agent-install-workshop",
  maxSteps: 4,
  hosts: { agent },
  state: () => ({ restarts: 0 }),
  choices: (): Choice<Act>[] => [
    lifecycleChoice(1),
    ...(["start", "wait", "cli"] as const).map((way) => choice<Act>({ op: "install", way })),
  ],
  act(w, action) {
    if (action.op === "lifecycle" && action.action === "restart") w.state.restarts += 1;
    w.hosts.agent.send(action.op === "install" ? WAYS[action.way] : serverCall(action));
  },
  reply(_w, sent, raw) {
    const call = sent.action as Call;
    const { status, body: answer } = raw as Reply;
    const way = Object.entries(WAYS).find(([, install]) => same(install, call))?.[0];
    if (way === undefined) {
      assert(status === (call.as === "api" ? 200 : 0), "lifecycle-works", `answered ${status}`);
      return;
    }
    const refused = way === "cli" ? status === 1 : status === 409;
    if (!refused) {
      knownBug("an-install-there-is-refused", {
        issue: "https://github.com/Reidond/stavka/issues/211",
      });
    }
    assert(refused, "an-install-there-is-refused", `an install by ${way} is answered ${status}`);
    assert(
      JSON.stringify(answer).includes("Workshop"),
      "a-refusal-says-why",
      `an install by ${way} is refused with ${JSON.stringify(answer)}`,
    );
  },
  check(w) {
    const { server, install, podman } = w.snapshots.agent;
    const restarts = podman.calls.filter((call) => call.op === "restart").length;
    assert(
      server.addon_build === null && install === null && restarts === w.state.restarts,
      "a-refused-install-changes-nothing",
      `build ${String(server.addon_build)} reads as installed, ${restarts} restarts of which ${w.state.restarts} asked for, install ${JSON.stringify(install)}`,
    );
  },
});
