// Pass 1. A refused call and an accepted connect are on the wire together, as
// when an old game process is still up while the next one starts
// (`packages/commander-api/README.md`, "`refusal`").
//
// - the-later-call-counts: the session names a refusal when the refused call was
//   taken last, and none when the connect was. The refused connect is of the
//   running epoch with another mode: its status says which of the two it was,
//   400 while that epoch runs and 409 once the next one does.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Snap, stavkaHost } from "../support/host.ts";
import { connect, type Detail } from "../support/wire.ts";

type Act =
  /** The next mission connects. */
  | { readonly op: "next" }
  /** The process of the running one connects with another mode. */
  | { readonly op: "refused" };

interface State {
  /** Whether a mission connected in this round. */
  next: boolean;
  /** How the refused calls of this round were answered. */
  refused: number[];
}

const stack = stavkaHost();

const epochOf = (snap: Snap | undefined): number =>
  snap?.status === 200 ? (snap.detail as Detail).summary.mission_epoch : 0;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-refusal-crossed",
  maxSteps: 10,
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ next: false, refused: [] }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "next" }),
    ...(epochOf(w.snapshots.stavka) === 0 ? [] : [choice<Act>({ op: "refused" })]),
  ],
  act(w, action) {
    const epoch = epochOf(w.snapshots.stavka);
    const body = action.op === "next" ? connect(epoch + 1) : { ...connect(epoch), hq_mode: true };
    w.hosts.stavka.send({ as: "game", call: "connect", body });
  },
  reply(w, _sent, reply) {
    const { status } = reply as { readonly status: number };
    if (status === 200) w.state.next = true;
    else w.state.refused.push(status);
  },
  check(w) {
    const { next, refused } = w.state;
    w.state.next = false;
    w.state.refused = [];
    const last = refused.includes(409) ? 409 : next ? null : 400;
    const { summary } = w.snapshots.stavka.detail as Detail;
    expect(summary.refusal?.status ?? null, "the-later-call-counts").toEqual(last);
  },
});
