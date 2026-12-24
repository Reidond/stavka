// The game's and the model's side of a war (`packages/protocol/README.md`,
// "The war a match belongs to"): matches of one native commander seat, each
// with a model that may decide in it, a result the game may give, and the next
// match after it. Shared by the two models of the score, which differ in how
// far a trial goes.
//
// - each-match-is-counted-once: a score the Commander tells is the matches
//   before this one that the model decided in and the game named a winner of,
//   each once, and none of a session the owner forgot; the side that reaches
//   the wins starts the next match at none to none.
// - a-seat-that-told-its-plan-tells-the-score: an answer with the model's
//   intent, or with a plan for after the match, carries a score.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { FACTION } from "../support/stack.ts";
import { disconnect } from "../support/wire.ts";
import { acknowledged, type Game, newGame, restart } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { seatConnect, seatTick, SEIZE_FARM } from "./seat.ts";

const RESULTS = ["won", "lost", "none"] as const;
type Result = (typeof RESULTS)[number];

export type Act =
  | { readonly op: "tick" }
  /** The game's last request once more: the addon repeats one it got no answer to. */
  | { readonly op: "again" }
  | { readonly op: "answer"; readonly call: string }
  | { readonly op: "end"; readonly result: Result }
  /** The game starts the next match. */
  | { readonly op: "next" }
  /** The game process stops, and the owner forgets the session. */
  | { readonly op: "leave" }
  | { readonly op: "forget" };

/** Of one round, several of these can be on the wire together. */
const TOGETHER: ReadonlyArray<Act["op"]> = ["tick", "end", "answer"];

export interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  game: Game;
  step: "connect" | "first-tick" | "grant" | "play" | "left";
  /** The owner's grant, which covers the later matches too; gone with a forgotten session. */
  granted: boolean;
  /** The model was answered in this match, and an answer to a tick of it told a score since. */
  answered: boolean;
  scored: boolean;
  /** The game's result of this match, once it gave one: every later tick carries it. */
  result: Result | null;
  /** Whether the answer that took the result told a score; `null` while none took it. */
  counts: boolean | null;
  /** The war as the matches before this one leave it. */
  war: { won: number; lost: number };
  /** The game's last request. */
  last: Call | null;
  /** Requests of one round would race: the first decides what the round is. */
  round: { step: number; op: Act["op"] };
}

/** The wins that end a war (`packages/protocol/README.md`). */
const WINS = 5;

const asks = (call: OpenCall, nonce: string): boolean => {
  const shown = documentOf(call) as {
    readonly options?: ReadonlyArray<{ readonly label: string }>;
  } | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true;
};

/** A line for after the match that tells a plan: only a seat whose model decided has one. */
const PLAN = /^(?:Opening|Last) plan: /;

const outcomeOf = (result: Result) => ({
  winner_factions: result === "won" ? [FACTION] : result === "lost" ? ["OTHER"] : [],
  end_reason: "ENDREASON_SCORELIMIT",
  own_result: result,
});

const carriesResult = (call: Call): boolean => {
  if (call.as !== "game" || call.call !== "tick") return false;
  const part = (call.body["snapshot"] ?? call.body["changes"]) as
    | { readonly mission?: { readonly outcome?: unknown } }
    | undefined;
  return part?.mission?.outcome !== undefined;
};

/**
 * `hurried`: a trial plays match after match to their ends, most of them won,
 * so that a war is won within it; otherwise it also repeats requests, leaves
 * matches unfinished and has the owner forget the session.
 */
export const warModel = (options: {
  readonly id: string;
  readonly maxSteps: number;
  readonly hurried: boolean;
}) => {
  const stack = stavkaHost(GENERAL_ALWAYS_CALLS);
  return test<Act, State, { stavka: typeof stack }>({
    id: options.id,
    maxSteps: options.maxSteps,
    hosts: { stavka: stack },
    services: ["llm"],
    state: () => ({
      nonce: `t${Math.random().toString(36).slice(2, 10)}`,
      game: newGame(),
      step: "connect",
      granted: false,
      answered: false,
      scored: false,
      result: null,
      counts: null,
      war: { won: 0, lost: 0 },
      last: null,
      round: { step: -1, op: "tick" },
    }),
    choices(w): Choice<Act>[] {
      const { step, result, nonce } = w.state;
      if (step === "left") return [choice<Act>({ op: "forget" })];
      const again = options.hurried ? [] : [choice<Act>({ op: "again" })];
      if (step === "first-tick") return [choice<Act>({ op: "tick" }, 4), ...again];
      if (step !== "play") return [choice<Act>({ op: "tick" })];
      const answers = w.calls
        .filter((call) => asks(call, nonce))
        .map((call) => choice<Act>({ op: "answer", call: call.id }, 8));
      const ends = (weights: Readonly<Record<Result, number>>) =>
        RESULTS.filter((one) => (result ?? one) === one && weights[one] > 0).map((one) =>
          choice<Act>({ op: "end", result: one }, weights[one]),
        );
      if (options.hurried) {
        // Nothing is done twice and no match is left uncounted: five wins and
        // the match after them have to fit into one trial.
        if (result !== null) return [choice<Act>({ op: "next" })];
        if (!w.state.answered) {
          return answers.length > 0 ? answers : [choice<Act>({ op: "tick" })];
        }
        // The match counts from the model's decision on: a tick shows whether it has been taken.
        if (!w.state.scored) return [choice<Act>({ op: "tick" })];
        return ends({ won: 12, lost: 1, none: 0 });
      }
      const leave = choice<Act>({ op: "leave" });
      if (result !== null) {
        return [
          choice<Act>({ op: "next" }, 10),
          ...ends({ won: 2, lost: 2, none: 2 }),
          ...answers,
          ...again,
          leave,
        ];
      }
      return [
        choice<Act>({ op: "tick" }, 3),
        ...ends(w.state.answered ? { won: 5, lost: 5, none: 2 } : { won: 1, lost: 1, none: 1 }),
        // A match the game starts again before it ended.
        choice<Act>({ op: "next" }),
        ...answers,
        ...again,
        leave,
      ];
    },
    act(w, action) {
      const { state } = w;
      const send = (call: Call): void => {
        if (call.as === "game") state.last = call;
        w.hosts.stavka.send(call);
      };
      const first = state.round.step !== w.step;
      if (state.step === "connect" || state.step === "grant") {
        // Alone in its round: nothing races the connect or the grant.
        if (!first) return;
        state.round = { step: w.step, op: "next" };
      }
      if (state.step === "connect") {
        state.step = "first-tick";
        return send(seatConnect(state.game.epoch));
      }
      if (state.step === "grant") {
        state.step = "play";
        state.granted = true;
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: state.game.epoch,
            request_budget: 500,
            expires_in_ms: 600_000,
            later_missions: true,
          },
        });
      }
      if (!first && (state.round.op !== action.op || !TOGETHER.includes(action.op))) return;
      state.round = { step: w.step, op: action.op };
      if (action.op === "forget") {
        if (state.step !== "left") return;
        // The same game comes back later, in the mission epoch it was in.
        state.step = "connect";
        state.granted = false;
        state.answered = false;
        state.scored = false;
        state.result = null;
        state.counts = null;
        state.war = { won: 0, lost: 0 };
        state.last = null;
        state.game.next = 0;
        state.game.acked = null;
        return send({ as: "operator", method: "DELETE", path: "{session}" });
      }
      if (state.step === "left") return;
      if (action.op === "again") {
        if (state.last !== null) w.hosts.stavka.send(state.last);
        return;
      }
      if (action.op === "tick" || state.step !== "play") {
        return send(
          seatTick(state.game, {
            revision: 1,
            seat: "vacant",
            options: [{ ...SEIZE_FARM, label: `Farm ${state.nonce}.` }],
          }),
        );
      }
      if (action.op === "answer") {
        state.answered = true;
        w.services["llm"]?.reply(
          action.call,
          answered({ intent: "Take Farm before the enemy does." }),
        );
        return;
      }
      if (action.op === "leave") {
        state.step = "left";
        return send({
          as: "game",
          call: "disconnect",
          body: disconnect(state.game.epoch, "shutdown"),
        });
      }
      if (action.op === "next") {
        // The match that is over counts when the game named its winner and the model had decided in it.
        if (state.counts === true && state.result !== null && state.result !== "none") {
          const war = { ...state.war, [state.result]: state.war[state.result] + 1 };
          state.war = war.won >= WINS || war.lost >= WINS ? { won: 0, lost: 0 } : war;
        }
        restart(state.game);
        state.step = "first-tick";
        state.answered = false;
        state.scored = false;
        state.result = null;
        state.counts = null;
        return send(seatConnect(state.game.epoch));
      }
      // The game is over: the addon sends its result with every tick from now on.
      state.result ??= action.result;
      const tick = seatTick(state.game, {
        revision: 1,
        seat: "vacant",
        options: [{ ...SEIZE_FARM, label: `Farm ${state.nonce}.` }],
      }) as Extract<Call, { as: "game" }>;
      const key = "snapshot" in tick.body ? "snapshot" : "changes";
      const part = tick.body[key] as { readonly mission: Readonly<Record<string, unknown>> };
      send({
        ...tick,
        body: {
          ...tick.body,
          [key]: { ...part, mission: { ...part.mission, outcome: outcomeOf(state.result) } },
        },
      });
    },
    reply(w, sent, reply) {
      const { state } = w;
      const call = sent.action as Call;
      const answer = reply as { status: number; body: unknown };
      assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
      const told = acknowledged(state.game, call, answer);
      if (told === null) return;
      if (state.step === "first-tick") state.step = state.granted ? "play" : "grant";
      const { war, intent, players_debrief: lines } = told.commander_status;
      state.scored = war !== undefined;
      // A reply that asks for a full snapshot did not take the tick, nor its result.
      if (carriesResult(call) && !told.request_full_snapshot) state.counts = war !== undefined;
      const planned = intent !== undefined || (lines ?? []).some((line) => PLAN.test(line));
      assert(
        !planned || war !== undefined,
        "a-seat-that-told-its-plan-tells-the-score",
        `tick ${told.tick_id} of match ${state.game.epoch} was answered with ${JSON.stringify(told.commander_status)}`,
      );
      if (war === undefined) return;
      expect(war, "each-match-is-counted-once").toEqual([state.war.won, state.war.lost, WINS]);
    },
  });
};
