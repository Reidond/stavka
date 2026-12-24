// Pass 1. A squad that comes later joins the assault that is under way
// (`PRODUCT.md` section 5.3): it "takes more squads as long as all of them
// together at least match the known defenders", so those already in the assault
// count, and twice the defenders are needed only to start one. Otherwise the new
// squad gathers at a base while the others fight without it. Of four squads two
// hold the headquarters and two attack the airport, and of five three attack.
// Twelve defenders are as many as the two squads, too many for the one that
// arrives alone, and more than half of the three together.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES } from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, baseOf, report, standing } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;

type Act =
  | { readonly op: "see"; readonly defenders: 0 | 2 | 12 }
  /** A squad nobody gave an order yet. */
  | { readonly op: "arrives" };

interface State {
  game: Game;
  squads: number;
  defenders: number;
}

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-join",
  maxSteps: 5,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), squads: 4, defenders: 0 }),
  choices({ state }): Choice<Act>[] {
    if (state.game.acked === null) return [choice<Act>({ op: "see", defenders: 0 })];
    return [
      ...([0, 2, 12] as const).map((defenders) =>
        choice<Act>({ op: "see", defenders }, defenders === 12 ? 3 : 1),
      ),
      ...(state.squads < 5 ? [choice<Act>({ op: "arrives" }, 4)] : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "see") state.defenders = action.defenders;
    else state.squads += 1;
    const groups = Array.from({ length: state.squads }, (_, index) => ({
      ...group(`g-${index}`, index),
      // An idle squad would be given its order again after two minutes.
      status: "moving" as const,
    }));
    const [x, y, z] = AIRPORT.position;
    const contacts = Array.from({ length: state.defenders }, (_, index) =>
      contact(`e-${index}`, "g-0", [x + index, y, z - 100]),
    );
    const says = { groups, contacts, resources: { manpower: 0 } };
    w.hosts.stavka.send(report(state.game, says));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.game.acked === null) return;
    const orders = standing(detail);
    const inIt = orders.filter((row) => attacks(row) && baseOf(row) === AIRPORT.id);
    assert(
      inIt.length === state.squads - 2,
      "a-later-squad-joins-the-assault",
      `${state.squads} squads, ${state.defenders} defenders seen now: ${inIt.map((row) => row.squad).join(", ")} attack the airport`,
    );
  },
});
