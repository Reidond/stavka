// Pass 1. "For fifteen minutes, or until the squad is 200 m nearer to it than
// where it failed" (`PRODUCT.md` section 5.3, "A squad that cannot get there
// goes elsewhere"). From where they stand the squads reach nothing: the game
// ends every order `destination_not_reached`. `unreachable.tear.ts` checks that
// none is sent there again from the same place. Here they are later seen
// somewhere else: one that has come 200 m nearer to the airport tries again.
// One that has come less near, or has walked away from it, does not: it would
// find the same way blocked.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Detail,
  fullTick,
  group,
  OBJECTIVES,
  type Receipt,
  sequence,
  type Vector3,
} from "../support/wire.ts";
import { ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

/** Towards the airport, or away from it when less than 0. */
type Metres = 100 | 250 | -250;
type Act = { readonly op: "tick" } | { readonly op: "walk"; readonly metres: Metres };

interface State {
  game: Game;
  /** How much nearer to the airport than where they started the squads stand. */
  metres: Metres | 0;
  /** Commands the game received and has not ended yet. */
  unended: string[];
  /** The highest command number shown when the squads walked. */
  walkedAt: number;
}

const AIRPORT = OBJECTIVES[1];
const SQUADS = [0, 1, 2].map((index) => group(`g-${index}`, index));
const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

/** `metres` from here on the straight line to the airport. */
const nearer = ([x, y, z]: Vector3, metres: number): Vector3 => {
  const [toX, , toZ] = AIRPORT.position;
  const share = metres / Math.hypot(toX - x, toZ - z);
  return [x + (toX - x) * share, y, z + (toZ - z) * share];
};

/** Every attack on the airport the war room lists. */
const attacks = (detail: Detail) =>
  ordered(detail).filter((row) => row.order.command.type === "attack_group");

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-way-there",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), metres: 0, unended: [], walkedAt: 0 }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const out: Choice<Act>[] = [choice<Act>({ op: "tick" }, 2)];
    // Every squad has failed to get to the airport.
    const failed = new Set(
      (detail === null ? [] : attacks(detail))
        .filter((row) => row.reason === "destination_not_reached")
        .map((row) => row.order.group_id),
    );
    if (state.metres === 0 && failed.size === SQUADS.length) {
      out.push(
        choice<Act>({ op: "walk", metres: 100 }, 2),
        choice<Act>({ op: "walk", metres: 250 }, 4),
        choice<Act>({ op: "walk", metres: -250 }, 4),
      );
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "walk") {
      const detail = w.snapshots.stavka.detail as Detail;
      state.metres = action.metres;
      state.walkedAt = Math.max(...ordered(detail).map((row) => sequence(row.command_id)));
    }
    const receipts: Receipt[] = state.unended.map((id) =>
      state.metres === 0
        ? { command_id: id, status: "failed", reason: "destination_not_reached" }
        : { command_id: id, status: "accepted" },
    );
    state.unended = [];
    const tickId = state.game.next;
    state.game.next += 1;
    const groups = SQUADS.map((squad) => ({
      ...squad,
      position: nearer(squad.position, state.metres),
    }));
    w.hosts.stavka.send({
      as: "game",
      call: "tick",
      body: fullTick({ epoch: state.game.epoch, tickId, groups, receipts }),
    });
  },
  reply(w, sent, answer) {
    const answered = acknowledged(
      w.state.game,
      sent.action as Call,
      answer as { status: number; body: unknown },
    );
    for (const command of answered?.commands ?? []) {
      if ("group_id" in command.params) w.state.unended.push(command.command_id);
    }
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.metres === 0) return;
    const again = attacks(detail).filter((row) => sequence(row.command_id) > state.walkedAt);
    assert(
      state.metres < 200 ? again.length === 0 : again.length > 0,
      "a-squad-that-has-come-nearer-tries-again",
      `${state.metres} m nearer to ${AIRPORT.name} than where every squad failed to reach it, ${again.length} order(s) send one there`,
    );
  },
});
