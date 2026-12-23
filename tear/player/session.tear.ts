// Pass 1. Opening and closing a session of the player tool (`host/README.md`
// "Playing it") while no test slot is free: an `up` waits for its slot until
// somebody ends it; `down` ends the server that `up` left waiting, whether or
// not `up` itself was interrupted before, so that none starts later that nobody
// knows of; what somebody else waits for stays; and after it a new session can
// be opened.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, session } from "./support/session.ts";

const player = session();

export default test<Call, undefined, { player: typeof player }>({
  id: "player-session",
  maxSteps: 6,
  hosts: { player },
  choices(w): Choice<Call>[] {
    const { runs, waiting, interrupted } = w.snapshots.player;
    if (waiting.length === 0) return [choice<Call>({ as: "up", run: `r${runs.length + 1}` })];
    return [
      ...(interrupted ? [] : [choice<Call>({ as: "interrupt" })]),
      choice<Call>({ as: "down" }),
    ];
  },
  act(w, action) {
    w.hosts.player.send(action);
  },
  check(w) {
    const { runs, waiting, gaveUp, otherWaits, down } = w.snapshots.player;
    const now = JSON.stringify(w.snapshots.player);
    assert(otherWaits, "the-others-keep-their-place", now);
    if (down !== null) {
      assert(down.code === 0, "down-says-it-is-done", now);
      assert(waiting.length === 0, "down-leaves-no-server-waiting", now);
    } else if (runs.length > 0) {
      assert(waiting.join() === runs.at(-1), "one-server-waits", now);
      assert(!gaveUp, "up-waits-for-its-slot", now);
    }
  },
});
