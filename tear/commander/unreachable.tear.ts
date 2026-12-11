// Pass 1. An objective a squad cannot get to (issue 71; `PRODUCT.md` section
// 5.3, "A squad that cannot get there goes elsewhere"). The game is an addon
// whose squads reach no base: it ends every attack it is sent `failed`, with
// `destination_not_reached` as when the engine finds no path, or with
// `order_timeout` as when its 900 s run out. After one
// `destination_not_reached`, or two `order_timeout`s in a row, for a squad and
// a place, the rule commander does not send that squad there again for
// fifteen minutes. A trial lasts seconds, so within a trial it never does.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import type { Receipt, Vector3 } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf, squads, tick } from "./game.ts";

type Reason = "destination_not_reached" | "order_timeout";

type Act =
  | { readonly op: "full" }
  | { readonly op: "delta" }
  /** A delta that ends one attack the game holds. */
  | { readonly op: "fail"; readonly id: string; readonly reason: Reason };

/** Three squads at the headquarters: one garrisons it, two attack (`PRODUCT.md` section 5.3). */
const SQUADS = squads("g-alpha", "g-bravo", "g-charlie");

/** Two orders this close together send a squad to the same place (`PRODUCT.md` section 5.3). */
const SAME_PLACE_METERS = 25;

/** `order_timeout`s in a row for a squad and a place that put the place out of its reach. */
const TIMEOUTS_IN_A_ROW = 2;

interface Attack {
  readonly group: string;
  readonly destination: Vector3;
}

interface State {
  game: Game;
  /** Command ids the game received. */
  received: string[];
  /** Every attack the game received, by command id. */
  attacks: Record<string, Attack>;
  /** Attacks the game holds and has not ended. */
  open: string[];
  /** Attacks the game ended, by command id, with the step of the acknowledged tick that said so. */
  ended: Record<string, { readonly reason: Reason; readonly step: number }>;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const samePlace = (left: Vector3, right: Vector3): boolean =>
  Math.hypot(left[0] - right[0], left[2] - right[2]) <= SAME_PLACE_METERS;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-unreachable",
  maxSteps: 10,
  // A tick and its successor can be on the wire together.
  concurrency: 2,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), received: [], attacks: {}, open: [], ended: {} }),
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [choice<Act>({ op: "full" })];
    if (w.state.game.acked === null) return out;
    out.push(choice<Act>({ op: "delta" }, 2));
    for (const id of w.state.open.slice(-2)) {
      out.push(choice<Act>({ op: "fail", id, reason: "destination_not_reached" }, 2));
      out.push(choice<Act>({ op: "fail", id, reason: "order_timeout" }, 2));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "full") {
      w.hosts.stavka.send(tick(state.game, { groups: SQUADS }));
      return;
    }
    // The game ends an attack once: a second draw of the same one in a round is a plain delta.
    const ends = action.op === "fail" && state.open.includes(action.id);
    const receipts: Receipt[] = [];
    if (ends) {
      state.open = state.open.filter((id) => id !== action.id);
      receipts.push({ command_id: action.id, status: "failed", reason: action.reason });
    }
    w.hosts.stavka.send(tick(state.game, { receipts }));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answered = acknowledged(state.game, call, reply as { status: number; body: unknown });
    if (answered === null) {
      // The Commander did not take the tick: the attack is still the game's to end.
      for (const receipt of receiptsOf(call)) {
        if (!state.open.includes(receipt.command_id)) state.open.push(receipt.command_id);
      }
      return;
    }
    for (const receipt of receiptsOf(call)) {
      state.ended[receipt.command_id] ??= { reason: receipt.reason as Reason, step: w.step };
    }
    for (const command of answered.commands) {
      const id = command.command_id;
      if (state.received.includes(id)) continue;
      state.received.push(id);
      if (command.type !== "attack_group") continue;
      const attack: Attack = {
        group: command.params["group_id"] as string,
        destination: command.params["destination"] as Vector3,
      };
      // Attacks of the same squad on the same place that the game ended in an
      // earlier step. One ended in this round may have arrived after this
      // reply left.
      const before = Object.entries(state.ended).filter(([endedId, ended]) => {
        const earlier = state.attacks[endedId];
        return (
          earlier !== undefined &&
          ended.step < w.step &&
          earlier.group === attack.group &&
          samePlace(earlier.destination, attack.destination)
        );
      });
      const unreachable = before.filter(([, ended]) => ended.reason === "destination_not_reached");
      const timeouts = before.filter(([, ended]) => ended.reason === "order_timeout");
      assert(
        unreachable.length === 0 && timeouts.length < TIMEOUTS_IN_A_ROW,
        "no-attack-again-where-the-squad-cannot-go",
        `${id} sends ${attack.group} to ${attack.destination.join(",")} again after ${before
          .map(([endedId, ended]) => `${endedId} ended ${ended.reason} in step ${ended.step}`)
          .join(", ")}`,
      );
      state.attacks[id] = attack;
      state.open.push(id);
    }
  },
});
