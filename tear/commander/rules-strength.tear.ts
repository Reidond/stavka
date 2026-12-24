// Pass 1. "The rules fight by strength" (`PRODUCT.md` section 5.3): no squad
// at or below half strength goes into an assault, a defended base is attacked
// only by twice the defenders ever seen there, what is held keeps a garrison,
// and one squad at a time is raised, only from what the reserve leaves and
// where no enemy is within 300 m, unless every squad is that weak (`last-base`).
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { contact, full, type Ordered, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";

const [HQ, AIRPORT] = OBJECTIVES;
type Act =
  /** Squads the Commander never saw, `weak` of them at half strength, and what they see. */
  | {
      readonly op: "report";
      readonly squads: number;
      readonly weak: number;
      readonly defenders: number;
      readonly atHome: boolean;
      readonly manpower: number;
    }
  /** The same report again. */
  | { readonly op: "again" };

interface State {
  game: Game;
  squads: Row[];
  born: number;
  /** The most defenders seen at once at the airport; a trial is shorter than the ten minutes they are remembered. */
  defenders: number;
  /** Of those, the ones in sight now. */
  inSight: number;
  atHome: boolean;
  manpower: number;
  /** Commands shown before this step. */
  judged: string[];
}

const near = (position: Vector3, count: number, name: string) =>
  Array.from({ length: count }, (_, index) =>
    contact(`${name}-${index}`, "g-0", [position[0] - 100 - index, position[1], position[2]]),
  );

const arrive = (state: State, action: Extract<Act, { op: "report" }>): void => {
  state.squads = Array.from({ length: action.squads }, (_, index) => ({
    ...group(`g-${state.born + index}`),
    // On the march 240 m from the headquarters: nobody stands in the way of a reinforcement.
    position: [1400 + index * 10, 1.2, 3282] as const,
    status: "moving" as const,
    strength: { current: index < action.weak ? 3 : 6, max: 6 },
  }));
  state.born += action.squads;
  state.inSight = action.defenders;
  state.defenders = Math.max(state.defenders, action.defenders);
  state.atHome = action.atHome;
  state.manpower = action.manpower;
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-rules-strength",
  maxSteps: 7,
  hosts: { stavka: stack },
  state: () => ({
    game: newGame(),
    squads: [],
    born: 0,
    defenders: 0,
    inSight: 0,
    atHome: false,
    manpower: 48,
    judged: [],
  }),
  choices(w): Choice<Act>[] {
    const out = [2, 4].flatMap((squads) =>
      [0, 1, 2].flatMap((weak) =>
        [0, 3, 7].flatMap((defenders) =>
          [false, true].flatMap((atHome) =>
            [48, 18, 17].map((manpower) =>
              // Two sound squads and a base they can take tempt the rules to leave home empty;
              // two squads that attack seven defenders are more than they are, and too few.
              choice<Act>(
                { op: "report", squads, weak, defenders, atHome, manpower },
                (weak === 0 ? 2 : 1) * (defenders === 7 ? 1 : 2) * (atHome ? 1 : 2),
              ),
            ),
          ),
        ),
      ),
    );
    return w.state.game.acked === null ? out : [...out, choice<Act>({ op: "again" }, 80)];
  },
  act(w, action) {
    const { state } = w;
    const shown = w.snapshots.stavka.detail as Detail | null;
    state.judged = (shown === null ? [] : ordered(shown)).map((row) => row.command_id);
    if (action.op === "report") arrive(state, action);
    const contacts = [
      ...near(AIRPORT.position, state.inSight, "e-airport"),
      ...near(HQ.position, state.atHome ? 1 : 0, "e-home"),
    ];
    const resources = { manpower: state.manpower };
    w.hosts.stavka.send(full(state.game, { groups: state.squads, contacts, resources }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.squads.length === 0) return;
    const rows = ordered(detail);
    const strength = (row: Ordered): number =>
      state.squads.find((squad) => squad.id === row.order.group_id)?.strength.current ?? 0;
    const mine = rows.filter((row) => strength(row) > 0);
    const assault = mine.filter((row) => row.order.command.type === "attack_group");
    const soldiers = assault.reduce((sum, row) => sum + strength(row), 0);
    assert(
      assault.every((row) => strength(row) > 3) &&
        (assault.length === 0 || soldiers >= 2 * state.defenders),
      "an-assault-is-strong-enough",
      `${assault.length} squad(s) with ${assault.map(strength).join(" + ")} soldiers attack an airport where ${state.defenders} defenders were seen`,
    );
    assert(
      mine.some((row) => row.order.command.type === "defend_group"),
      "what-is-held-keeps-a-garrison",
      `none of ${state.squads.length} squads defends the headquarters`,
    );
    const raised = rows.filter((row) => row.order.command.type === "spawn_group");
    const now = raised.filter((row) => !state.judged.includes(row.command_id));
    const fit = state.squads.some((squad) => squad.strength.current > 3);
    assert(
      raised.length <= 1 && (now.length === 0 || (!(state.atHome && fit) && state.manpower >= 18)),
      "a-reinforcement-is-safe-and-paid-for",
      `${raised.length} squad(s) are being raised, ${now.map((row) => sequence(row.command_id)).join(", ")} of them now, with ${state.manpower} manpower and ${state.atHome ? "an" : "no"} enemy near the headquarters, ${fit ? "a" : "no"} squad above half strength`,
    );
  },
});
