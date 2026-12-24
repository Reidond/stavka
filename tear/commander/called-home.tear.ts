// Pass 1. Who is called home (`PRODUCT.md` section 5.3, "The rules fight by
// strength"): with a known enemy within 300 m of the headquarters and nobody
// on it, the only squad leaves its attack and defends it, unless it is in
// contact with another enemy or farther away than 1,000 m; then it goes on
// attacking. The one that threatens home keeps nobody away from it. An enemy
// in the headquarters that no squad sees makes it `contested`, which is the
// same call (issue 426).
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Vector3 } from "../support/wire.ts";
import { contact } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { attacks, baseOf, defends, report, standing } from "./standing.ts";

const [HQ] = OBJECTIVES;

interface Act {
  /** 350 m, 600 m or 1,300 m from the headquarters; the first sees the enemy there itself. */
  readonly squad: "beside" | "near" | "far";
  /** An enemy 200 m from the squad, on the side away from every base. */
  readonly fights: boolean;
  /** An enemy a squad sees 100 m from the headquarters, on the side of the squad, or one in it nobody sees. */
  readonly threat: "none" | "seen" | "unseen";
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
    now: { squad: "near", fights: false, threat: "none" },
    attacking: false,
  }),
  choices(w): Choice<Act>[] {
    const order = orderOf(w.snapshots.stavka.detail as Detail | null);
    // Only an attack under way is called off.
    const threats =
      order !== undefined && attacks(order) ? (["seen", "unseen"] as const) : (["none"] as const);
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
      ...(action.threat === "seen" ? [contact("e-home", SQUAD, east(100))] : []),
    ];
    const squad = { ...group(SQUAD), position: east(at), status: "moving" as const };
    const resources = { manpower: 0 };
    const bases =
      action.threat === "unseen"
        ? { [HQ.id]: { status: "contested", capturable: undefined } as const }
        : {};
    w.hosts.stavka.send(report(state.game, { groups: [squad], contacts, resources }, bases));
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
      now.threat !== "none" && free ? home : attacks(order),
      "a-squad-is-called-home-when-it-can-come",
      `the squad is ${METRES[now.squad]} m away, ${now.fights ? "in contact with another enemy" : "free"}, and the enemy at home is ${now.threat}; its order is ${order.order.command.type} at ${String(baseOf(order))}`,
    );
  },
});
