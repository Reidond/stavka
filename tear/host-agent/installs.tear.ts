// Pass 1. Installs (`host/agent/README.md` "Installing without holding a
// request open", "Builds and retention"; `packages/host-api/README.md`): an
// install is admitted (202), refused while the server lock is held (409
// `BUSY`), or refused for a build that is not there (404 `BUILD_NOT_FOUND`),
// and the CLI exits 0 or names its error; an admitted install ends, and unless
// it failed, the server records its build. `STAVKA_KEEP_BUILDS=1` makes every
// install prune, so an older build can be gone by the time it is asked for.
import { assert, type Choice, expect, knownBug, test } from "@anomaly/tear/mbt";

import { TEMP_COLLISION, TEMP_COLLISION_ISSUE } from "../support/known-bugs.ts";
import { codeOf, type Reply } from "./support/agent.ts";
import { MISSING_BUILD } from "./support/checks.ts";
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

/** Only what the agent cannot tell: when each admitted operation was sent, and how many each step sent. */
interface State {
  admitted: Record<string, number>;
  sentByStep: Record<string, number>;
}

const agent = agentHost({ env: { STAVKA_KEEP_BUILDS: "1" } });

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-installs",
  maxSteps: 5,
  concurrency: 2,
  hosts: { agent },
  state: () => ({ admitted: {}, sentByStep: {} }),
  choices: (): Choice<Act>[] => [installChoice(3), lifecycleChoice(1)],
  act(w, action) {
    w.state.sentByStep[w.step] = (w.state.sentByStep[w.step] ?? 0) + 1;
    w.hosts.agent.send(serverCall(action));
  },
  reply(w, sent, raw) {
    const reply = raw as Reply;
    const call = sent.action as Call;
    // Recorded before anything is judged, so that a failure the race caused is known as such.
    if (admitted(call, reply.status)) w.state.admitted[sent.id] = sent.step;
    return underRace(w.state.admitted, () => {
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
      if (
        reply.status === 500 &&
        codeOf(reply) === "INTERNAL" &&
        (w.state.sentByStep[sent.step] ?? 0) > 1
      ) {
        // Two operations of one round both got past the lock and wrote one file at once.
        knownBug(TEMP_COLLISION, { issue: TEMP_COLLISION_ISSUE });
      }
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
    });
  },
  check(w) {
    return underRace(w.state.admitted, () => {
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
    });
  },
});
