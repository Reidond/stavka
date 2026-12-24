// Pass 1. A base that fell while a squad stood in it. With that squad in it the
// enemy's base reads `contested` and says `capturable`: "it is the contested
// base that does not say `capturable`" that is the side's own (`PRODUCT.md`
// section 5.3). A hold there has no point any more: "the rule commander leaves
// a group on its order while that order still has a point". The squad gets a new
// order, and it is no garrison: with two squads one holds a base that is held.
// Only while they take the farm back do they stay: the rule commander "calls no
// squad away from a base it is taking". Each round begins with squads it never
// saw and the farm in the side's hands.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt } from "../support/wire.ts";
import { contact, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { baseOf, type Bases, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;

interface Fallen {
  /** How many enemies are seen in it. */
  readonly enemies: 0 | 6;
  /** It can be taken back now, or the squads in it are doing so. */
  readonly farm: "shut" | "open" | "retaken";
}

type Act =
  /** Two squads stand in the farm, the first with so many of its six soldiers. */
  | { readonly op: "begin"; readonly soldiers: 2 | 6 }
  /** The farm falls. */
  | ({ readonly op: "fall" } & Fallen)
  /** One more report of the same. */
  | { readonly op: "again" };

interface State {
  game: Game;
  born: number;
  squads: string[];
  soldiers: 2 | 6;
  fallen: Fallen | null;
  /** Reports since the farm fell. */
  since: number;
  /** The squads' orders when it fell. */
  before: string[];
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const ordersOf = (detail: Detail | null, squads: ReadonlyArray<string>): string[] =>
  (detail === null ? [] : ordered(detail))
    .filter(({ order }) => order.group_id !== null && squads.includes(order.group_id))
    .map((row) => row.command_id);

/** The squads whose newest order is to hold this base. */
const holders = (detail: Detail | null, squads: ReadonlyArray<string>, base: string) =>
  detail === null
    ? []
    : standing(detail)
        .filter((row) => squads.includes(row.squad) && defends(row) && baseOf(row) === base)
        .map((row) => row.squad);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-lost-post",
  maxSteps: 9,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    born: 0,
    squads: [],
    soldiers: 6,
    fallen: null,
    since: 0,
    before: [],
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const begin = ([2, 6] as const).map((soldiers) => choice<Act>({ op: "begin", soldiers }));
    if (state.fallen !== null) {
      return state.since < 2 ? [choice<Act>({ op: "again" })] : begin;
    }
    const held = holders(w.snapshots.stavka.detail as Detail | null, state.squads, FARM.id);
    return held.length === 0
      ? begin
      : [
          ...([0, 6] as const).flatMap((enemies) =>
            (["shut", "open"] as const).map((farm) => choice<Act>({ op: "fall", enemies, farm })),
          ),
          choice<Act>({ op: "fall", enemies: 0, farm: "retaken" }, 3),
        ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "begin") {
      state.squads = [`g-${state.born}`, `g-${state.born + 1}`];
      state.born += 2;
      state.soldiers = action.soldiers;
      state.fallen = null;
      state.since = 0;
    } else {
      if (action.op === "fall") {
        state.fallen = { enemies: action.enemies, farm: action.farm };
        state.before = ordersOf(w.snapshots.stavka.detail as Detail | null, state.squads);
      }
      state.since += 1;
    }
    const [x, y, z] = FARM.position;
    const groups = state.squads.map((id, index): Row => ({
      ...group(id),
      position: [x + index * 10, y, z],
      status: "defending",
      strength: { current: index === 0 ? state.soldiers : 6, max: 6 },
    }));
    const contacts = Array.from({ length: state.fallen?.enemies ?? 0 }, (_, index) =>
      contact(`e-${index}`, state.squads[0]!, [x + 40, y, z + index * 5]),
    );
    const detail = w.snapshots.stavka.detail as Detail | null;
    const receipts: Receipt[] = (detail === null ? [] : ordered(detail))
      .filter(({ order }) => order.state === "sent" && order.group_id !== null)
      .map(({ command_id }) => ({ command_id, status: "accepted" }));
    const farm =
      state.fallen === null
        ? ({ status: "friendly", capture_progress: 1 } as const)
        : ({
            status: "contested",
            capture_progress: state.fallen.farm === "retaken" ? 0.4 : 0,
            capturable: state.fallen.farm !== "shut",
          } as const);
    const bases: Bases = { [AIRPORT.id]: { capturable: false }, [FARM.id]: farm };
    const says = { groups, contacts, receipts, resources: { manpower: 0 } };
    w.hosts.stavka.send(report(state.game, says, bases));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.fallen === null) return;
    const { enemies, farm } = state.fallen;
    const says = `the enemy has the farm with ${enemies} seen in it, it is ${farm}, and two squads stand there, the first with ${state.soldiers}`;
    if (farm === "retaken") {
      const news = ordersOf(detail, state.squads).filter((id) => !state.before.includes(id));
      assert(
        news.length === 0,
        "squads-that-take-their-base-back-stay-in-it",
        `${says}: ${news.join(", ")} came for them`,
      );
      return;
    }
    const lost = holders(detail, state.squads, FARM.id);
    assert(
      lost.length === 0,
      "nobody-goes-on-holding-a-lost-base",
      `${says}: ${lost.join(", ")} still hold(s) it`,
    );
    assert(
      holders(detail, state.squads, HQ.id).length > 0,
      "a-lost-base-has-no-garrison",
      `${says}: nobody holds ${HQ.name}`,
    );
  },
});
