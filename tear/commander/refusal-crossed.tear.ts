// Pass 1. A refused call and an accepted connect are on the wire together, as
// when an old game process is still up while the next one starts
// (`packages/commander-api/README.md`, "`refusal`").
//
// - the-game-that-plays-is-not-refused: once the next mission has connected, the
//   session names no refusal, whichever of the two calls was taken first.
// - refusal-is-shown: without a next mission it does.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Snap, stavkaHost } from "../support/host.ts";
import { connect, type Detail } from "../support/wire.ts";

type Act =
  /** The next mission connects. */
  | { readonly op: "next" }
  /** The process of the running one connects with another mode. */
  | { readonly op: "refused" };

const stack = stavkaHost();

const epochOf = (snap: Snap | undefined): number =>
  snap?.status === 200 ? (snap.detail as Detail).summary.mission_epoch : 0;

/** `before`: the epoch before this round. */
export default test<Act, { before: number }, { stavka: typeof stack }>({
  id: "commander-refusal-crossed",
  maxSteps: 10,
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ before: 0 }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "next" }),
    ...(epochOf(w.snapshots.stavka) === 0 ? [] : [choice<Act>({ op: "refused" }, 2)]),
  ],
  act(w, action) {
    const epoch = epochOf(w.snapshots.stavka);
    w.state.before = epoch;
    const body = action.op === "next" ? connect(epoch + 1) : { ...connect(epoch), hq_mode: true };
    w.hosts.stavka.send({ as: "game", call: "connect", body });
  },
  check(w) {
    const { stavka: snap } = w.snapshots;
    if (epochOf(snap) === 0) return;
    const { mission_epoch: epoch, refusal } = (snap.detail as Detail).summary;
    if (epoch > w.state.before) {
      expect(refusal ?? null, "the-game-that-plays-is-not-refused").toEqual(null);
    } else {
      expect(refusal?.status, "refusal-is-shown").toEqual(400);
    }
  },
});
