// Pass 1. Worn squads that are taking a base (`PRODUCT.md` section 5.3, "The
// rules fight by strength"): the rule commander "calls no squad away from a base
// it is taking, worn or not". It raises three squads here and sends two against
// the airport, and both arrive worn down to two soldiers. While the capture
// runs, nobody gives them another order or sends them away for a new squad,
// though the cap is full and they stand still for minutes. Without a capture
// they are not left there.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Command,
  type Detail,
  group,
  OBJECTIVES,
  type Receipt,
  type Vector3,
} from "../support/wire.ts";
import { ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, type Bases, report, standing } from "./standing.ts";

const [HQ, AIRPORT] = OBJECTIVES;
/** Of three squads one garrisons the headquarters and two attack. */
const CAP = 3;
/** Less than a minute: a game silent for longer counts as gone. */
const STEP_SECONDS = 40;

type Act =
  /** The game reports, and has carried out the orders of the last reply. */
  | { readonly op: "tick" }
  /** The squads of the assault stand in the airport, worn, and its capture runs or does not. */
  | { readonly op: "arrive"; readonly capture: boolean }
  /** The same report `STEP_SECONDS` later. */
  | { readonly op: "later" };

interface State {
  game: Game;
  squads: { readonly id: string; readonly position: Vector3 }[];
  arrived: Command[];
  /** The squads in the airport; none before they arrive. */
  there: string[];
  capture: boolean;
  /** The orders for them when they arrived. */
  before: string[];
}

const ordersFor = (detail: Detail | null, squads: ReadonlyArray<string>) =>
  detail === null
    ? []
    : ordered(detail).filter(
        ({ order }) => order.group_id !== null && squads.includes(order.group_id),
      );
const assaultOf = (detail: Detail | null): string[] =>
  detail === null
    ? []
    : standing(detail)
        .filter(attacks)
        .map(({ squad }) => squad);

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-finishes-the-capture",
  maxSteps: 14,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    squads: [],
    arrived: [],
    there: [],
    capture: false,
    before: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.there.length > 0) return [choice<Act>({ op: "later" })];
    return assaultOf(w.snapshots.stavka.detail as Detail | null).length < CAP - 1
      ? [choice<Act>({ op: "tick" })]
      : [
          choice<Act>({ op: "arrive", capture: true }, 3),
          choice<Act>({ op: "arrive", capture: false }),
        ];
  },
  act(w, action) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (action.op === "arrive") {
      state.there = assaultOf(detail);
      state.capture = action.capture;
      state.before = ordersFor(detail, state.there).map((row) => row.command_id);
    }
    if (action.op === "later") {
      w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
    }
    const receipts: Receipt[] = state.arrived.map(({ command_id, type, params }) => {
      if (type === "spawn_group") {
        state.squads.push({ id: `g-${command_id}`, position: params["position"] as Vector3 });
      }
      return { command_id, status: type === "spawn_group" ? "completed" : "accepted" };
    });
    state.arrived = [];
    const groups = state.squads.map(({ id, position }): Row => {
      const there = state.there.includes(id);
      return {
        ...group(id),
        position: there ? AIRPORT.position : position,
        strength: { current: there ? 2 : 6, max: 6 },
        // The rules raise the next squad once those there have work.
        status: "moving",
      };
    });
    const resources = { manpower: 100, max_active_units: CAP };
    const bases: Bases =
      state.there.length === 0
        ? {}
        : {
            [AIRPORT.id]: { status: "contested", capture_progress: state.capture ? 0.7 : 0 },
          };
    w.hosts.stavka.send(report(state.game, { groups, receipts, resources }, bases));
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    if (call.as === "clock") return;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    const answered = acknowledged(state.game, call, answer);
    if (answered !== null) state.arrived = [...answered.commands];
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.there.length === 0) return;
    const news = ordersFor(detail, state.there).filter(
      (row) => !state.before.includes(row.command_id),
    );
    const said = news.map(({ order }) => `${order.command.type} ${order.group_id}`).join(", ");
    assert(
      !state.capture || news.length === 0,
      "squads-that-are-taking-a-base-stay-in-it",
      `the airport is at 70% and its squads of two were ordered: ${said}`,
    );
    assert(
      state.capture || state.there.every((id) => news.some(({ order }) => order.group_id === id)),
      "worn-squads-are-not-left-at-a-base-nobody-takes",
      `${state.there.join(", ")} stand worn in the airport, no capture runs, ${HQ.name} is held; ordered: ${said || "none"}`,
    );
  },
});
