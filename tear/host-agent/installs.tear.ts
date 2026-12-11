// Pass 1. Installs (`host/agent/README.md` "Installing without holding a
// request open", "Builds and retention"; `packages/host-api/README.md`): an
// install is admitted (202), refused while the server lock is held (409
// `BUSY`), or refused for a build that is not there (404 `BUILD_NOT_FOUND`),
// and the CLI exits 0 or names its error; an admitted install ends, and unless
// it failed, the server records its build. `STAVKA_KEEP_BUILDS=1` makes every
// install prune, so an older build can be gone by the time it is asked for.
import { assert, type Choice, expect, test } from "@anomaly/tear/mbt";

import { codeOf, type Reply } from "./support/agent.ts";
import { MISSING_BUILD } from "./support/checks.ts";
import { agentHost, type Call } from "./support/host.ts";
import {
  type InstallAct,
  installChoice,
  type LifecycleAct,
  lifecycleChoice,
  serverCall,
} from "./support/server.ts";

type Act = LifecycleAct | InstallAct;

const agent = agentHost({ env: { STAVKA_KEEP_BUILDS: "1" } });

export default test<Act, undefined, { agent: typeof agent }>({
  id: "host-agent-installs",
  maxSteps: 5,
  concurrency: 2,
  hosts: { agent },
  choices: (): Choice<Act>[] => [installChoice(3), lifecycleChoice(1)],
  act(w, action) {
    w.hosts.agent.send(serverCall(action));
  },
  reply(w, sent, raw) {
    const reply = raw as Reply;
    const call = sent.action as Call;
    if (call.as === "cli") {
      if (call.args[0] !== "install") return;
      // The CLI prints one JSON document and exits 0, or names its error on stderr and exits 1.
      assert(
        reply.status === 0 || reply.status === 1,
        "install-answer",
        `host-agent ${call.args.join(" ")} exited ${reply.status}`,
      );
      return;
    }
    if (call.as !== "api" || call.path !== "/v1/server/addon/start") return;
    const build = (call.body as { build: string }).build;
    const gone = build === MISSING_BUILD || !w.snapshots.agent.builds.includes(build);
    const code = codeOf(reply);
    assert(
      reply.status === 202 ||
        (reply.status === 409 && code === "BUSY") ||
        (reply.status === 404 && code === "BUILD_NOT_FOUND" && gone),
      "install-answer",
      `installing ${build} was answered ${reply.status} ${JSON.stringify(reply.body)}`,
    );
  },
  check(w) {
    const snap = w.snapshots.agent;
    const install = snap.install as { status?: unknown; build?: unknown } | null;
    if (install === null) return;
    assert(
      install.status !== "running",
      "install-recorded",
      `the install of ${String(install.build)} is still running at quiet`,
    );
    if (install.status !== "failed") {
      expect(snap.server.addon_build, "install-recorded").toEqual(install.build);
    }
  },
});
