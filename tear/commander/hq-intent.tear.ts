// Pass 1. What the players of a side read of their general
// (`packages/protocol/README.md`, "What the seat wants"): a tick's answer
// carries the intent of the model's last answer, in plain characters and at
// most 160 of them, and only while the model commands: never to a seat a player
// holds, and never what was decided under an earlier grant or in the match
// before, also when one grant covers both. An intent with letters that have no
// plain form gives no line at all: not its scraps, and not the intent before.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { seatTick, SEIZE_FARM, type Situation } from "./seat.ts";

type Act =
  | { readonly op: "tick"; readonly seat: "vacant" | "player" }
  /** For this match and the later ones. */
  | { readonly op: "grant" }
  | { readonly op: "match" }
  | { readonly op: "answer"; readonly call: string; readonly says: number };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  game: Game;
  /** Grants given and matches begun under one. */
  turns: number;
  /** What the model answered since the last of them, as the players should read it. */
  said: string[];
  /** What the last tick reported; another seat is another revision. */
  hq: { revision: number; seat: "vacant" | "player" };
  /** Of each tick: the seat it reports, and the answer that is surely applied. */
  sent: Record<number, { seat: "vacant" | "player"; stands: Intent | null }>;
  /** Ticks, grants and answers of one round would race: the first decides which it is. */
  round: { step: number; op: Act["op"] };
}

interface Intent {
  readonly written: string;
  /** `null`: nothing. */
  readonly read: string | null;
}

/** What a model may write as its intent, and what the players read of it. */
const INTENTS: ReadonlyArray<Intent> = [
  { written: "Take Farm before the enemy does.", read: "Take Farm before the enemy does." },
  { written: "Hold Régina — it’s “ours”.", read: `Hold Regina - it's "ours".` },
  {
    written: 'Take <color rgba="1">Farm</color> at 50% #AR-Map\nnow',
    read: 'Take color rgba "1" Farm /color at 50 AR-Map now',
  },
  { written: "Hold on ".repeat(30).trim(), read: `${"Hold on ".repeat(19)}Hold...` },
  { written: "Взяти Ферму за 3 хвилини.", read: null },
  { written: "Leave Ферма and hold.", read: null },
];

const shownIn = (call: OpenCall, nonce: string): Situation | null => {
  const shown = documentOf(call) as (Situation & { options?: { label: string }[] }) | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-intent",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    game: { ...newGame(), epoch: 0 },
    turns: 0,
    said: [],
    hq: { revision: 1, seat: "vacant" },
    sent: {},
    round: { step: -1, op: "tick" },
  }),
  choices(w): Choice<Act>[] {
    const { game, nonce, turns } = w.state;
    if (game.epoch === 0) return [choice<Act>({ op: "match" })];
    if (turns === 0) {
      return [choice<Act>(game.acked === null ? { op: "tick", seat: "vacant" } : { op: "grant" })];
    }
    return [
      choice<Act>({ op: "tick", seat: "vacant" }, 5),
      choice<Act>({ op: "tick", seat: "player" }),
      choice<Act>({ op: "grant" }, w.state.said.length > 0 ? 3 : 1),
      choice<Act>({ op: "match" }),
      ...w.calls
        .filter((call) => shownIn(call, nonce) !== null)
        .flatMap((call) =>
          INTENTS.map((_, says) => choice<Act>({ op: "answer", call: call.id, says }, 2)),
        ),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (state.round.step === w.step && state.round.op !== action.op) return;
    state.round = { step: w.step, op: action.op };
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "answer") {
      const { written, read } = INTENTS[action.says]!;
      if (read !== null) state.said.push(read);
      w.services["llm"]?.reply(action.call, answered({ intent: written }));
      return;
    }
    if (action.op === "grant") {
      state.turns += 1;
      state.said = [];
      return void send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: 20,
          expires_in_ms: 600_000,
          later_missions: true,
        },
      });
    }
    if (action.op === "match") {
      if (state.turns > 0) state.turns += 1;
      state.said = [];
      state.hq = { revision: 1, seat: "vacant" };
      const connect = restart(state.game) as Extract<Call, { as: "game" }>;
      return void send({ ...connect, body: { ...connect.body, hq_mode: true } });
    }
    // An open question shows the last answer that was applied.
    const open = w.calls.flatMap((call) => shownIn(call, state.nonce) ?? []).at(-1);
    const last = open?.recent_decisions[0]?.intent;
    state.sent[state.game.next] = {
      seat: action.seat,
      stands:
        state.turns === 1 ? (INTENTS.find((intent) => intent.written === last) ?? null) : null,
    };
    if (state.hq.seat !== action.seat) {
      state.hq = { revision: state.hq.revision + 1, seat: action.seat };
    }
    send(
      seatTick(state.game, {
        ...state.hq,
        options: action.seat === "vacant" ? [{ ...SEIZE_FARM, label: `Farm ${state.nonce}` }] : [],
      }),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const told = acknowledged(state.game, sent.action as Call, answer);
    if (told === null) return;
    const status = told.commander_status;
    const { seat, stands } = state.sent[told.tick_id]!;
    const commands = seat === "vacant" && status.mode === "llm";
    assert(
      status.intent === undefined || (commands && state.said.includes(status.intent)),
      "only-what-the-model-in-command-wants",
      `seat ${seat}, ${JSON.stringify(status)}; since the last grant or match it said ${JSON.stringify(state.said)}`,
    );
    assert(
      stands === null || !commands || (status.intent ?? null) === stands.read,
      "the-last-answer-is-told",
      `the model's last applied answer is ${JSON.stringify(stands)}; the tick's answer has ${JSON.stringify(status)}`,
    );
  },
});
