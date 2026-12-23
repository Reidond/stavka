// Pass 1. Orders follow the bases (`PRODUCT.md` section 5.3, "Orders are
// stable"): a squad keeps its order while that still has a point, so none
// attacks a base the faction holds or defends one it lost; and "a garrison
// above the doctrine's share returns its newest defenders to the attack" as
// soon as there is a base to take.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES } from "../support/wire.ts";
import { contact, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";
import { attacks, type Bases, baseOf, defends, report, standing } from "./standing.ts";

const [HQ, AIRPORT] = OBJECTIVES;

/** What the game says of the airport, and whether an enemy stands near the headquarters. */
interface Act {
  readonly airport: "out of reach" | "to take" | "ours";
  readonly threat: boolean;
}

interface State {
  game: Game;
  squads: Row[];
  now: Act;
}

const SAYS: Readonly<Record<Act["airport"], Bases>> = {
  "out of reach": { [AIRPORT.id]: { status: "enemy", capturable: false } },
  "to take": { [AIRPORT.id]: { status: "enemy", capturable: true } },
  ours: { [AIRPORT.id]: { status: "friendly" } },
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-garrison",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    // Four squads: a balanced garrison is two of them.
    squads: squads("g-1", "g-2", "g-3", "g-4").map((squad) => ({ ...squad, status: "moving" })),
    now: { airport: "out of reach", threat: false },
  }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ airport: "out of reach", threat: false }, 2),
    choice<Act>({ airport: "to take", threat: false }, 3),
    choice<Act>({ airport: "to take", threat: true }),
    choice<Act>({ airport: "ours", threat: false }, 2),
  ],
  act(w, action) {
    const { state } = w;
    state.now = action;
    const enemy = [HQ.position[0] - 100, HQ.position[1], HQ.position[2]] as const;
    const says = {
      groups: state.squads,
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
    const { now, squads: all, game } = w.state;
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
    const home = orders.filter((row) => defends(row) && baseOf(row) === HQ.id).length;
    assert(home >= 1, "home-is-never-left-empty", "no squad holds the headquarters");
    if (now.airport !== "to take" || now.threat) return;
    assert(
      home <= all.length / 2,
      "a-garrison-gives-its-squads-back",
      `the airport can be taken and nobody threatens home, and ${home} of ${all.length} squads hold the headquarters`,
    );
  },
});
