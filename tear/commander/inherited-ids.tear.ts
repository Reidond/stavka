// Pass 1. A squad's id is whatever text the game gives it: the protocol sets
// no rule for it (`packages/protocol/README.md`). Some texts are names that
// every JavaScript object already has (`constructor`, `toString`, `valueOf`):
// a Commander that keeps what it knows of a squad under the squad's id must
// not take one of those for a squad it knows.
//
// - the-session-still-answers: every tick is answered 200 and the owner can
//   read the session, whatever the squads are called, also after the
//   Commander's object stopped and started again from its storage.
import { assert, type Choice, choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, fullTick, group } from "../support/wire.ts";

/** Ids of squads: an ordinary one, and names that an object has without being given them. */
const IDS = ["g-alpha", "constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"];

type Act =
  | { readonly op: "connect" }
  /** A full snapshot with this squad in it. */
  | { readonly op: "squad"; readonly id: string }
  /** A tick with an event about this squad, listed or not. */
  | { readonly op: "event"; readonly id: string }
  /** The Commander's object stops and starts again from what it stored. */
  | { readonly op: "evict" };

interface State {
  connected: boolean;
  next: number;
  acked: number | null;
  events: number;
}

const EPOCH = 1;

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-inherited-ids",
  maxSteps: 10,
  hosts: { stavka: stack },
  state: () => ({ connected: false, next: 0, acked: null, events: 0 }),
  choices(w): Choice<Act>[] {
    const { connected, acked } = w.state;
    if (!connected) return [choice<Act>({ op: "connect" })];
    const squads = IDS.map((id) => choice<Act>({ op: "squad", id }));
    if (acked === null) return squads;
    return [
      ...squads,
      ...IDS.map((id) => choice<Act>({ op: "event", id })),
      choice<Act>({ op: "evict" }, 4),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "connect") {
      state.connected = true;
      return send({ as: "game", call: "connect", body: connect(EPOCH) });
    }
    if (action.op === "evict") return send({ as: "evict" });
    const tickId = state.next;
    state.next += 1;
    if (action.op === "squad" || state.acked === null) {
      return send({
        as: "game",
        call: "tick",
        body: fullTick({ epoch: EPOCH, tickId, groups: [group(action.id)] }),
      });
    }
    state.events += 1;
    send({
      as: "game",
      call: "tick",
      body: {
        ...deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked }),
        events: [
          {
            id: `tear:${EPOCH}:${state.events}`,
            type: "casualty",
            timestamp: 1_796_926_030,
            significance: "notable",
            group_id: action.id,
            position: [1160, 1.2, 3270],
          },
        ],
      },
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const got = reply as { status: number; body: unknown };
    if (call.as !== "game") return;
    assert(
      got.status === 200,
      "the-session-still-answers",
      `the ${call.call} was answered ${got.status}`,
    );
    if (call.call === "tick") state.acked = call.body["tick_id"] as number;
  },
  check(w) {
    const { state } = w;
    if (!state.connected) return;
    const shown = w.snapshots.stavka.status;
    assert(
      shown === 200,
      "the-session-still-answers",
      `the owner's read of the session was answered ${shown}`,
    );
  },
});
