// Pass 1. The players' lines are of one match (`packages/protocol/README.md`,
// "What the players read after the match"). When the game starts the next
// mission epoch, the answer to the tick that ends it tells nothing of the match
// before: not its plans, also not from an answer of the model that comes after
// the restart. A second match the model decided nothing in has no plan at all,
// whatever the first had.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { seatConnect, seatTick, SEIZE_FARM } from "./seat.ts";

type Act =
  | { readonly op: "tick" }
  | { readonly op: "end" }
  | { readonly op: "restart" }
  | { readonly op: "answer"; readonly call: string; readonly says: number };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  game: Game;
  step: "connect" | "first-tick" | "grant" | "play";
  /** The game gave its result in this match: every later tick of it carries it. */
  ended: boolean;
  /** What the model answered, and the match its question was asked in. */
  said: { readonly epoch: number; readonly intent: string }[];
  /** Ticks and answers of one round would race: the first decides which it is. */
  round: { step: number; op: Act["op"] };
}

const INTENTS = ["Take Farm before the enemy does.", "Hold what we have and wait."] as const;

/** Every answer names the match its question was asked in, so that one of another match shows. */
const inMatch = (epoch: number, intent: string): string => `Match ${epoch}: ${intent}`;

/** The option's label in one match of a trial: it tells which match a question was asked in. */
const labelOf = (nonce: string, epoch: number): string => `Farm ${nonce}-${epoch}.`;

const asks = (call: OpenCall, label: string): boolean => {
  const shown = documentOf(call) as {
    readonly options?: ReadonlyArray<{ readonly label: string }>;
  } | null;
  return shown?.options?.some((option) => option.label.includes(label)) === true;
};

/** A line that tells a plan, and the plan. */
const PLAN = /^(?:Opening|Last) plan: (.*)$/;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-players-debrief-matches",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    game: newGame(),
    step: "connect",
    ended: false,
    said: [],
    round: { step: -1, op: "tick" },
  }),
  choices(w): Choice<Act>[] {
    const { step, ended, nonce, game } = w.state;
    if (step !== "play") return [choice<Act>({ op: "tick" })];
    // Also a question of the match before, still open after the restart.
    const answers = w.calls
      .filter((call) => asks(call, nonce))
      .flatMap((call) =>
        INTENTS.map((_, says) => choice<Act>({ op: "answer", call: call.id, says }, 6)),
      );
    // The game starts the next match once in a trial: at any time, mostly after an end.
    const again = game.epoch === 1 ? [choice<Act>({ op: "restart" }, ended ? 12 : 5)] : [];
    // The game is over: the addon sends the result until a tick is answered.
    if (ended) return [choice<Act>({ op: "end" }, 2), ...again, ...answers];
    return [
      choice<Act>({ op: "tick" }, 3),
      // The second match is there for its end.
      choice<Act>({ op: "end" }, game.epoch === 1 ? 3 : 9),
      ...again,
      ...answers,
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (state.step === "connect") {
      state.step = "first-tick";
      return void send(seatConnect(state.game.epoch));
    }
    if (state.step === "grant") {
      state.step = "play";
      return void send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: state.game.epoch, request_budget: 20, expires_in_ms: 600_000 },
      });
    }
    if (state.round.step === w.step && state.round.op !== action.op) return;
    state.round = { step: w.step, op: action.op };
    if (action.op === "answer") {
      const call = w.calls.find((one) => one.id === action.call);
      const epoch = [1, 2].find(
        (one) => call !== undefined && asks(call, labelOf(state.nonce, one)),
      );
      if (epoch === undefined) return;
      const intent = inMatch(epoch, INTENTS[action.says]!);
      state.said.push({ epoch, intent });
      w.services["llm"]?.reply(action.call, answered({ intent }));
      return;
    }
    if (action.op === "restart") {
      if (state.game.epoch !== 1) return;
      restart(state.game);
      state.step = "first-tick";
      state.ended = false;
      return void send(seatConnect(state.game.epoch));
    }
    const tick = seatTick(state.game, {
      revision: 1,
      seat: "vacant",
      options: [{ ...SEIZE_FARM, label: labelOf(state.nonce, state.game.epoch) }],
    }) as Extract<Call, { as: "game" }>;
    if (action.op === "tick") return void send(tick);
    state.ended = true;
    const key = "snapshot" in tick.body ? "snapshot" : "changes";
    const part = tick.body[key] as { readonly mission: Readonly<Record<string, unknown>> };
    const outcome = {
      winner_factions: [FACTION],
      end_reason: "ENDREASON_SCORELIMIT",
      own_result: "won",
    };
    send({
      ...tick,
      body: { ...tick.body, [key]: { ...part, mission: { ...part.mission, outcome } } },
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const told = acknowledged(state.game, call, answer);
    if (told === null) return;
    if (state.step === "first-tick") state.step = "grant";
    const { epoch } = state.game;
    const own = state.said.filter((one) => one.epoch === epoch).map((one) => one.intent);
    const plans = (told.commander_status.players_debrief ?? []).flatMap(
      (line) => PLAN.exec(line)?.[1] ?? [],
    );
    assert(
      plans.every((plan) => own.includes(plan)),
      "only-this-match's-plans-are-told",
      `the model said ${JSON.stringify(state.said)}; tick ${told.tick_id} of match ${epoch} was answered with ${JSON.stringify(told.commander_status.players_debrief)}`,
    );
  },
});
