// Pass 1. One worn squad after the other goes for a new one (`PRODUCT.md`
// section 5.3, "A spent squad makes room for a new one"). The cap is two
// squads, and each is worn from the second report on that shows it. The general
// orders a new squad each time, alone or beside an order for one of the two.
// `general-full-cap` tries what else can keep a squad from going.
//
// - a-squad-with-an-order-stays: never one the same answer gives an order.
// - the-next-goes-once-the-new-one-is-there: a worn squad without one goes, and
//   one comes, also right after another did.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Command,
  group,
  OBJECTIVES,
  type Receipt,
  sequence,
  type Vector3,
} from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { decision, grant, type Order, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [, , FARM] = OBJECTIVES;
const CAP = 2;

type Act =
  | { readonly op: "grant" | "tick" }
  /** A new squad, and an order for `squad`: to hold the farm, where it stands. */
  | { readonly op: "reinforce"; readonly call: string; readonly squad: string | null };

interface State {
  game: Game;
  squads: { readonly id: string; readonly position: Vector3; worn: boolean }[];
  /** The commands of the last reply: the game carries them out at its next report. */
  arrived: Command[];
  /** The general's answer that no reply has carried yet: the squad it orders, and those that may go for the new one. */
  answer: { readonly ordered: string | null; readonly may: ReadonlyArray<string> } | null;
  /** The newest call before the grant: it is of an earlier trial. */
  foreign: number | null;
}

const asked = (calls: ReadonlyArray<OpenCall>, foreign: number) =>
  calls.find((call) => tierOf(call) === "general" && sequence(call.id) > foreign);

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-one-by-one",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), squads: [], arrived: [], answer: null, foreign: null }),
  choices(w): Choice<Act>[] {
    const { answer, arrived, foreign, game, squads } = w.state;
    if (game.acked === null) return [choice<Act>({ op: "tick" })];
    if (foreign === null) return [choice<Act>({ op: "grant" })];
    const call = asked(w.calls, foreign);
    const fresh = squads.length === CAP && !squads.some(({ worn }) => worn);
    if (call === undefined || arrived.length > 0 || answer !== null || fresh) {
      return [choice<Act>({ op: "tick" })];
    }
    const either = squads.length < CAP ? [] : squads.map(({ id }) => id);
    return [null, ...either].map((squad) => choice<Act>({ op: "reinforce", call: call.id, squad }));
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "grant") {
      state.foreign = Math.max(0, ...w.calls.map((call) => sequence(call.id)));
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "reinforce") {
      const worn = state.squads.filter((squad) => squad.worn && squad.id !== action.squad);
      state.answer = { ordered: action.squad, may: worn.map(({ id }) => id) };
      const orders: Order[] = [{ action: "reinforce", objective_id: FARM.id }];
      if (action.squad !== null) {
        orders.push({ action: "defend", group_id: action.squad, objective_id: FARM.id });
      }
      w.services["llm"]?.reply(action.call, decision(orders));
      return;
    }
    for (const squad of state.squads) squad.worn = true;
    const receipts = state.arrived.map(({ command_id, type, params }): Receipt => {
      if (type === "despawn_group") {
        state.squads = state.squads.filter(({ id }) => id !== params["group_id"]);
      }
      if (type === "spawn_group") {
        const position = params["position"] as Vector3;
        state.squads.push({ id: `g-${command_id}`, position, worn: false });
      }
      return { command_id, status: type === "defend_group" ? "accepted" : "completed" };
    });
    state.arrived = [];
    const groups = state.squads.map(({ id, position, worn }) => ({
      ...group(id),
      position,
      strength: { current: worn ? 2 : 6, max: 6 },
      status: "defending" as const,
    }));
    w.hosts.stavka.send(
      report(
        state.game,
        { groups, receipts, resources: { max_active_units: CAP } },
        { [FARM.id]: { status: "friendly" } },
      ),
    );
  },
  reply(w, sent, reply) {
    const { state } = w;
    const said = reply as { readonly status: number; readonly body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, said);
    if (answered === null) return;
    state.arrived = [...answered.commands];
    if (state.answer === null) return;
    const { ordered, may } = state.answer;
    state.answer = null;
    if (state.squads.length < CAP) return;
    const of = (type: string) => state.arrived.filter((command) => command.type === type);
    const gone = of("despawn_group").map(({ params }) => params["group_id"]);
    const shown = `an order for ${ordered ?? "no squad"}, of the worn squads ${may.join() || "none"} may go: ${gone.join() || "none"} is to go and ${of("spawn_group").length} to come`;
    assert(!gone.includes(ordered), "a-squad-with-an-order-stays", shown);
    assert(
      gone.length === Math.min(1, may.length) &&
        gone.every((squad) => may.includes(String(squad))) &&
        of("spawn_group").length === gone.length,
      "the-next-goes-once-the-new-one-is-there",
      shown,
    );
  },
  check() {},
});
