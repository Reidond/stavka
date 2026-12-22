// Pass 1. What the general is told of a squad's order is what holds
// (`PRODUCT.md` section 5.3). The general of this test sends g-alpha to the
// airport or orders nothing, and the game ends the attack: carried out, or
// given up because the squad could not walk there. The next call's document may
// not say that the attack still runs, and names the base in the squad's entry
// when it could not reach it.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Receipt, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, tick } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, kindOf } from "./llm.ts";

const SQUAD = "g-alpha";
const TARGET = "base-AirportNorth";
const ISSUE = "https://github.com/Reidond/stavka/issues/160";

type End = "completed" | "destination_not_reached";

type Act =
  | { readonly op: "tick" }
  /** A tick that ends the attack g-alpha carries out. */
  | { readonly op: "end"; readonly id: string; readonly how: End }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string; readonly orders: boolean };

/** What this test reads of the general's document. */
interface Document {
  readonly groups: ReadonlyArray<{
    readonly id: string;
    readonly order: string | null;
    readonly could_not_reach?: ReadonlyArray<string>;
  }>;
}

interface State {
  game: Game;
  /** The newest attack of g-alpha the game holds. */
  attack: string | null;
  /** The highest number of a model call seen open. */
  top: number;
  /** How the game ended g-alpha's last attack, and `top` then: later calls were made knowing it. */
  ended: { readonly how: End; readonly top: number; readonly step: number } | null;
  /** The step of the general's last answer that ordered g-alpha. */
  orderedStep: number;
}

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-facts",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    attack: null,
    top: 0,
    ended: null,
    orderedStep: -1,
  }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 3), choice<Act>({ op: "grant" }, 2)];
    if (w.state.attack !== null) {
      const id = w.state.attack;
      out.push(choice<Act>({ op: "end", id, how: "completed" }, 2));
      out.push(choice<Act>({ op: "end", id, how: "destination_not_reached" }, 2));
    }
    for (const call of w.calls) {
      if (kindOf(call) !== "general") continue;
      out.push(choice<Act>({ op: "answer", call: call.id, orders: true }, 3));
      out.push(choice<Act>({ op: "answer", call: call.id, orders: false }, 2));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...w.calls.map((call) => sequence(call.id)));
    switch (action.op) {
      case "tick":
        w.hosts.stavka.send(tick(state.game, {}));
        return;
      case "end": {
        const receipt: Receipt =
          action.how === "completed"
            ? { command_id: action.id, status: "completed" }
            : { command_id: action.id, status: "failed", reason: action.how };
        w.hosts.stavka.send(tick(state.game, { receipts: [receipt] }));
        return;
      }
      case "grant":
        w.hosts.stavka.send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: { mission_epoch: 1, request_budget: 20, expires_in_ms: 600_000 },
        });
        return;
      case "answer":
        if (action.orders) state.orderedStep = w.step;
        w.services["llm"]?.reply(
          action.call,
          answered({
            intent: action.orders ? "Take the airport." : "Wait and see.",
            orders: action.orders
              ? [{ action: "attack", group_id: SQUAD, objective_id: TARGET, intent: "Take it." }]
              : [],
            standing_orders: [],
          }),
        );
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const told = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (told === null) return;
    for (const receipt of receiptsOf(call)) {
      if (receipt.command_id !== state.attack) continue;
      state.attack = null;
      const how = receipt.status === "completed" ? "completed" : "destination_not_reached";
      state.ended = { how, top: state.top, step: w.step };
    }
    for (const command of told.commands) {
      if (command.type === "attack_group" && command.params["group_id"] === SQUAD) {
        state.attack = command.command_id;
      }
    }
  },
  check(w) {
    const { state } = w;
    for (const call of w.calls) {
      if (kindOf(call) !== "general") continue;
      const { ended } = state;
      if (ended === null || sequence(call.id) <= ended.top) continue;
      const squad = (documentOf(call) as Document).groups.find((group) => group.id === SQUAD);
      // Nobody has given the squad another order since. `(ended)` says that it is over.
      if (state.orderedStep < ended.step) {
        const running = squad?.order != null && !squad.order.endsWith("(ended)");
        const said = `${call.id} says ${SQUAD} is carrying out "${squad?.order}", which the game ended ${ended.how} in step ${ended.step}`;
        if (running && ended.how === "completed") {
          knownBug(`general-told-the-order-under-way: ${said}`, { issue: ISSUE });
        }
        assert(squad !== undefined && !running, "general-told-the-order-under-way", said);
      }
      if (
        ended.how === "destination_not_reached" &&
        squad?.could_not_reach?.includes(TARGET) !== true
      ) {
        knownBug(
          `general-told-where-a-squad-cannot-go: ${call.id} does not say that ${SQUAD} could not reach ${TARGET} in step ${ended.step}`,
          { issue: ISSUE },
        );
      }
    }
  },
});
