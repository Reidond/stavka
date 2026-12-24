// Pass 1. "The rules send a squad that is stuck elsewhere" (`PRODUCT.md`
// section 5.3), and no other: one that has not moved for two minutes more than
// 300 m from its target is stuck "when nothing explains it: no known enemy
// within 600 m, no casualty in the last two minutes, no capture running at its
// target or where it stands". Sent away without need it leaves a fight or a
// base that is falling; left where it is without a reason it stands about for
// a quarter of an hour. Each squad here is the only one of the side, is sent to
// the airport, and stands still from its first report on. The model moves the
// clock, less than a minute a step: a game silent for longer counts as gone.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact, type GameEvent } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, type Base, baseOf, type Bases, report, standing } from "./standing.ts";

const [, AIRPORT, FARM] = OBJECTIVES;
const STEP_SECONDS = 40;
const STILL_SECONDS = 120;

/**
 * Where a squad stands, all more than 300 m from the airport, and an enemy 400
 * to 500 m from it who is too far from every base to defend or threaten one.
 */
const PLACES = {
  /** A base the side holds reads `capture_progress` 1: no capture runs there. */
  "at home": { at: [1260, 1.2, 3290], enemy: [1660, 1.2, 3500] },
  "at the farm": { at: [2008, 50, 2909], enemy: [2008, 50, 3400] },
  "on open ground": { at: [1550, 1.2, 3400], enemy: [1900, 1.2, 3600] },
} as const satisfies Record<string, { at: Vector3; enemy: Vector3 }>;
type Place = keyof typeof PLACES;

type Why =
  | "nothing"
  | "an enemy is near"
  | "it loses men"
  | "its target is being captured"
  | "the base beside it is being captured";

type Act =
  | { readonly op: "arrives"; readonly place: Place; readonly why: Why }
  | { readonly op: "stands" };

interface State {
  game: Game;
  born: number;
  place: Place;
  why: Why;
  /** For how long the clock was moved since the squad was first reported. */
  seconds: number;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" }, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-stuck",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, place: "at home", why: "nothing", seconds: 0 }),
  choices({ state }): Choice<Act>[] {
    if (state.born > 0 && state.seconds < STILL_SECONDS) return [choice<Act>({ op: "stands" })];
    return (Object.keys(PLACES) as Place[]).flatMap((place) => [
      choice<Act>({ op: "arrives", place, why: "nothing" }, 2),
      choice<Act>({ op: "arrives", place, why: "an enemy is near" }),
      choice<Act>({ op: "arrives", place, why: "it loses men" }),
      choice<Act>({ op: "arrives", place, why: "its target is being captured" }),
      ...(place === "at the farm"
        ? [choice<Act>({ op: "arrives", place, why: "the base beside it is being captured" }, 3)]
        : []),
    ]);
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "arrives") {
      state.born += 1;
      state.place = action.place;
      state.why = action.why;
      state.seconds = 0;
    } else {
      state.seconds += STEP_SECONDS;
      w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
    }
    // The squad has its order before anything happens around it.
    const why = action.op === "arrives" ? "nothing" : state.why;
    const id = `g-${state.born}`;
    const { at, enemy } = PLACES[state.place];
    const events: GameEvent[] =
      why === "it loses men"
        ? [
            {
              id: `ev-${state.game.next}`,
              type: "casualty",
              timestamp: 5,
              significance: "notable",
              group_id: id,
              position: at,
            },
          ]
        : [];
    const bases: Partial<Record<Why, Bases>> = {
      "its target is being captured": { [AIRPORT.id]: { capture_progress: 0.4 } },
      "the base beside it is being captured": {
        [FARM.id]: { capturable: true, capture_progress: 0.4 },
      },
    };
    // An idle squad would be given its order again after two minutes.
    const squad = { ...group(id), position: at, status: "moving" } as const;
    const contacts = why === "an enemy is near" ? [contact("e-1", id, enemy)] : [];
    const says = { groups: [squad], contacts, events, resources: { manpower: 0 } };
    w.hosts.stavka.send(report(state.game, says, bases[why] ?? {}));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const order = standing(detail).find((row) => row.squad === `g-${state.born}`);
    const to: Base | null = order === undefined ? null : baseOf(order);
    const attacksAirport = order !== undefined && attacks(order) && to === AIRPORT.id;
    const stuck = state.why === "nothing" && state.seconds >= STILL_SECONDS;
    assert(
      attacksAirport === !stuck,
      "only-a-squad-that-is-stuck-is-sent-elsewhere",
      `the squad has stood ${state.place} for ${state.seconds} s, ${state.why === "nothing" ? "for no reason" : `and ${state.why}`}: its order is ${String(order?.order.command.type)} at ${String(to)}`,
    );
  },
});
