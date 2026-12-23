// Pass 1. Who is called home (`PRODUCT.md` section 5.3, "The rules fight by
// strength"): with a known enemy within 300 m of the headquarters and nobody
// on it, the only squad leaves its attack and defends it, unless it is in
// contact with another enemy or farther away than 1,000 m; then it goes on
// attacking. The one that threatens home keeps nobody away from it.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact, full } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, baseOf, defends, standing } from "./standing.ts";

const [HQ] = OBJECTIVES;

interface Act {
  /** 350 m, 600 m or 1,300 m from the headquarters; the first sees the enemy there itself. */
  readonly squad: "beside" | "near" | "far";
  /** An enemy 200 m from the squad, on the side away from every base. */
  readonly fights: boolean;
  /** An enemy 100 m from the headquarters, on the side of the squad. */
  readonly threat: boolean;
}

interface State {
  game: Game;
  now: Act;
  /** The squad was attacking when this step began. */
  attacking: boolean;
}

const SQUAD = "g-only";
const east = (metres: number): Vector3 => [HQ.position[0] + metres, 1.2, HQ.position[2]];
const METRES = { beside: 350, near: 600, far: 1300 } as const;

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

const orderOf = (detail: Detail | null) =>
  detail === null ? undefined : standing(detail).find((row) => row.squad === SQUAD);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-called-home",
  maxSteps: 6,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    now: { squad: "near", fights: false, threat: false },
    attacking: false,
  }),
  choices(w): Choice<Act>[] {
    const order = orderOf(w.snapshots.stavka.detail as Detail | null);
    // Only an attack under way is called off.
    const threats = order !== undefined && attacks(order) ? [true] : [false];
    return (["beside", "near", "far"] as const).flatMap((squad) =>
      [false, true].flatMap((fights) =>
        threats.map((threat) => choice<Act>({ squad, fights, threat })),
      ),
    );
  },
  act(w, action) {
    const { state } = w;
    const before = orderOf(w.snapshots.stavka.detail as Detail | null);
    state.now = action;
    state.attacking = before !== undefined && attacks(before);
    const at = METRES[action.squad];
    const contacts = [
      ...(action.fights ? [contact("e-far", SQUAD, east(at + 200))] : []),
      ...(action.threat ? [contact("e-home", SQUAD, east(100))] : []),
    ];
    const squad = { ...group(SQUAD), position: east(at), status: "moving" as const };
    const resources = { manpower: 0 };
    w.hosts.stavka.send(full(state.game, { groups: [squad], contacts, resources }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { now, attacking } = w.state;
    const order = orderOf(w.snapshots.stavka.detail as Detail | null);
    if (!attacking || order === undefined) return;
    const free = now.squad !== "far" && !now.fights;
    const home = defends(order) && baseOf(order) === HQ.id;
    assert(
      now.threat && free ? home : attacks(order),
      "a-squad-is-called-home-when-it-can-come",
      `the squad is ${METRES[now.squad]} m away, ${now.fights ? "in contact with another enemy" : "free"}, and home is ${now.threat ? "" : "not "}threatened; its order is ${order.order.command.type} at ${String(baseOf(order))}`,
    );
  },
});
