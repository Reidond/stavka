// Pass 1. The native seat's model is shown how its last tasks ended
// (`packages/protocol/README.md`, "How a native task ended"): the newest first,
// at most eight, each once with the outcome and the reason the addon gave, and
// with instructions that say how to read them. The addon says the same ends
// again when no answer reached it. While it reports none, as an older one never
// does, the situation does not name them. The instructions are one text for
// every call and name them once.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { tickReply } from "../support/wire.ts";
import { type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant } from "./provider.ts";
import { ENDS, seatConnect, type SeatEnd, seatTick, SEIZE_FARM } from "./seat.ts";

type Act =
  /** A tick with this many tasks that ended, each of another id. */
  | { readonly op: "tick"; readonly ends: number }
  /** A tick with the same ends as the one before. */
  | { readonly op: "again" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  game: Game;
  /** Every end the game reported, newest first. */
  ends: string[];
  /** The ends the last tick carried, oldest first. */
  sent: ReadonlyArray<SeatEnd>;
  /** The same as it was after each tick, by the mission time the tick carried. */
  reported: Record<number, ReadonlyArray<string>>;
  seen: string[];
  /** The instructions of the trial's first call. */
  text: string | null;
  round: { step: number; answers: boolean };
}

interface Shown {
  readonly mission: { readonly elapsed_seconds: number };
  readonly options: ReadonlyArray<{ readonly label: string }>;
  readonly ended_tasks?: ReadonlyArray<SeatEnd>;
}

const SHOWN = 8;
const line = ({ task_id, outcome, reason }: SeatEnd) => `${task_id} ${outcome} ${reason ?? "-"}`;

const shownIn = (call: OpenCall, nonce: string): Shown | null => {
  const shown = documentOf(call) as Shown | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-told-ends",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    game: newGame(),
    ends: [],
    sent: [],
    reported: {},
    seen: [],
    text: null,
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "tick", ends: 0 }),
    choice<Act>({ op: "tick", ends: 1 }, 2),
    choice<Act>({ op: "tick", ends: 12 }, 2),
    ...(w.state.sent.length > 0 ? [choice<Act>({ op: "again" }, 6)] : []),
    ...w.calls
      .filter((call) => shownIn(call, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 5)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const shown = shownIn(call, state.nonce);
      if (shown === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      const told = (state.reported[shown.mission.elapsed_seconds] ?? []).slice(0, SHOWN);
      assert(
        (shown.ended_tasks ?? []).map(line).join("; ") === told.join("; "),
        "the-last-ends-are-shown-newest-first",
        `the model was shown ${JSON.stringify(shown.ended_tasks)}; the game had reported "${told.join("; ")}"`,
      );
      assert(
        JSON.stringify(call.body).split("ended_tasks").length - 1 === (told.length > 0 ? 2 : 1),
        "the-situation-names-them-only-then",
        `with ${told.length} ends to show, the request names ended_tasks: ${JSON.stringify(call.body).slice(0, 4000)}`,
      );
      // Text that comes and goes with a fact is paid for as new input each time.
      const { system } = (call.body as { inputs: { system: unknown } }).inputs;
      const text = JSON.stringify(system);
      state.text ??= text;
      assert(
        text === state.text,
        "the-instructions-are-one-text",
        `with ${told.length} ends to show, the instructions are not the first call's: ${text.slice(-1500)}`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Hold." }));
      return;
    }
    if (!state.connected) {
      state.connected = true;
      return void send(seatConnect(state.game.epoch));
    }
    if (state.game.acked !== null && !state.grantSent) {
      state.grantSent = true;
      return void send(grant(state.game.epoch, 20));
    }
    // A game starts with no task, so the first question comes before any end.
    if (action.op === "tick") {
      const ends = state.game.next === 0 ? 0 : action.ends;
      state.sent = Array.from({ length: ends }, (_, index): SeatEnd => {
        const number = state.ends.length + index + 1;
        return {
          task_id: `task-${number}`,
          kind: "seize",
          target_id: SEIZE_FARM.target_id,
          ...ENDS[number % ENDS.length]!,
        };
      });
      state.ends = [...state.sent.map(line).reverse(), ...state.ends];
    }
    const tick = seatTick(state.game, {
      revision: 1,
      seat: "vacant",
      options: [{ ...SEIZE_FARM, label: `Farm ${state.nonce}` }],
      ...(state.sent.length === 0 ? {} : { ended_tasks: state.sent }),
    });
    const { snapshot, changes } = (tick as Extract<Call, { as: "game" }>).body as Record<
      "snapshot" | "changes",
      { mission: { time_elapsed_seconds: number } } | undefined
    >;
    state.reported[(snapshot ?? changes)!.mission.time_elapsed_seconds] = state.ends;
    send(tick);
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    if (call.as !== "game" || call.call !== "tick") return;
    if (tickReply(answer) !== null) w.state.game.acked = call.body["tick_id"] as number;
  },
});
