// Pass 1. Options that go and come back on the native seat. The game takes an
// option off its list for as long as something is in its way (the engineer
// truck is not free, a squad is still being raised) and lists it again
// seconds later: two new revisions, and the list is the one from before. The
// seat "is asked early, about 10 s after its last call, when the options or
// the seat change", and "a list it answered with no choice in the last five
// minutes is not asked about again" (`PRODUCT.md` section 5.3, "The HQ seat's
// decisions"). The model here always answers that it chooses nothing, the
// grant is the evening's (1500 requests for 12 hours), and each change comes
// 25 s after the last one, on the stack's clock. When the five minutes since an
// answer are over its list is a question again, and "a task that ends" is asked
// about "all the same", whatever the list is then: one of the lists here has a
// task that is live, on the base that is missing from its options.
//
// - a-list-it-answered-is-not-asked-again: the grant has paid no more requests
//   than the game has asked questions.
// - a-new-question-is-asked: once every question is answered, it has paid one
//   for each.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grantShown, type OpenCall } from "./llm.ts";
import { grant, seatDecision } from "./provider.ts";
import { type Seat, seatCalls, seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

type Act =
  /** The game connects, the owner lends the seat, and the game shows the first list. */
  | { readonly op: "opens" }
  /** The game lists these options now, `CHANGE_SECONDS` after the last change. */
  | { readonly op: "list"; readonly list: number }
  /** The list stays until its last answer is so old, and the game goes on reporting. */
  | { readonly op: "stays"; readonly age: number }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  /** The newest model call when the trial began, `null` before: earlier trials' are not this one's. */
  newest: number | null;
  revision: number;
  list: number;
  /** The seconds the clock was moved. */
  clock: number;
  /** When each list was asked about last, on that clock; `null` when that no longer counts. */
  asked: (number | null)[];
  /** The questions the game has asked. */
  questions: number;
}

const LISTS: ReadonlyArray<Pick<Seat, "options" | "tasks">> = [
  { options: [SEIZE_AIRPORT, SEIZE_FARM] },
  { options: [SEIZE_AIRPORT] },
  { options: [SEIZE_FARM] },
  {
    options: [SEIZE_AIRPORT],
    tasks: [
      { task_id: "t-farm", kind: "seize", target_id: SEIZE_FARM.target_id, state: "assigned" },
    ],
  },
];

/** The options of a list, as its revision tells them from another's. */
const optionsOf = (list: number): string =>
  (LISTS[list]?.options ?? []).map(({ option_id }) => option_id).join();

/** The five minutes. */
const SILENCE_SECONDS = 300;
/**
 * Between the 10 s from one early call to the next and the 45 s of the seat's
 * interval. Every age of an answer is a multiple of it, so none is near the
 * five minutes but on their far side.
 */
const CHANGE_SECONDS = 25;
/** Two reports this far apart: over the seat's interval, and under the minute after which a game is gone. */
const REPORT_SECONDS = 50;
const [BUDGET, GRANT_MS] = [1_500, 720 * 60_000];

// The seat's own timing, but for the wait for options to stand still: a
// change here is followed by nothing for 25 s.
const stack = stavkaHost({ HQ_QUIET_SECONDS: "0" }, undefined, true);

/** The questions about the seat that this trial has not answered yet. */
const open = (calls: ReadonlyArray<OpenCall>, newest: number | null) =>
  seatCalls(calls).filter(({ call }) => sequence(call.id) > (newest ?? 0));

/** The game shows its list under the grant: a question, unless it was answered lately. */
const shown = (state: State): void => {
  const at = state.asked[state.list] ?? null;
  if (at !== null && state.clock - at < SILENCE_SECONDS) return;
  state.asked[state.list] = state.clock;
  state.questions += 1;
};

const report = (state: State, whole = false): Call =>
  seatTick(
    state.game,
    { revision: state.revision, seat: "vacant", ...(LISTS[state.list] ?? { options: [] }) },
    { whole },
  );

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-seen-options",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    newest: null,
    revision: 0,
    list: 0,
    clock: 0,
    asked: LISTS.map(() => null),
    questions: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.newest === null) return [choice<Act>({ op: "opens" })];
    // The clock does not move under an open call.
    const asked = open(w.calls, state.newest);
    if (asked.length > 0) {
      return asked.map(({ call }) => choice<Act>({ op: "answer", call: call.id }));
    }
    const age = state.clock - (state.asked[state.list] ?? 0);
    const last = SILENCE_SECONDS - CHANGE_SECONDS;
    return [
      age < last
        ? choice<Act>({ op: "stays", age: last }, 2)
        : choice<Act>({ op: "stays", age: age + REPORT_SECONDS }, 6),
      ...LISTS.flatMap((_, list) =>
        // A new revision is a change of the options.
        optionsOf(list) === optionsOf(state.list)
          ? []
          : [choice<Act>({ op: "list", list }, state.asked[list] === null ? 2 : 6)],
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "opens") {
      const { epoch } = state.game;
      state.newest = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      shown(state);
      send({
        as: "series",
        calls: [seatConnect(epoch), grant(epoch, BUDGET, GRANT_MS), report(state)],
      });
    } else if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, seatDecision("Nothing to choose yet.", null));
    } else if (action.op === "stays") {
      const until = (state.asked[state.list] ?? 0) + action.age;
      const calls: Call[] = [];
      while (state.clock < until) {
        const seconds = Math.min(REPORT_SECONDS, until - state.clock);
        state.clock += seconds;
        calls.push({ as: "clock", seconds }, report(state, true));
      }
      shown(state);
      send({ as: "series", calls });
    } else {
      state.clock += CHANGE_SECONDS;
      // The end of its task is news, and so is every list after it.
      if (LISTS[state.list]?.tasks !== undefined) state.asked = LISTS.map(() => null);
      state.revision += 1;
      state.list = action.list;
      shown(state);
      send({ as: "clock", seconds: CHANGE_SECONDS });
      send(report(state));
    }
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const call = sent.action as Call;
    assert(
      call.as === "clock" || answer.status === 200,
      "accepted",
      `answered ${JSON.stringify(answer)}`,
    );
    acknowledged(w.state.game, call.as === "series" ? call.calls.at(-1)! : call, answer);
  },
  check(w) {
    const { state } = w;
    const paid = grantShown(w.snapshots.stavka.detail)?.requests_used;
    if (paid === undefined) return;
    const { questions } = state;
    assert(
      paid <= questions,
      "a-list-it-answered-is-not-asked-again",
      `the game has asked ${questions} question(s) in ${state.revision} revisions and ${state.clock} s, and the grant has paid ${paid} requests`,
    );
    assert(
      open(w.calls, state.newest).length > 0 || paid >= questions,
      "a-new-question-is-asked",
      `the game has asked ${questions} question(s), and the model was asked ${paid} time(s) and is not asked now`,
    );
  },
});
