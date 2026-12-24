// Pass 1. The owner ends the AI while a round of the sergeants is on its way,
// and lets the models command again before it is answered. "An answer already
// paid for" (`PRODUCT.md` section 5.3, "Stop all AI"): the call stays charged
// and its orders are not given, whoever commands by then. The answers are
// scripted and come late. A second round comes a minute after the first at the
// earliest, so every order of a sergeant in a trial is from the first one.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, STOP_ALL, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { CARRY_ON, script } from "./scripted.ts";

type Stop = "revoke" | "all" | "rule";

type Act =
  /** The provider's answers for the whole trial: the first action of every trial. */
  | { readonly op: "script" }
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  /** Sent right after the grant, while the round is open. */
  | { readonly op: "stop"; readonly how: Stop }
  /** A new grant, or `llm` mode again after the switch to rules. */
  | { readonly op: "again" }
  /** Until the round is over. */
  | { readonly op: "wait" };

interface State {
  game: Game;
  scripted: boolean;
  granted: boolean;
  stopped: Stop | null;
  /** The sergeants' orders shown when the models got the command back. */
  before: ReadonlyArray<string> | null;
  waited: boolean;
}

/** Inside the 2 s a sergeant has, and longer than the steps of a stop and a new grant take. */
const SLOW_MS = 1_600;

const [HQ] = OBJECTIVES;
const [x, y, z] = HQ.position;
const squad = { ...group("g-alpha"), position: [x + 350, y, z] as const };
const enemy = contact("e-1", "g-alpha", [x + 450, y, z]);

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

/** The orders the sergeants gave: those the game was sent or is about to be. */
const ordersOfSergeants = (detail: unknown): string[] =>
  ((detail as Detail | null)?.decisions ?? [])
    .filter((entry) => entry.actor === "sergeant")
    .flatMap((entry) => entry.orders)
    .flatMap((order) => (order.command_id === null ? [] : [order.command_id]));

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeants-late",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    scripted: false,
    granted: false,
    stopped: null,
    before: null,
    waited: false,
  }),
  choices({ state }): Choice<Act>[] {
    if (!state.scripted) return [choice<Act>({ op: "script" })];
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    if (state.waited || state.before !== null) return [choice<Act>({ op: "wait" })];
    if (state.stopped !== null) return [choice<Act>({ op: "again" })];
    return [
      ...(["revoke", "all", "rule"] as const).map((how) => choice<Act>({ op: "stop", how }, 2)),
      choice<Act>({ op: "wait" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "script") {
      state.scripted = true;
      return send({ as: "wait", ms: 0, provider: script(CARRY_ON, "fall_back", SLOW_MS) });
    }
    if (action.op === "tick") {
      return send(full(state.game, { groups: [squad], contacts: [enemy] }));
    }
    if (action.op === "grant") {
      state.granted = true;
      return send(grant(state.game.epoch, 20));
    }
    if (action.op === "stop") {
      state.stopped = action.how;
      return send(STOPS[action.how]);
    }
    if (action.op === "again") {
      state.before = ordersOfSergeants(w.snapshots.stavka.detail);
      return send(state.stopped === "rule" ? mode("llm") : grant(state.game.epoch, 20));
    }
    state.waited = true;
    send({ as: "wait", ms: SLOW_MS });
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    if (call.as === "wait") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    acknowledged(w.state.game, call, answer);
  },
  check(w) {
    const { before, stopped, waited } = w.state;
    if (!waited) return;
    const orders = ordersOfSergeants(w.snapshots.stavka.detail);
    if (stopped === null) {
      expect(orders.length, "an-answer-in-time-is-carried-out").toEqual(1);
    } else if (before !== null) {
      expect(orders, "a-late-answer-orders-nothing").toEqual([...before]);
    }
  },
});
