// Pass 1. Who goes to a base of the side's own with an enemy in it when nobody
// is free and nobody attacks (`PRODUCT.md` section 5.3): the rules take "a squad
// from a quiet base that has another". One that could not get there lately is not
// sent there again, so another tries. All squads of a report stand at the
// headquarters, the only base the side holds. Then a player takes the airport,
// and an enemy that no squad sees is in it, in some trials in the headquarters
// too. The game carries out every order, or its squads find no way to the airport.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { type Bases, baseOf, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const HELD = { status: "friendly", capture_progress: 1 } as const;
/** `capturable` is said only of a base the side does not hold; the farm always carries it. */
const ENTERED = { status: "contested", capture_progress: 1, capturable: undefined } as const;

type Act =
  /** New squads at the headquarters; nothing can be taken. */
  | { readonly op: "home"; readonly squads: 1 | 2 | 3 }
  /** The side holds the airport, and an enemy is in it, or in both bases. */
  | { readonly op: "enemy"; readonly homeToo: boolean; readonly noWay: boolean }
  /** The game reports the same again, and what became of the orders. */
  | { readonly op: "again" };

interface State {
  game: Game;
  born: number;
  squads: string[];
  enemy: { readonly homeToo: boolean; readonly noWay: boolean } | null;
  /** Reports since the enemy came. */
  reports: number;
  /** Orders the game has answered, the one each squad carries out, and the squads that found no way. */
  answered: string[];
  carries: Record<string, string>;
  lost: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-spare",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    born: 0,
    squads: [],
    enemy: null,
    reports: 0,
    answered: [],
    carries: {},
    lost: [],
  }),
  choices({ state }): Choice<Act>[] {
    const home = ([1, 2, 3] as const).map((squads) => choice<Act>({ op: "home", squads }));
    if (state.squads.length === 0) return home;
    if (state.enemy === null) {
      return [
        choice<Act>({ op: "enemy", homeToo: false, noWay: false }),
        choice<Act>({ op: "enemy", homeToo: false, noWay: true }, 2),
        choice<Act>({ op: "enemy", homeToo: true, noWay: false }),
      ];
    }
    return state.enemy.noWay && state.reports < 3 ? [choice<Act>({ op: "again" })] : home;
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "home") {
      state.squads = Array.from({ length: action.squads }, (_, at) => `g-${state.born + at}`);
      state.born += action.squads;
      state.enemy = null;
      state.lost = [];
    }
    if (action.op === "enemy") {
      state.enemy = { homeToo: action.homeToo, noWay: action.noWay };
      state.reports = 0;
    }
    state.reports += 1;
    const receipts: Receipt[] = [];
    const detail = w.snapshots.stavka.detail as Detail | null;
    for (const row of detail === null ? [] : ordered(detail)) {
      const { command_id, order } = row;
      if (order.state !== "sent" || state.answered.includes(command_id)) continue;
      state.answered.push(command_id);
      const squad = order.group_id;
      if (squad === null) continue;
      // A new order ends the one before it.
      const before = state.carries[squad];
      if (before !== undefined) {
        receipts.push({ command_id: before, status: "failed", reason: "superseded" });
        delete state.carries[squad];
      }
      if (state.enemy?.noWay === true && baseOf(row) === AIRPORT.id) {
        state.lost.push(squad);
        receipts.push({ command_id, status: "failed", reason: "destination_not_reached" });
      } else {
        state.carries[squad] = command_id;
        receipts.push({ command_id, status: "accepted" });
      }
    }
    const groups = state.squads.map((id, at): Row => ({ ...group(id, at), status: "defending" }));
    const bases: Bases = {
      [HQ.id]: state.enemy?.homeToo === true ? ENTERED : HELD,
      [AIRPORT.id]: state.enemy === null ? { status: "enemy", capturable: false } : ENTERED,
    };
    w.hosts.stavka.send(
      report(state.game, { groups, receipts, resources: { manpower: 0 } }, bases),
    );
  },
  reply(w, sent, reply) {
    acknowledged(w.state.game, sent.action as Call, reply as { status: number; body: unknown });
  },
  check(w) {
    const { squads, enemy, lost } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || squads.length === 0) return;
    const at = (id: string) =>
      standing(detail)
        .filter((row) => squads.includes(row.squad) && defends(row) && baseOf(row) === id)
        .map(({ squad }) => squad);
    const [home, away] = [at(HQ.id), at(AIRPORT.id)];
    const shown = `${squads.join()} were at the headquarters${enemy === null ? "" : `, an enemy is in the airport${enemy.homeToo ? " and in the headquarters" : ""}, and ${lost.join() || "none"} found no way there`}; ${home.join() || "none"} hold the headquarters and ${away.join() || "none"} the airport`;
    assert(home.length > 0, "a-base-keeps-its-last-squad", shown);
    if (enemy === null) return;
    assert(
      !enemy.homeToo || away.length === 0,
      "no-squad-leaves-a-base-with-an-enemy-in-it",
      shown,
    );
    assert(
      away.every((squad) => !lost.includes(squad)),
      "a-squad-that-found-no-way-is-not-sent-again",
      shown,
    );
    const can = squads.length > 1 && squads.some((squad) => !lost.includes(squad));
    assert(enemy.homeToo || !can || away.length > 0, "a-spare-squad-goes", shown);
  },
});
