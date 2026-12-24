// Pass 1. The owner stops the AI while the general decides, and lets the models
// command again before that answer is in (`PRODUCT.md` section 5.3, "Stop all
// AI", an answer already paid for): "the new grant asks for its own". The old
// answer can take a minute, and in `llm` mode nobody else commands meanwhile.
// On the native seat a new grant alone already ends what was asked before it.
//
// - the-new-term-asks-at-once: the general is asked again while the old call is
//   still out.
// - the-old-answer-is-not-its: whenever the old answer comes, the new call is
//   answered as if it had never been: its decision is the one carried out.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, STOP_ALL, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, SQUADS, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import {
  arrive,
  type Arrived,
  decision,
  grant,
  newest,
  refusal,
  seatDecision,
  tierOf,
} from "./provider.ts";
import { SEIZE_AIRPORT, seatConnect, seatTick } from "./seat.ts";

type Stop = "revoke" | "all" | "rule";

type Act =
  | { readonly op: "start"; readonly native: boolean }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "stop"; readonly how: Stop }
  /** `llm` mode again after the switch to rules, else a new grant. */
  | { readonly op: "again" }
  /** Many times the general's interval. */
  | { readonly op: "wait" }
  | { readonly op: "answer"; readonly call: string; readonly with: "decision" | "refusal" };

interface State {
  game: Game;
  native: boolean | null;
  seen: Arrived;
  granted: boolean;
  stopped: Stop | null;
  /** The newest call when the owner let the models command again; `null` before. */
  before: number | null;
  waited: boolean;
  /** The first call of the new term was answered. */
  decided: boolean;
}

const [, AIRPORT] = OBJECTIVES;
const ATTACK = decision(
  SQUADS.map((squad) => ({ action: "attack", group_id: squad.id, objective_id: AIRPORT.id })),
);
const SEIZE = seatDecision("Take the airport.", SEIZE_AIRPORT.option_id);

const mode = (to: "rule" | "llm"): Call => ({
  as: "operator",
  method: "PUT",
  path: "{session}/mode",
  body: { mode: to },
});
const STOPS: Record<Stop, Call> = {
  revoke: { as: "operator", method: "DELETE", path: "{session}/grant" },
  all: { as: "operator", method: "DELETE", path: STOP_ALL },
  rule: mode("rule"),
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-new-term",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    native: null,
    seen: {},
    granted: false,
    stopped: null,
    before: null,
    waited: false,
    decided: false,
  }),
  choices({ state, calls }): Choice<Act>[] {
    const { native, before, stopped } = state;
    if (native === null) {
      return [true, false].map((seat) => choice<Act>({ op: "start", native: seat }));
    }
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (before === null) {
      const stops = (["revoke", "all", "rule"] as const).map((how) =>
        choice<Act>({ op: "stop", how }),
      );
      const again = choice<Act>({ op: "again" }, 2);
      return stopped !== null ? [again] : native ? [again, ...stops] : stops;
    }
    const answers = calls
      .filter((call) => tierOf(call) === "general")
      .flatMap((call) =>
        sequence(call.id) > before
          ? [choice<Act>({ op: "answer", call: call.id, with: "decision" })]
          : (["decision", "refusal"] as const).map((how) =>
              choice<Act>({ op: "answer", call: call.id, with: how }),
            ),
      );
    return state.waited ? [...answers, choice<Act>({ op: "wait" })] : [choice<Act>({ op: "wait" })];
  },
  act(w, action) {
    const { state } = w;
    const { game } = state;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    arrive(state.seen, w.calls);
    switch (action.op) {
      case "start":
        state.native = action.native;
        // Without a connect the first tick of a squad session makes it.
        return send(action.native ? seatConnect(game.epoch) : tick(game, { groups: SQUADS }));
      case "tick":
        return send(
          state.native === true
            ? seatTick(game, { revision: 1, seat: "vacant", options: [SEIZE_AIRPORT] })
            : tick(game, { groups: SQUADS }),
        );
      case "grant":
        state.granted = true;
        return send(grant(game.epoch, 20));
      case "stop":
        state.stopped = action.how;
        return send(STOPS[action.how]);
      case "again":
        state.before = newest(state.seen);
        return send(state.stopped === "rule" ? mode("llm") : grant(game.epoch, 20));
      case "wait":
        state.waited = true;
        return send({ as: "wait", ms: 600 });
      case "answer": {
        const old = sequence(action.call) <= (state.before ?? 0);
        if (!old) state.decided = true;
        w.services["llm"]?.reply(
          action.call,
          action.with === "refusal" ? refusal() : state.native === true ? SEIZE : ATTACK,
        );
      }
    }
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as === "wait") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { state } = w;
    const { before, waited, decided } = state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || before === null || !waited) return;
    const asked = { ...state.seen };
    arrive(asked, w.calls);
    assert(
      newest(asked) > before,
      "the-new-term-asks-at-once",
      `the models command again, and the general was asked nothing since call ${before}`,
    );
    const applied = detail.decisions.filter(
      (entry) => entry.actor === "general" && entry.status === "applied",
    );
    assert(
      applied.length > 0 === decided,
      "the-old-answer-is-not-its",
      `the general of the new term has ${decided ? "" : "not "}answered, and ${applied.length} decision(s) are applied: ${JSON.stringify(
        detail.decisions.map(({ id, status }) => ({ id, status })),
      )}`,
    );
  },
});
