// Pass 1. A garrison gives its squads back (`PRODUCT.md` section 5.3, "Orders
// are stable": "a garrison above the doctrine's share returns its newest
// defenders to the attack"). While no base can be taken every squad holds the
// headquarters; once one can be taken, those above the share attack it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, OBJECTIVES, sequence } from "../support/wire.ts";
import { contact, full, type Ordered, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame, squads } from "./game.ts";

const [HQ, AIRPORT] = OBJECTIVES;

/** The game tells whether the airport can be taken now, and whether an enemy stands near home. */
interface Act {
  readonly open: boolean;
  readonly threat: boolean;
}

interface State {
  game: Game;
  squads: Row[];
  now: Act;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

/** The newest order shown for each squad. */
const standing = (detail: Detail): ReadonlyArray<Ordered> => {
  const newest = new Map<string, Ordered>();
  for (const row of ordered(detail)) {
    const squad = row.order.group_id;
    if (squad === null) continue;
    const other = newest.get(squad);
    if (other === undefined || sequence(other.command_id) < sequence(row.command_id)) {
      newest.set(squad, row);
    }
  }
  return [...newest.values()];
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-garrison",
  maxSteps: 5,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    // Four squads: a balanced garrison is two of them at most.
    squads: squads("g-1", "g-2", "g-3", "g-4").map((squad) => ({ ...squad, status: "defending" })),
    now: { open: false, threat: false },
  }),
  choices: (): Choice<Act>[] => [
    choice<Act>({ open: false, threat: false }, 2),
    choice<Act>({ open: true, threat: false }, 2),
    choice<Act>({ open: true, threat: true }),
  ],
  act(w, action) {
    const { state } = w;
    state.now = action;
    const enemy = [HQ.position[0] - 100, HQ.position[1], HQ.position[2]] as const;
    const call = full(state.game, {
      groups: state.squads,
      contacts: action.threat ? [contact("e-home", "g-1", enemy)] : [],
      // Too little to raise a squad with.
      resources: { manpower: 0 },
    }) as Extract<Call, { as: "game" }>;
    const snapshot = call.body["snapshot"] as Record<string, unknown>;
    const objectives = OBJECTIVES.map((base) =>
      base.id === AIRPORT.id ? { ...base, capturable: action.open } : base,
    );
    w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot: { ...snapshot, objectives } } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, squads: all } = w.state;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || w.state.game.acked === null) return;
    const orders = standing(detail);
    const home = orders.filter((row) => row.order.command.type === "defend_group").length;
    const away = orders.filter((row) => row.order.command.type === "attack_group").length;
    assert(
      home >= 1,
      "home-is-never-left-empty",
      `${away} of ${all.length} squads attack and none holds the headquarters`,
    );
    if (!now.open || now.threat) return;
    assert(
      home <= all.length / 2 && away === all.length - home,
      "a-garrison-gives-its-squads-back",
      `the airport can be taken and nobody threatens home; ${home} of ${all.length} squads hold the headquarters and ${away} attack`,
    );
  },
});
