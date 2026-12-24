// Pass 1. What the general is told is what holds (`PRODUCT.md` section 5.3:
// the situation states "how many reinforcements would be accepted now, those on
// the way counted"; "The general is told which objectives a squad could not
// reach"). The general of this test raises as many squads as its document says
// it may and sends g-alpha to the airport, or orders nothing. The game has
// manpower for two squads above the reserve and never answers the orders to
// raise them, so those squads stay on the way; it ends g-alpha's attacks, and an
// order that a newer one replaced as `superseded`, as the addon does.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, type Receipt, sequence } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, tick } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, kindOf } from "./llm.ts";

const SQUAD = "g-alpha";
const TARGET = "base-AirportNorth";
/** The reserve of 12, two squads of 6, and 2 to spare (`PRODUCT.md` section 5.3). */
const MANPOWER = 26;

type End = "completed" | "destination_not_reached";

type Act =
  | { readonly op: "tick" }
  /** A tick that ends the attack g-alpha carries out. */
  | { readonly op: "end"; readonly id: string; readonly how: End }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string; readonly orders: boolean };

/** What this test reads of the general's document. */
interface Document {
  readonly resources: { readonly reinforcements_left?: number };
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
  /** The newest order of g-alpha the game holds, of any kind. */
  running: string | null;
  /** The answers to replaced orders, for the next tick. */
  replaced: Receipt[];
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
    running: null,
    replaced: [],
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
        w.hosts.stavka.send(tick(state.game, { receipts: state.replaced, manpower: MANPOWER }));
        return;
      case "end": {
        const receipt: Receipt =
          action.how === "completed"
            ? { command_id: action.id, status: "completed" }
            : { command_id: action.id, status: "failed", reason: action.how };
        w.hosts.stavka.send(
          tick(state.game, { receipts: [...state.replaced, receipt], manpower: MANPOWER }),
        );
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
      case "answer": {
        const call = w.calls.find((open) => open.id === action.call);
        if (call === undefined) return;
        const left = (documentOf(call) as Document).resources.reinforcements_left ?? 0;
        if (!action.orders) {
          w.services["llm"]?.reply(
            action.call,
            answered({ intent: "Wait and see.", orders: [], standing_orders: [] }),
          );
          return;
        }
        state.orderedStep = w.step;
        w.services["llm"]?.reply(
          action.call,
          answered({
            intent: "Take the airport and raise every squad there is manpower for.",
            orders: [
              { action: "attack", group_id: SQUAD, objective_id: TARGET, intent: "Take it." },
              ...Array.from({ length: left }, () => ({
                action: "reinforce",
                objective_id: "base-HQWest",
                intent: "Raise a squad.",
              })),
            ],
            standing_orders: [],
          }),
        );
      }
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const told = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (told === null) return;
    const sentReceipts = receiptsOf(call);
    state.replaced = state.replaced.filter(
      (row) => !sentReceipts.some((receipt) => receipt.command_id === row.command_id),
    );
    for (const receipt of sentReceipts) {
      if (receipt.command_id === state.running) state.running = null;
      if (receipt.command_id !== state.attack) continue;
      state.attack = null;
      const how = receipt.status === "completed" ? "completed" : "destination_not_reached";
      state.ended = { how, top: state.top, step: w.step };
    }
    for (const command of told.commands) {
      if (command.params["group_id"] !== SQUAD || command.command_id === state.running) continue;
      if (state.running !== null) {
        state.replaced.push({
          command_id: state.running,
          status: "failed",
          reason: "superseded",
        });
      }
      state.running = command.command_id;
      state.attack = command.type === "attack_group" ? command.command_id : null;
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const decision of detail?.decisions ?? []) {
      if (decision.actor !== "general") continue;
      for (const order of decision.orders) {
        assert(
          order.reason !== "manpower_reserve",
          "general-told-how-many-squads-it-may-raise",
          `${decision.id} raised as many squads as it was told it may, and one was refused`,
        );
      }
    }
    for (const call of w.calls) {
      if (kindOf(call) !== "general") continue;
      const { ended } = state;
      if (ended === null || sequence(call.id) <= ended.top) continue;
      const squad = (documentOf(call) as Document).groups.find((group) => group.id === SQUAD);
      // Nobody has given the squad another order since.
      if (state.orderedStep < ended.step) {
        assert(
          squad?.order === null,
          "general-told-the-order-under-way",
          `${call.id} says ${SQUAD} is carrying out "${squad?.order}", which the game ended ${ended.how} in step ${ended.step}`,
        );
      }
      if (ended.how === "destination_not_reached") {
        assert(
          squad?.could_not_reach?.includes(TARGET) === true,
          "general-told-where-a-squad-cannot-go",
          `${call.id} does not say that ${SQUAD} could not reach ${TARGET} in step ${ended.step}`,
        );
      }
    }
  },
});
