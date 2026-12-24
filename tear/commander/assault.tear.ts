// Pass 1. When an assault is given up (`PRODUCT.md` section 5.3, "The rules
// fight by strength"): the rule commander "withdraws the whole assault when
// its squads are outnumbered by the known defenders", withdraws a squad that
// falls to half strength, and remembers the most defenders it saw for ten
// minutes after they are out of sight, which is longer than a trial. "While no
// capture is running": the squads that are taking the base stay in it, the
// worn ones too.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES } from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, report, standing } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;
const SQUADS = ["g-1", "g-2", "g-3"] as const;

type Act =
  /** What the squads see at the airport now, and whether they are taking it. */
  | { readonly op: "see"; readonly defenders: number; readonly capture: boolean }
  /** One squad falls to half strength; `null`: all are at full strength again. */
  | { readonly op: "hurt"; readonly squad: (typeof SQUADS)[number] | null };

interface State {
  game: Game;
  inSight: number;
  most: number;
  hurt: string[];
  capture: boolean;
  /** The squads in the assault before this step. */
  before: string[];
}

/** The squads that attack the airport now. */
const assaultOf = (detail: Detail | null): string[] =>
  detail === null
    ? []
    : standing(detail)
        .filter(attacks)
        .map((row) => row.squad);

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-assault",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    inSight: 0,
    most: 0,
    hurt: [],
    capture: false,
    before: [],
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "see", defenders: 0, capture: false }, 3),
    choice<Act>({ op: "see", defenders: 4, capture: false }, 2),
    choice<Act>({ op: "see", defenders: 14, capture: false }),
    ...(assaultOf(w.snapshots.stavka.detail as Detail | null).length === 0
      ? []
      : [choice<Act>({ op: "see", defenders: 14, capture: true }, 3)]),
    ...SQUADS.filter((squad) => !w.state.hurt.includes(squad)).map((squad) =>
      choice<Act>({ op: "hurt", squad }),
    ),
    ...(w.state.hurt.length > 0 ? [choice<Act>({ op: "hurt", squad: null }, 2)] : []),
  ],
  act(w, action) {
    const { state } = w;
    state.before = assaultOf(w.snapshots.stavka.detail as Detail | null);
    if (action.op === "see") {
      state.inSight = action.defenders;
      state.capture = action.capture;
    } else if (action.squad === null) state.hurt = [];
    else state.hurt.push(action.squad);
    state.most = Math.max(state.most, state.inSight);
    const [x, y, z] = AIRPORT.position;
    // A base is taken by who stands in it; until then they are on the way.
    const metres = state.capture ? 20 : 400;
    const groups = SQUADS.map((id, index) => ({
      ...group(id),
      position: [x + metres + index * 10, y, z] as const,
      status: "moving" as const,
      strength: { current: state.hurt.includes(id) ? 3 : 6, max: 6 },
    }));
    const contacts = Array.from({ length: state.inSight }, (_, index) =>
      contact(`e-${index}`, SQUADS[0], [x - index, y, z]),
    );
    const says = { groups, contacts, resources: { manpower: 0 } };
    const airport = state.capture ? { capture_progress: 0.4 } : {};
    w.hosts.stavka.send(report(state.game, says, { [AIRPORT.id]: airport }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    const assault = standing(detail).filter(attacks);
    const weak = assault.filter((row) => state.hurt.includes(row.squad));
    assert(
      state.capture || weak.length === 0,
      "a-squad-at-half-strength-leaves-the-assault",
      `${weak.map((row) => row.squad).join(", ")} attack(s) at half strength`,
    );
    const left = state.before.filter((squad) => !assault.some((row) => row.squad === squad));
    assert(
      !state.capture || left.length === 0,
      "squads-that-are-taking-a-base-stay-in-it",
      `${left.join(", ")} left the airport while its capture ran`,
    );
    assert(
      state.capture || assault.length === 0 || assault.length * 6 >= state.most,
      "an-outnumbered-assault-is-given-up",
      `${assault.length * 6} soldiers attack an airport where ${state.most} defenders were seen, ${state.inSight} of them in sight`,
    );
    if (state.most > 0 || state.hurt.length > 0) return;
    assert(
      assault.length > 0,
      "an-airport-nobody-defends-is-attacked",
      `${SQUADS.length} sound squads leave an empty airport alone`,
    );
  },
});
