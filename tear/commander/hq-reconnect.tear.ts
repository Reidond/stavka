// Pass 1. Revisions across a reconnect (`packages/protocol/README.md`,
// "Establish and logistics"): `hq.revision` only goes forward for the whole
// epoch. A connect in the same epoch (the same game process after a lost
// connection) keeps the floor: its first full snapshot at a lower revision is
// refused, and one at the epoch's revision or later is applied. A restarted
// game must connect with a new epoch, whose revisions start afresh.
//
// Every trial plays the same opening, whatever the action chosen: connect,
// a full snapshot at revision 1, a delta at revision 2, a connect in the same
// epoch, a full snapshot back at revision 1 (refused), and one at revision 2
// (applied). The actions chosen afterwards vary the rest.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, errorCode, fullTick, tickReply } from "../support/wire.ts";

type Act =
  | { readonly op: "tick"; readonly revision: "same" | "next" | "lower"; readonly full: boolean }
  | { readonly op: "reconnect" }
  | { readonly op: "new-epoch" };

/** The scripted opening, one step each. */
const OPENING: ReadonlyArray<Act> = [
  { op: "reconnect" },
  { op: "tick", revision: "same", full: true },
  { op: "tick", revision: "next", full: false },
  { op: "reconnect" },
  { op: "tick", revision: "lower", full: true },
  { op: "tick", revision: "same", full: true },
];

interface State {
  step: number;
  connected: boolean;
  epoch: number;
  next: number;
  /** The highest revision the Commander applied in this epoch, if any. */
  floor: number | null;
  /** The tick the Commander last applied in this epoch: a delta's `since_tick`. */
  acked: number | null;
  /** Whether a same-epoch reconnect came before the next full snapshot. */
  reconnected: boolean;
  /** The trial's opening reached its refused full snapshot and its applied one. */
  refusedAfterReconnect: boolean;
  appliedAfterReconnect: boolean;
}

const hqAt = (revision: number) => ({
  revision,
  seat: "player",
  options: [
    {
      option_id: "seize:1",
      kind: "seize",
      target_id: "base-AirportNorth",
      // A site's meaning would change with its revision: here the label does.
      label: `Airport Base (revision ${revision})`,
    },
  ],
});

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-reconnect",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({
    step: 0,
    connected: false,
    epoch: 1,
    next: 0,
    floor: null,
    acked: null,
    reconnected: false,
    refusedAfterReconnect: false,
    appliedAfterReconnect: false,
  }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ op: "tick", revision: "lower", full: true }, 2),
    choice<Act>({ op: "tick", revision: "same", full: true }, 1),
    choice<Act>({ op: "tick", revision: "next", full: false }, 2),
    choice<Act>({ op: "tick", revision: "lower", full: false }, 1),
    choice<Act>({ op: "reconnect" }, 2),
    choice<Act>({ op: "new-epoch" }, 1),
  ],
  act(w, chosen) {
    const { state } = w;
    const action = OPENING[state.step] ?? chosen;
    state.step += 1;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "reconnect" || action.op === "new-epoch") {
      const epoch = action.op === "new-epoch" ? state.epoch + 1 : state.epoch;
      send({
        as: "game",
        call: "connect",
        body: { ...connect(epoch), hq_mode: true, hq_squads: true, hq_construction: true },
      });
      return;
    }
    const floor = state.floor ?? 1;
    const revision =
      action.revision === "lower" ? floor - 1 : action.revision === "next" ? floor + 1 : floor;
    // A lower revision needs one below the floor; a delta needs a baseline.
    if (revision < 1) return;
    const full = action.full || state.acked === null;
    const tickId = state.next;
    state.next += 1;
    const hq = hqAt(revision);
    const body = full
      ? (() => {
          const tick = fullTick({ epoch: state.epoch, tickId, groups: [] });
          return { ...tick, snapshot: { ...tick.snapshot, hq } };
        })()
      : (() => {
          const tick = deltaTick({
            epoch: state.epoch,
            tickId,
            sinceTick: state.acked ?? 0,
          });
          return { ...tick, changes: { ...tick.changes, hq } };
        })();
    send({ as: "game", call: "tick", body });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as !== "game") return;
    if (call.call === "connect") {
      const epoch = call.body["mission_epoch"] as number;
      assert(
        got.status === 200,
        "connect-accepted",
        `a connect in epoch ${epoch} (the session is at ${state.epoch}) was answered ${got.status}`,
      );
      if (!state.connected) {
        state.connected = true;
      } else if (epoch > state.epoch) {
        // A new epoch starts its revisions afresh.
        state.epoch = epoch;
        state.floor = null;
        state.next = 0;
        state.reconnected = false;
      } else {
        state.reconnected = true;
      }
      // Either way the Commander asks for a full snapshot.
      state.acked = null;
      return;
    }
    if (call.call !== "tick") return;
    const full = call.body["type"] === "full";
    const hq = (full ? call.body["snapshot"] : call.body["changes"]) as {
      hq: { revision: number };
    };
    const revision = hq.hq.revision;
    const lower = state.floor !== null && revision < state.floor;
    if (lower) {
      assert(
        got.status === 400 && errorCode(got) === "BAD_REQUEST",
        state.reconnected ? "reconnect-keeps-the-revision-floor" : "revisions-only-go-forward",
        `a ${full ? "full" : "delta"} tick at revision ${revision} after revision ${state.floor}${state.reconnected ? " and a same-epoch connect" : ""} was answered ${got.status}`,
      );
      if (state.reconnected && full) state.refusedAfterReconnect = true;
      return;
    }
    assert(
      got.status === 200,
      "forward-tick-applied",
      `a ${full ? "full" : "delta"} tick at revision ${revision} (floor ${String(state.floor)}) was answered ${got.status}: ${JSON.stringify(got.body)}`,
    );
    if (got.status !== 200) return;
    // Accepted is not applied: an applied tick is answered for its own id,
    // with no request for a full snapshot.
    const tick = tickReply(got);
    const tickId = call.body["tick_id"] as number;
    assert(
      tick !== null && tick.tick_id === tickId && tick.request_full_snapshot === false,
      "forward-tick-applied",
      `the ${full ? "full" : "delta"} tick ${tickId} at revision ${revision} was answered ${JSON.stringify(got.body)}`,
    );
    // Only full snapshots follow a connect here, so every accepted tick was applied.
    state.floor = Math.max(state.floor ?? 0, revision);
    state.acked = tickId;
    if (state.reconnected) state.appliedAfterReconnect = true;
    state.reconnected = false;
    // The opening's two ticks after its reconnect ran as scripted.
    if (state.step === OPENING.length) {
      assert(
        state.refusedAfterReconnect && state.appliedAfterReconnect,
        "opening-exercises-reconnect",
        `after the opening, refused ${String(state.refusedAfterReconnect)}, applied ${String(state.appliedAfterReconnect)}`,
      );
    }
  },
});
