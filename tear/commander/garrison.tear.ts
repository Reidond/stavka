// Pass 1. Orders follow the bases (`PRODUCT.md` section 5.3, "Orders are
// stable"): a squad keeps its order while that still has a point, so none
// attacks a base the faction holds or defends one it lost; and "a garrison
// above the doctrine's share returns its newest defenders to the attack" as
// soon as there is a base to take, unless an enemy is near their own. Squads at
// half strength cannot attack: those that come home take the place of sound
// ones, which go.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES } from "../support/wire.ts";
import { contact, type Ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";
import { attacks, type Bases, baseOf, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const ISSUE = "https://github.com/Reidond/stavka/issues/319";

/** What the game says of the airport, and whether an enemy stands near the headquarters. */
interface Act {
  readonly airport: "out of reach" | "to take" | "ours";
  readonly threat: boolean;
  /** The squads that attack have lost half their men. */
  readonly losses: boolean;
}

interface State {
  game: Game;
  squads: Row[];
  /** Those at half strength. */
  weak: string[];
  now: Act;
  /** The orders to hold the headquarters there were before this step, and the step each came in. */
  holds: { readonly squad: string; readonly id: string; readonly since: number }[];
}

const holdsHome = (row: Ordered): boolean => defends(row) && baseOf(row) === HQ.id;

const SAYS: Readonly<Record<Act["airport"], Bases>> = {
  "out of reach": { [AIRPORT.id]: { status: "enemy", capturable: false } },
  "to take": { [AIRPORT.id]: { status: "enemy", capturable: true } },
  ours: { [AIRPORT.id]: { status: "friendly" } },
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-garrison",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    // Four squads: a balanced garrison is two of them.
    squads: squads("g-1", "g-2", "g-3", "g-4").map((squad) => ({ ...squad, status: "moving" })),
    weak: [],
    now: { airport: "out of reach", threat: false, losses: false },
    holds: [],
  }),
  choices(w): Choice<Act>[] {
    const detail = w.snapshots.stavka.detail as Detail | null;
    const attacked = detail !== null && standing(detail).some(attacks);
    return [
      choice<Act>({ airport: "out of reach", threat: false, losses: false }, 2),
      choice<Act>({ airport: "to take", threat: false, losses: false }, 3),
      choice<Act>({ airport: "to take", threat: true, losses: false }),
      choice<Act>({ airport: "ours", threat: false, losses: false }, 2),
      ...(attacked && w.state.weak.length === 0
        ? [choice<Act>({ airport: "to take", threat: false, losses: true })]
        : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.now = action;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const before = detail === null ? [] : standing(detail);
    if (action.losses) state.weak = before.filter(attacks).map((row) => row.squad);
    state.holds = before.filter(holdsHome).map((row) => ({
      squad: row.squad,
      id: row.command_id,
      since: state.holds.find((hold) => hold.id === row.command_id)?.since ?? w.step,
    }));
    const enemy = [HQ.position[0] - 100, HQ.position[1], HQ.position[2]] as const;
    const says = {
      groups: state.squads.map((squad) =>
        state.weak.includes(squad.id) ? { ...squad, strength: { current: 3, max: 6 } } : squad,
      ),
      contacts: action.threat ? [contact("e-home", "g-1", enemy)] : [],
      // Too little to raise a squad with.
      resources: { manpower: 0 },
    };
    w.hosts.stavka.send(report(state.game, says, SAYS[action.airport]));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, squads: all, weak, game, holds } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || game.acked === null) return;
    const orders = standing(detail);
    const held = now.airport === "ours" ? [HQ.id, AIRPORT.id] : [HQ.id];
    const pointless = orders.filter((row) => {
      const base = baseOf(row);
      const ours = (held as ReadonlyArray<unknown>).includes(base);
      return attacks(row) ? ours || now.airport === "out of reach" : !ours;
    });
    assert(
      orders.length === all.length && pointless.length === 0,
      "every-order-has-a-point",
      `the airport is ${now.airport}; ${pointless.map((row) => `${row.squad} has ${row.order.command.type} at ${String(baseOf(row))}`).join(", ") || `${orders.length} of ${all.length} squads have an order`}`,
    );
    const home = orders.filter(holdsHome).map((row) => row.squad);
    assert(home.length >= 1, "home-is-never-left-empty", "no squad holds the headquarters");
    if (now.airport !== "to take") return;
    const left = holds.filter(({ squad }) =>
      orders.some((row) => row.squad === squad && attacks(row)),
    );
    if (now.threat) {
      assert(
        left.length === 0,
        "nobody-leaves-a-base-with-an-enemy-near",
        `an enemy is near the headquarters, and ${left.map(({ squad }) => squad).join(", ")} left it to attack`,
      );
      return;
    }
    // The weak come home first; the sound go at the next look.
    if (now.losses) return;
    const stayed = holds.filter(
      ({ squad, id }) => !weak.includes(squad) && orders.some((row) => row.command_id === id),
    );
    assert(
      stayed.every((old) => left.every((one) => one.since >= old.since)),
      "the-newest-defenders-go",
      `${left.map(({ squad, since }) => `${squad} (step ${since})`).join(", ")} left the headquarters and ${stayed.map(({ squad, since }) => `${squad} (step ${since})`).join(", ")} stayed`,
    );
    const enough = home.length <= all.length / 2 || home.every((squad) => weak.includes(squad));
    if (!enough && home.some((squad) => weak.includes(squad))) {
      knownBug("sound-squads-stay-home-with-weak-ones", { issue: ISSUE });
    }
    assert(
      enough,
      "a-garrison-gives-its-squads-back",
      `the airport can be taken and nobody threatens home, and ${home.join(", ")} hold the headquarters, ${weak.join(", ") || "none"} of them at half strength`,
    );
  },
});
