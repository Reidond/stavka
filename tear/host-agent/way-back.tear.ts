// Pass 1. The way back from a bad build (`host/agent/README.md` "The way back
// from a build that does not work"). An install that is waited for ends on
// the new build, or, when the server crashed on it or its bridge did not
// connect where the one before was connected, on the build that ran before,
// after one more restart and never another; an operator who prunes the builds
// meanwhile changes nothing about that, and neither does a server that takes
// longer to stop than the install waits: the wait is for the new process. How a
// build behaves is the test's: the server does it whenever that build is the
// one it loads.
import {
  assert,
  choice,
  type Choice,
  expect,
  g,
  generated,
  knownBug,
  test,
} from "@anomaly/tear/mbt";

import { BUILDS } from "./support/agent.ts";
import type { Game } from "./support/fake-podman.ts";
import { agentHost, type Snap } from "./support/host.ts";
import { type LifecycleAct, serverCall } from "./support/server.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/274";

const BAD = [
  "crashes",
  "crashes-once",
  "crashes-then-connects",
  "crashes-first",
  "unanswered",
  "refused",
] as const satisfies ReadonlyArray<Game>;

/** Those that crash only once they have run for a moment. */
const LATER: ReadonlyArray<Game> = ["crashes-once", "crashes-then-connects"];

/** Whether a server that loads such a build ends up connected, if it is left alone. */
const connectsOn = (game: Game | undefined): boolean =>
  game === "connects" || game === "crashes-then-connects" || game === "crashes-first";

type Build = (typeof BUILDS)[number];
interface InstallAct {
  readonly op: "install";
  readonly build: Build;
  readonly game: Game;
  readonly wait: 0 | 1;
  /** When an operator runs `prune-builds` meanwhile, if one does. */
  readonly pruned: "json" | "restart" | null;
  /** Whether the process that runs before takes its time to stop. */
  readonly slow: boolean;
}
type Act =
  | InstallAct
  | LifecycleAct
  /** The Commander answers nobody: a process that starts from now on does not connect. */
  | { readonly op: "commander-gone" };

interface State {
  games: Partial<Record<Build, Game>>;
  /** The install of this step, and the server as it was before. */
  last: { step: number; install: InstallAct; before: Snap["server"]; restarts: number } | null;
}

const agent = agentHost({ env: { STAVKA_WAY_BACK_SECONDS: "1" } });

const restartsOf = (snap: Snap): number =>
  snap.podman.calls.filter((call) => call.op === "restart").length;

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-way-back",
  maxSteps: 5,
  hosts: { agent },
  state: () => ({ games: {}, last: null }),
  choices(w): Choice<Act>[] {
    const { state, bridge, addon_build: runs } = w.snapshots.agent.server;
    // Mostly another build than the one that runs, and mostly a bad one after a good one.
    const others = BUILDS.filter((build) => build !== runs);
    const good = state === "running" && bridge === "connected" ? 1 : 3;
    return [
      generated<Act>(
        "install",
        g.object({
          op: "install" as const,
          build: g.frequency<Build>([5, g.element(others)], [1, g.element(BUILDS)]),
          game: g.frequency<Game>([good, g.constant<Game>("connects")], [4, g.element(BAD)]),
          wait: g.frequency<0 | 1>([1, g.constant<0 | 1>(0)], [3, g.constant<0 | 1>(1)]),
          pruned: g.frequency<InstallAct["pruned"]>(
            [2, g.constant<InstallAct["pruned"]>(null)],
            [1, g.element(["json", "restart"] as const)],
          ),
          slow: g.frequency<boolean>([2, g.constant(false)], [1, g.constant(true)]),
        }) as never,
        6,
      ),
      choice<Act>({ op: "commander-gone" }),
      choice<Act>({ op: "lifecycle", via: "api", action: "stop" }),
    ];
  },
  act(w, action) {
    if (action.op === "lifecycle") {
      w.hosts.agent.send(serverCall(action));
      return;
    }
    if (action.op === "commander-gone") {
      for (const build of BUILDS) {
        w.state.games[build] = "unanswered";
        w.hosts.agent.send({ as: "game", game: "unanswered", build });
      }
      return;
    }
    const { build, game, pruned, slow } = action;
    // The process after the crash connects a moment later; only an install that waits sees which.
    const wait = game === "crashes-then-connects" ? 1 : action.wait;
    const snap = w.snapshots.agent;
    w.state.games[build] = game;
    w.state.last = {
      step: w.step,
      install: { ...action, wait },
      before: snap.server,
      restarts: restartsOf(snap),
    };
    w.hosts.agent.send({ as: "game", game, build });
    if (slow && snap.server.state === "running") w.hosts.agent.send({ as: "slow-stop" });
    const body = { build, wait_seconds: wait };
    w.hosts.agent.send(
      pruned === null
        ? { as: "api", method: "POST", path: "/v1/server/addon/start", body }
        : { as: "install-pruned", at: pruned, body },
    );
  },
  check(w) {
    const { last, games } = w.state;
    if (last?.step !== w.step) return;
    const { build, game, wait, pruned, slow } = last.install;
    const snap = w.snapshots.agent;
    const install = snap.install as { status: string; message: string | null };
    const old = last.before.addon_build as Build | null;
    const comparable = wait > 0 && old !== null && old !== build && last.before.state === "running";
    const wasConnected = last.before.bridge === "connected";
    const crashes = game.startsWith("crashes");
    const bad = comparable && (crashes || (wasConnected && game !== "connects"));
    // Podman was a while over the restart, and what the server did after it went unseen.
    const unseen = bad
      ? !String(install.message).includes("crashed on it")
      : connectsOn(game) && install.status === "installed";
    if (wait > 0 && (slow || pruned === "restart") && LATER.includes(game) && unseen) {
      knownBug("a-slow-stop-takes-no-wait", { issue: ISSUE });
    }
    expect(
      {
        status: install.status,
        runs: snap.server.addon_build,
        restarts: restartsOf(snap) - last.restarts,
      },
      "a-bad-build-is-left-once",
    ).toEqual(
      bad
        ? { status: "failed", runs: old, restarts: 2 }
        : { status: connectsOn(game) ? "connected" : "installed", runs: build, restarts: 1 },
    );
    // The build that is installed and the one to go back to are both needed until the end.
    expect([...snap.builds].sort(), "nothing-is-pruned-during-an-install").toEqual([...BUILDS]);
    if (!bad) return;
    const message = String(install.message);
    assert(message.includes(`went back to build ${old}`), "the-way-back-is-told", message);
    assert(message.includes("crashed on it") === crashes, "a-crash-is-named", message);
    assert(
      !wasConnected ||
        message.includes(
          connectsOn(games[old]) ? "its bridge connected" : "the build may not be the cause",
        ),
      "how-it-went-back-is-told",
      message,
    );
  },
});
