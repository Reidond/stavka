// Pass 1. An install whose record says that it is over is over
// (`host/agent/README.md` "Installing without holding a request open"): the
// server takes the next operation. The Host page and `stavka host install`
// offer it as soon as they read that end. `STAVKA_KEEP_BUILDS=0` and builds as
// large as the real addon give the install old builds to remove at its end.
import { choice, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { BUILDS, type Reply } from "./support/agent.ts";
import { agentHost, type Call } from "./support/host.ts";

type Act = Extract<Call, { readonly as: "install-then" }>;

const agent = agentHost({ env: { STAVKA_KEEP_BUILDS: "0" }, buildFiles: 300 });

// The one build the first install keeps.
const build = BUILDS[2];
/** What the next operation answers when the server is free. */
const ANSWERS: Readonly<Record<string, number>> = {
  "/v1/server/restart": 200,
  "/v1/server/stop": 200,
  "/v1/server/addon/start": 202,
};

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-install-over",
  maxSteps: 2,
  hosts: { agent },
  choices: (): Choice<Act>[] =>
    Object.keys(ANSWERS).map((path) =>
      choice<Act>({ as: "install-then", build, path, body: { build, wait_seconds: 0 } }),
    ),
  act(w, action) {
    w.hosts.agent.send(action);
  },
  reply(_w, sent, raw) {
    const { status } = raw as Reply;
    if (status === 409)
      knownBug("an-install-over-is-over", {
        issue: "https://github.com/Reidond/stavka/issues/193",
      });
    expect(status, "an-install-over-is-over").toEqual(ANSWERS[(sent.action as Act).path] ?? 0);
  },
});
