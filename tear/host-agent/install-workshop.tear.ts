// Pass 1. A game server whose unit names the published addon in a server
// configuration loads it from the Workshop and never looks at the directory
// installs go to (`docs/release/server.md`, "What the host agent needs"). An
// install there is refused, says why, and changes nothing: the server is not
// restarted, and no build reads as installed, one from before the unit changed
// included. Start, stop and restart work as on any server.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { BUILDS, type Reply } from "./support/agent.ts";
import type { AddonSource } from "./support/fake-podman.ts";
import { agentHost, type Call } from "./support/host.ts";
import { type LifecycleAct, lifecycleChoice, serverCall } from "./support/server.ts";

/** The three ways to install: the app's, the call that waits, and the agent's CLI. */
type Way = "start" | "wait" | "cli";
type Act =
  | LifecycleAct
  | { readonly op: "install"; readonly way: Way }
  | { readonly op: "unit"; readonly addon: AddonSource };

interface State {
  addon: AddonSource;
  /** Whether an install was asked for while the server loaded builds. */
  installed: boolean;
  restarts: number;
}

const agent = agentHost({ addon: "workshop" });
const body = { build: BUILDS[2], wait_seconds: 0 };
const WAYS: Readonly<Record<Way, Call>> = {
  start: { as: "api", method: "POST", path: "/v1/server/addon/start", body },
  wait: { as: "api", method: "POST", path: "/v1/server/addon", body },
  cli: { as: "cli", args: ["install", body.build, "--wait", "0"] },
};
/** How each way answers an install that is taken, and one that is refused. */
const ANSWERS: Readonly<Record<Way, readonly [taken: number, refused: number]>> = {
  start: [202, 409],
  wait: [200, 409],
  cli: [0, 1],
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-install-workshop",
  maxSteps: 6,
  hosts: { agent },
  state: () => ({ addon: "workshop", installed: false, restarts: 0 }),
  choices: (w): Choice<Act>[] => [
    lifecycleChoice(1),
    choice<Act>({ op: "unit", addon: w.state.addon === "build" ? "workshop" : "build" }, 2),
    ...(["start", "wait", "cli"] as const).map((way) => choice<Act>({ op: "install", way })),
  ],
  act(w, action) {
    const { state } = w;
    if (action.op === "unit") {
      state.addon = action.addon;
      w.hosts.agent.send({ as: "unit", addon: action.addon });
      return;
    }
    if (action.op === "install" && state.addon === "build") {
      state.installed = true;
      state.restarts += 1;
    }
    if (action.op === "lifecycle" && action.action === "restart") state.restarts += 1;
    w.hosts.agent.send(action.op === "install" ? WAYS[action.way] : serverCall(action));
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const { status, body: answer } = raw as Reply;
    if (call.as === "unit") return;
    const way = (Object.keys(WAYS) as ReadonlyArray<Way>).find((key) => same(WAYS[key], call));
    if (way === undefined) {
      expect(status, "lifecycle-works").toEqual(call.as === "api" ? 200 : 0);
      return;
    }
    const refused = w.state.addon === "workshop";
    expect(status, "an-install-there-is-refused").toEqual(ANSWERS[way][refused ? 1 : 0]);
    assert(
      !refused || JSON.stringify(answer).includes("loads the addon from the Workshop"),
      "a-refusal-says-why",
      `an install by ${way} is refused with ${JSON.stringify(answer)}`,
    );
  },
  check(w) {
    const { server, installed, podman } = w.snapshots.agent;
    const { state } = w;
    const build = state.addon === "build" && state.installed ? body.build : null;
    expect(
      {
        source: server.addon_source,
        build: server.addon_build,
        listed: installed,
        restarts: podman.calls.filter((call) => call.op === "restart").length,
      },
      "a-refused-install-changes-nothing",
    ).toEqual({ source: state.addon, build, listed: build, restarts: state.restarts });
  },
});
