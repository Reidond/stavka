// Pass 1. Options that go and come back on the native seat. The game takes an
// option off its list for as long as something is in its way (the engineer
// truck is not free, a squad is still being raised) and lists it again
// seconds later: two new revisions, and the list is the one from before. The
// seat "is asked early, about 10 s after its last call, when the options or
// the seat change", and "a list it answered with no choice in the last five
// minutes is not asked about again" (`PRODUCT.md` section 5.3, "The HQ seat's
// decisions"). The model here always answers that it chooses nothing, the
// grant is the evening's (1500 requests for 12 hours), and each change comes
// 12 s after the last one, on the stack's clock.
//
// - a-list-it-answered-is-not-asked-again: the grant has paid no more requests
//   than the game has shown different lists.
// - a-list-not-shown-before-is-asked: once every question is answered, it has
//   paid one for each.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grantShown, type OpenCall } from "./llm.ts";
import { grant, seatDecision } from "./provider.ts";
import { seatCalls, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

type Act =
  | { readonly op: "connect" }
  | { readonly op: "grant" }
  /** The game lists these options now; after the first tick, `CHANGE_SECONDS` after the last change. */
  | { readonly op: "list"; readonly list: number }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The newest model call when the trial began: earlier trials' are not this one's. */
  newest: number | null;
  revision: number;
  list: number;
  granted: boolean;
  /** The lists the game has shown under the grant. */
  shown: number[];
}

const LISTS = [[SEIZE_AIRPORT, SEIZE_FARM], [SEIZE_AIRPORT], [SEIZE_FARM]];

/** Above the 10 s between two early calls; a trial stays far inside the five minutes. */
const CHANGE_SECONDS = 12;
const [BUDGET, GRANT_MS] = [1_500, 720 * 60_000];

// The seat's own timing, but for the wait for options to stand still: a
// change here is followed by nothing for 12 s.
const stack = stavkaHost({ HQ_QUIET_SECONDS: "0" }, undefined, true);

/** The questions about the seat that this trial has not answered yet. */
const open = (calls: ReadonlyArray<OpenCall>, newest: number | null) =>
  seatCalls(calls).filter(({ call }) => sequence(call.id) > (newest ?? 0));

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-seen-options",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    newest: null,
    revision: 0,
    list: 0,
    granted: false,
    shown: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.newest === null) return [choice<Act>({ op: "connect" })];
    if (state.revision === 0) return [choice<Act>({ op: "list", list: 0 })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    // The clock does not move under an open call.
    const asked = open(w.calls, state.newest);
    if (asked.length > 0) {
      return asked.map(({ call }) => choice<Act>({ op: "answer", call: call.id }));
    }
    return LISTS.flatMap((_, list) =>
      list === state.list
        ? []
        : [choice<Act>({ op: "list", list }, state.shown.includes(list) ? 3 : 1)],
    );
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "connect") {
      state.newest = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      send(seatConnect(state.game.epoch));
    } else if (action.op === "grant") {
      state.granted = true;
      state.shown = [state.list];
      send(grant(state.game.epoch, BUDGET, GRANT_MS));
    } else if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, seatDecision("Nothing to choose yet.", null));
    } else {
      if (state.revision > 0) send({ as: "clock", seconds: CHANGE_SECONDS });
      state.revision += 1;
      state.list = action.list;
      if (state.granted && !state.shown.includes(action.list)) state.shown.push(action.list);
      send(
        seatTick(state.game, {
          revision: state.revision,
          seat: "vacant",
          options: LISTS[action.list] ?? [],
        }),
      );
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const { as } = sent.action as Call;
    assert(
      as === "clock" || answer.status === 200,
      "accepted",
      `answered ${JSON.stringify(answer)}`,
    );
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const paid = grantShown(w.snapshots.stavka.detail)?.requests_used;
    if (!state.granted || paid === undefined) return;
    const lists = state.shown.length;
    assert(
      paid <= lists,
      "a-list-it-answered-is-not-asked-again",
      `the game has shown ${lists} different list(s) of options in ${state.revision} revisions, and the grant has paid ${paid} requests`,
    );
    assert(
      open(w.calls, state.newest).length > 0 || paid >= lists,
      "a-list-not-shown-before-is-asked",
      `the game has shown ${lists} different list(s) of options, and the model was asked ${paid} time(s) and is not asked now`,
    );
  },
});
