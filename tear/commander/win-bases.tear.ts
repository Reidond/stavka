// Pass 1. Which of two bases the rules take when the game counts one of them
// for the win (`PRODUCT.md` section 5.3, "Which bases win the match"): "The
// rule commander counts such a target as 400 m nearer than it is: of two
// targets about equally far and defended it attacks the control point, and a
// clearly nearer base still goes first." The Commander learns the flag only
// from an addon it asked, so a direct-squad tick reply asks for it
// (`report_hq_facts`). Each report is of two squads the Commander never saw,
// with the airport and the farm both open and nobody known in either, and no
// manpower to raise a third.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { full, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, type Base, baseOf, standing } from "./standing.ts";

const [, AIRPORT, FARM] = OBJECTIVES;
type Target = typeof AIRPORT.id | typeof FARM.id;

/** As much nearer as the rules count a base that wins. */
const PREFERENCE_METRES = 400;
/** A difference smaller than this is no difference a test should decide. */
const CLEAR_METRES = 50;

/**
 * Where the two squads stand, on the line between the two bases: at its middle, and where the
 * farther base is 300 m and 700 m farther than the nearer.
 */
const PLACES = {
  "700 m nearer the airport": [1228, 1.2, 2900],
  "300 m nearer the airport": [1428, 1.2, 2900],
  "as near to both": [1578, 1.2, 2900],
  "300 m nearer the farm": [1728, 1.2, 2900],
  "700 m nearer the farm": [1928, 1.2, 2900],
} as const satisfies Record<string, Vector3>;
type Place = keyof typeof PLACES;

interface Act {
  readonly at: Place;
  /** The base that says `control_point: true`; `unsaid`: an addon that says the key of none. */
  readonly counts: Target | "neither" | "unsaid";
}

interface State {
  game: Game;
  born: number;
  now: Act | null;
  squads: string[];
  /** What the last tick reply asked the addon for. */
  asked: unknown;
}

const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);
const positionOf = (id: Base): Vector3 => OBJECTIVES.find((base) => base.id === id)!.position;

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-win-bases",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), born: 0, now: null, squads: [], asked: undefined }),
  choices: (): Choice<Act>[] =>
    (Object.keys(PLACES) as Place[]).flatMap((at) =>
      ([AIRPORT.id, FARM.id, "neither", "unsaid"] as const).map((counts) =>
        // A base that counts is the case this is about.
        choice<Act>({ at, counts }, counts === "neither" || counts === "unsaid" ? 1 : 3),
      ),
    ),
  act(w, action) {
    const { state } = w;
    state.now = action;
    const groups = [0, 1].map((index): Row => {
      const [x, y, z] = PLACES[action.at];
      return { ...group(`g-${state.born + index}`), position: [x, y, z + index], status: "moving" };
    });
    state.born += groups.length;
    state.squads = groups.map(({ id }) => id);
    const call = full(state.game, {
      groups,
      contacts: [],
      resources: { manpower: 0 },
    }) as Extract<Call, { as: "game" }>;
    const objectives = OBJECTIVES.map((base) => {
      const open = base.id === AIRPORT.id || base.id === FARM.id;
      return {
        ...base,
        ...(open ? { status: "enemy", capture_progress: 0, capturable: true } : {}),
        ...(action.counts === "unsaid" ? {} : { control_point: base.id === action.counts }),
      };
    });
    const snapshot = { ...(call.body["snapshot"] as Record<string, unknown>), objectives };
    w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    if (acknowledged(w.state.game, sent.action as Call, answer) === null) return;
    w.state.asked = (answer.body as { config_updates?: unknown } | null)?.config_updates;
  },
  check(w) {
    const { now, squads, asked } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || now === null) return;
    assert(
      (asked as { report_hq_facts?: unknown } | undefined)?.report_hq_facts === true,
      "a-direct-squad-reply-asks-which-bases-win",
      JSON.stringify(asked),
    );
    const from = PLACES[now.at];
    const cost = (id: Target) =>
      metres(from, positionOf(id)) - (now.counts === id ? PREFERENCE_METRES : 0);
    const apart = cost(AIRPORT.id) - cost(FARM.id);
    if (Math.abs(apart) < CLEAR_METRES) return;
    const first: Target = apart < 0 ? AIRPORT.id : FARM.id;
    const attacked = standing(detail)
      .filter((row) => squads.includes(row.squad))
      .filter(attacks)
      .map(baseOf);
    assert(
      attacked.length > 0 && attacked.every((id) => id === first),
      "of-two-bases-about-as-near-the-one-that-wins-first",
      `two squads ${now.at}, counting for the win: ${now.counts}; attacked ${attacked.join(", ") || "no base"}, not ${first}`,
    );
  },
});
