// Pass 1. When the rules send a squad to the same base again (`PRODUCT.md`
// section 5.3). The only squad has one base to attack. An attack the game says
// was carried out is not repeated for two minutes; one that ended
// `destination_not_reached`, or `order_timeout` twice in a row, not for
// fifteen while the squad stays where it is, as here (`way-there` moves it);
// after a single `order_timeout` it is given at once, and an attack that was
// carried out in between makes the next `order_timeout` a first one again.
// `unreachable` holds the ban in the minutes it lasts; here the clock moves
// past it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { acknowledged, type Game, newGame, receiptsOf } from "./game.ts";
import { attacks, baseOf, report, standing } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;
const REPEAT_SECONDS = 120;
const BAN_SECONDS = 900;

type End = "carried out" | "no path" | "out of time";

type Act =
  | { readonly op: "tick" }
  /** The game ends the attack it was sent. */
  | { readonly op: "end"; readonly id: string; readonly how: End }
  /** Time passes, and the game reports again. */
  | { readonly op: "later"; readonly seconds: number };

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  /** The orders the game holds, by id; `true` for an attack on the airport. */
  held: Record<string, boolean>;
  /** The last end of an attack on the airport. */
  last: End | null;
  /** `order_timeout`s in a row. */
  timeouts: number;
  /** Before this time the airport is not given again. */
  notBefore: number;
}

const RECEIPT: Readonly<Record<End, Omit<Receipt, "command_id">>> = {
  "carried out": { status: "completed" },
  "no path": { status: "failed", reason: "destination_not_reached" },
  "out of time": { status: "failed", reason: "order_timeout" },
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-second-try",
  maxSteps: 9,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    clock: 0,
    held: {},
    last: null,
    timeouts: 0,
    notBefore: 0,
  }),
  choices(w): Choice<Act>[] {
    const { held, clock, notBefore, last } = w.state;
    const attack = Object.keys(held).find((id) => held[id]);
    if (attack !== undefined) {
      return [
        choice<Act>({ op: "end", id: attack, how: "out of time" }, last === "out of time" ? 1 : 3),
        choice<Act>({ op: "end", id: attack, how: "carried out" }, last === "out of time" ? 3 : 1),
        choice<Act>({ op: "end", id: attack, how: "no path" }),
      ];
    }
    if (clock >= notBefore) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "later", seconds: 60 }),
      choice<Act>({ op: "later", seconds: notBefore - clock + 5 }, 4),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "later") {
      state.clock += action.seconds;
      w.hosts.stavka.send({ as: "clock", seconds: action.seconds });
    }
    const receipts: Receipt[] = Object.keys(state.held).map((id) => ({
      command_id: id,
      status: "accepted",
    }));
    if (action.op === "end") {
      delete state.held[action.id];
      receipts.splice(0, receipts.length, { command_id: action.id, ...RECEIPT[action.how] });
      state.timeouts = action.how === "out of time" ? state.timeouts + 1 : 0;
      state.last = action.how;
      if (action.how === "carried out") state.notBefore = state.clock + REPEAT_SECONDS;
      else if (action.how === "no path" || state.timeouts === 2) {
        state.notBefore = state.clock + BAN_SECONDS;
        state.timeouts = 0;
      }
    }
    const says = { groups: [group("g-only")], resources: { manpower: 0 }, receipts };
    w.hosts.stavka.send(report(state.game, says));
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(w.state.game, call, answer);
    if (answered === null) return;
    const ended = receiptsOf(call).filter((receipt) => receipt.status !== "accepted");
    for (const command of answered.commands) {
      if (ended.some((receipt) => receipt.command_id === command.command_id)) continue;
      const to = command.params["destination"] as readonly number[] | undefined;
      w.state.held[command.command_id] =
        command.type === "attack_group" && to?.[0] === AIRPORT.position[0];
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const order = standing(detail).find((row) => row.squad === "g-only");
    const open = order !== undefined && !["completed", "failed", "rejected"].includes(order.status);
    const sent = open && attacks(order) && baseOf(order) === AIRPORT.id;
    assert(
      sent === state.clock >= state.notBefore,
      "the-same-base-again-only-when-it-may",
      `${state.clock} s in, the squad is ${sent ? "" : "not "}sent to the airport; its last attack there ended "${String(state.last)}", and it may go again from ${state.notBefore} s`,
    );
  },
});
