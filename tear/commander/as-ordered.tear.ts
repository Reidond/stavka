// Pass 1. The game is told what the general decided (`PRODUCT.md` sections
// 5.2 and 5.3): the order it gets is of the kind and leads to the place the
// general named, also when that place lies beside a base the order names, and
// a decision made before the game asked again replaces the one that had not
// left yet, so a squad never gets two orders at once.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { acknowledged, type Game, newGame, tick } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { decision, grant, isGrantCall, type Order, tierOf } from "./provider.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
const SQUAD = group("g-alpha");

/** 200 m from the farm, which cannot be taken yet. */
const BESIDE: readonly [number, number] = [FARM.position[0] - 200, FARM.position[2]];
const CROSSING: readonly [number, number] = [1300, 3150];

/** What the general can decide, and the command it is. */
const PLANS = {
  "attack the airport": {
    order: { action: "attack", objective_id: AIRPORT.id },
    type: "attack_group",
    to: [AIRPORT.position[0], AIRPORT.position[2]],
  },
  "attack beside the farm": {
    order: { action: "attack", objective_id: FARM.id, position: BESIDE },
    type: "attack_group",
    to: BESIDE,
  },
  "move to the crossing": {
    order: { action: "move", position: CROSSING },
    type: "move_group",
    to: CROSSING,
  },
  "defend the headquarters": {
    order: { action: "defend", objective_id: HQ.id },
    type: "defend_group",
    to: [HQ.position[0], HQ.position[2]],
  },
} as const satisfies Record<string, { order: Order; type: string; to: readonly [number, number] }>;

type Plan = keyof typeof PLANS;

type Act =
  | { readonly op: "tick" }
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string; readonly plan: Plan };

interface State {
  game: Game;
  granted: boolean;
  /** The general's last decision; `null` while the rules still command. */
  last: Plan | null;
  /** The last command the game got for the squad: the rules may have given the same order before. */
  held: string | null;
}

const said = (type: string, to: readonly [number, number]): string =>
  `${type} to ${to.map((metres) => Math.round(metres)).join(", ")}`;

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-as-ordered",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), granted: false, last: null, held: null }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.game.acked === null) return [choice<Act>({ op: "tick" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const plans = (Object.keys(PLANS) as Plan[]).filter((plan) => plan !== state.last);
    return [
      choice<Act>({ op: "tick" }, 3),
      ...w.calls
        .filter((call) => tierOf(call) === "general")
        .flatMap(({ id: call }) => plans.map((plan) => choice<Act>({ op: "decide", call, plan }))),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "tick") {
      w.hosts.stavka.send(tick(state.game, { groups: [SQUAD], manpower: 0 }));
    } else if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
    } else {
      state.last = action.plan;
      const order = { ...PLANS[action.plan].order, group_id: SQUAD.id };
      w.services["llm"]?.reply(action.call, decision([order]));
    }
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    if (isGrantCall(call)) assert(answer.status === 200, "granted", JSON.stringify(answer));
    const answered = acknowledged(state.game, call, answer);
    if (answered === null) return;
    const got = answered.commands
      .filter((command) => command.params["group_id"] === SQUAD.id)
      .map(({ type, params }) => {
        const to = (params["destination"] ?? params["position"]) as Vector3;
        return said(type, [to[0], to[2]]);
      });
    state.held = got.at(-1) ?? state.held;
    if (state.last === null) return;
    const { type, to } = PLANS[state.last];
    assert(
      got.length <= 1 && state.held === said(type, to),
      "the-game-gets-the-generals-last-order",
      `the general decided to ${state.last}; the game got ${got.join(" and ") || "nothing"} and holds ${String(state.held)}`,
    );
  },
});
