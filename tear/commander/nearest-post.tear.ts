// Pass 1. Where a worn squad goes (`PRODUCT.md` section 5.3, "The rules fight
// by strength"): "withdraws one that falls to it to the nearest held objective".
// The side holds the headquarters and the farm, a kilometre apart, and nobody
// has a post yet. Each report is of two squads the Commander never saw, one of
// them worn, at one of three places. The other attacks when the airport can be
// taken, or holds too; it may stand nearer to a base than the worn one.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import type { Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { baseOf, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

/** In the airport, 440 m from the headquarters; 390 m from the farm; 470 m from the headquarters. */
const PLACES = {
  airport: AIRPORT.position,
  "farm side": [1850, 20, 3060],
  "home side": [1600, 10, 3130],
} as const satisfies Record<string, Vector3>;
type Place = keyof typeof PLACES;

interface Act {
  readonly worn: Place;
  readonly sound: Place;
  /** The airport can be taken now. */
  readonly open: boolean;
}

interface State {
  game: Game;
  born: number;
  now: Act | null;
  worn: string;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-nearest-post",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, now: null, worn: "" }),
  choices: (): Choice<Act>[] =>
    (Object.keys(PLACES) as Place[]).flatMap((worn) =>
      (Object.keys(PLACES) as Place[]).flatMap((sound) =>
        [false, true].map((open) => choice<Act>({ worn, sound, open })),
      ),
    ),
  act(w, action) {
    const { state } = w;
    state.now = action;
    state.worn = `g-${state.born}`;
    const row = (id: string, place: Place, current: number): Row => ({
      ...group(id),
      position: PLACES[place],
      status: "moving",
      strength: { current, max: 6 },
    });
    const groups = [row(state.worn, action.worn, 3), row(`g-${state.born + 1}`, action.sound, 6)];
    state.born += 2;
    w.hosts.stavka.send(
      report(
        state.game,
        { groups, resources: { manpower: 0 } },
        { [AIRPORT.id]: { capturable: action.open }, [FARM.id]: { status: "friendly" } },
      ),
    );
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, worn } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || now === null) return;
    const order = standing(detail).find((row) => row.squad === worn);
    const from = PLACES[now.worn];
    const nearest = metres(from, HQ.position) < metres(from, FARM.position) ? HQ : FARM;
    const to = order === undefined || !defends(order) ? null : baseOf(order);
    assert(
      to === nearest.id,
      "a-worn-squad-goes-to-the-nearest-held-base",
      `a worn squad at the ${now.worn}, a sound one at the ${now.sound}, the airport ${now.open ? "open" : "shut"}: ${worn} was sent to ${to ?? "no post"}, and ${nearest.name} is ${Math.round(metres(from, nearest.position))} m away`,
    );
  },
});
