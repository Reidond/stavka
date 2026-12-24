// Pass 1. An `up` of the player tool that somebody ends the moment its server
// waits for a slot (`host/README.md`, "Playing it"), on a host so busy that
// `up` has not said so yet: after `down` no server waits, or it would start up
// to an hour later with nobody who knows of it.
//
// Known bug (#0): `up` writes its session down only after the shell that started
// the server has ended. Ended before that, it leaves a server that waits, and
// `down` says that no session is open.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, session } from "./support/session.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/0";

const player = session({ slowBash: true });

export default test<Call, undefined, { player: typeof player }>({
  id: "player-session-early",
  maxSteps: 2,
  hosts: { player },
  choices(w): Choice<Call>[] {
    const { runs, down } = w.snapshots.player;
    if (down !== null) return [];
    if (runs.length > 0) return [choice<Call>({ as: "down" })];
    return [choice<Call>({ as: "up-cut-short", run: "r1" })];
  },
  act(w, action) {
    w.hosts.player.send(action);
  },
  check(w) {
    const { waiting, down } = w.snapshots.player;
    if (down === null) return;
    if (waiting.length > 0 && down.said.includes("no session is open"))
      knownBug("an-up-cut-short-leaves-its-server-waiting", { issue: ISSUE });
    assert(
      waiting.length === 0,
      "down-leaves-no-server-waiting",
      JSON.stringify({ waiting, down }),
    );
  },
});
