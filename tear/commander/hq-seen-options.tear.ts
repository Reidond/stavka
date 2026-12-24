// Pass 1. Options that go and come back on the native seat. The game takes an
// option off its list for as long as something is in its way (the engineer
// truck is not free, a squad is still being raised) and lists it again
// seconds later: two new revisions, and the list is the one from before. The
// seat "is asked early, about 10 s after its last call, when the options or
// the seat change", and "a list it answered with no choice in the last five
// minutes is not asked about again" (`PRODUCT.md` section 5.3, "The HQ seat's
// decisions"). The model here always answers that it chooses nothing, the
// grant is the evening's (1500 requests for 12 hours), and each change comes
// 24 s after the last one, on the stack's clock.
//
// A task can also be live beside the options. "A task that ends" is "asked
// about all the same": it makes every list new, also the one from before the
// task, which its end mostly brings back.
//
// - a-list-it-answered-is-not-asked-again: the grant has paid no more requests
//   than the game has shown different lists, counted anew when a task ends.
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
  /**
   * The game lists these options now, with a task live beside them or without;
   * after the first tick, `CHANGE_SECONDS` after the last change.
   */
  | { readonly op: "list"; readonly list: number; readonly task: boolean }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The newest model call when the trial began: earlier trials' are not this one's. */
  newest: number | null;
  revision: number;
  list: number;
  task: boolean;
  granted: boolean;
  /** What the game has shown under the grant since a task last ended. */
  shown: string[];
  /** How many requests that and what was shown before are worth. */
  worth: number;
}

/** The game shows this under the grant. */
const show = (state: State): void => {
  const shown = `${state.list}${state.task ? " and a task" : ""}`;
  if (state.shown.includes(shown)) return;
  state.shown.push(shown);
  state.worth += 1;
};

const LISTS = [[SEIZE_AIRPORT, SEIZE_FARM], [SEIZE_AIRPORT], [SEIZE_FARM]];

const LIVE = {
  task_id: "task-1",
  kind: "seize",
  target_id: SEIZE_FARM.target_id,
  state: "assigned",
} as const;

/**
 * Above the 10 s between two early calls, and a list that is back after one
 * other is back after more than the 45 s between two looks. A trial stays
 * inside the five minutes.
 */
const CHANGE_SECONDS = 24;
const [BUDGET, GRANT_MS] = [1_500, 720 * 60_000];

// The seat's own timing, but for the wait for options to stand still: a
// change here is followed by nothing for 24 s.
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
    task: false,
    granted: false,
    shown: [],
    worth: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.newest === null) return [choice<Act>({ op: "connect" })];
    if (state.revision === 0) return [choice<Act>({ op: "list", list: 0, task: false })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    // The clock does not move under an open call.
    const asked = open(w.calls, state.newest);
    if (asked.length > 0) {
      return asked.map(({ call }) => choice<Act>({ op: "answer", call: call.id }));
    }
    return LISTS.flatMap((_, list) =>
      list === state.list
        ? []
        : [
            choice<Act>({ op: "list", list, task: false }, 3),
            choice<Act>({ op: "list", list, task: true }),
          ],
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
      show(state);
      send(grant(state.game.epoch, BUDGET, GRANT_MS));
    } else if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, seatDecision("Nothing to choose yet.", null));
    } else {
      if (state.revision > 0) send({ as: "clock", seconds: CHANGE_SECONDS });
      state.revision += 1;
      state.list = action.list;
      if (state.task && !action.task) state.shown = [];
      state.task = action.task;
      if (state.granted) show(state);
      send(
        seatTick(state.game, {
          revision: state.revision,
          seat: "vacant",
          options: LISTS[action.list] ?? [],
          tasks: action.task ? [LIVE] : [],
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
    const { worth } = state;
    assert(
      paid <= worth,
      "a-list-it-answered-is-not-asked-again",
      `the game has shown ${worth} thing(s) to answer in ${state.revision} revisions, and the grant has paid ${paid} requests`,
    );
    assert(
      open(w.calls, state.newest).length > 0 || paid >= worth,
      "a-list-not-shown-before-is-asked",
      `the game has shown ${worth} thing(s) to answer, now list ${state.shown.at(-1)}, and the model was asked ${paid} time(s) and is not asked now`,
    );
  },
});
