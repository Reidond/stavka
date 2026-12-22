// Pass 1. What an install says (`host/agent/README.md` "Installing without
// holding a request open", "The bridge's state"): `connected` only when the
// game process it started connected, whatever the process before it was still
// writing to the log as it ended; and a server that did not stay up is named.
import { choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import type { Game } from "./support/fake-podman.ts";
import { agentHost } from "./support/host.ts";
import { type InstallAct, installChoice, serverCall } from "./support/server.ts";

type Act = InstallAct | { readonly op: "game"; readonly game: Game };

/** What the server's next process does, and what the last installed one did. */
interface State {
  game: Game;
  installed: { step: number; game: Game } | null;
}

const agent = agentHost();

/** An install speaks for the process it replaced, and is silent about a crash: issue #122. */
const ISSUE = "https://github.com/Reidond/stavka/issues/122";

export default test<Act, State, { agent: typeof agent }>({
  id: "host-agent-install-truth",
  maxSteps: 5,
  hosts: { agent },
  state: () => ({ game: "connects", installed: null }),
  choices: (w): Choice<Act>[] => [
    installChoice(4),
    ...(["connects", "no-addon", "crashes"] as const)
      .filter((game) => game !== w.state.game)
      .map((game) => choice<Act>({ op: "game", game })),
  ],
  act(w, action) {
    if (action.op === "game") {
      w.state.game = action.game;
      w.hosts.agent.send({ as: "game", game: action.game });
      return;
    }
    if (action.build !== "missing") w.state.installed = { step: w.step, game: w.state.game };
    w.hosts.agent.send(serverCall(action));
  },
  check(w) {
    const { installed } = w.state;
    if (installed?.step !== w.step) return;
    const install = w.snapshots.agent.install as { status?: unknown; message?: unknown } | null;
    if ((install?.status === "connected") !== (installed.game === "connects")) {
      knownBug("connected-is-the-new-process", { issue: ISSUE });
    }
    if (installed.game === "crashes" && !String(install?.message).includes("did not stay up")) {
      knownBug("a-crash-is-named", { issue: ISSUE });
    }
  },
});
