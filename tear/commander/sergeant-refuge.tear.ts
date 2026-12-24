// Pass 1. "Fall back" leads to ground the side holds (`PRODUCT.md` section
// 5.3), and there is no such order without any. The general sends the only
// squad against the airport; the squad meets the enemy 180 m short of it and
// its sergeant answers "fall back" whenever it is offered that. The
// headquarters, the side's only base, is quiet, under attack (`contested`, and
// still the side's: the game says `capturable` only of a base the side does not
// hold) or lost, for the whole trial.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { ASKED_MS, casualty, contact, ordered } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { grant } from "./provider.ts";
import { script } from "./scripted.ts";
import { type Bases, report } from "./standing.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const SQUAD = "g-alpha";
const HOMES = {
  quiet: {},
  "under attack": { status: "contested" },
  lost: { status: "enemy", capturable: true, capture_progress: 0 },
} as const satisfies Record<string, Bases[typeof HQ.id]>;
type Home = keyof typeof HOMES;

type Act =
  /** The provider's answers and the headquarters, for the whole trial. */
  | { readonly op: "start"; readonly home: Home }
  | { readonly op: "report"; readonly enemy: boolean }
  | { readonly op: "grant" };

interface State {
  game: Game;
  home: Home | null;
  granted: boolean;
  /** Reports with the enemy in sight since the grant. */
  fought: number;
  /** Commands the game received and has not accepted yet. */
  unaccepted: string[];
}

const [x, y, z] = AIRPORT.position;
const PLACE: Vector3 = [x - 180, y, z];
const ENEMY = contact("e-1", SQUAD, [x - 80, y, z]);

const ATTACK = {
  intent: "Take the airport.",
  orders: [
    { action: "attack", group_id: SQUAD, objective_id: AIRPORT.id, intent: "Take the airport." },
  ],
  standing_orders: [],
};

const stack = stavkaHost({ SERGEANT_ROUND_SECONDS: "0", SERGEANT_HEARTBEAT_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-refuge",
  maxSteps: 8,
  hosts: { stavka: stack },
  state: () => ({ game: newGame(), home: null, granted: false, fought: 0, unaccepted: [] }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (state.home === null) {
      return (Object.keys(HOMES) as Home[]).map((home) => choice<Act>({ op: "start", home }));
    }
    const quiet = choice<Act>({ op: "report", enemy: false });
    if (state.game.acked === null) return [quiet];
    if (!state.granted) return [quiet, choice<Act>({ op: "grant" }, 4)];
    return [quiet, choice<Act>({ op: "report", enemy: true }, 4)];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "start") {
      state.home = action.home;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: script(ATTACK, "fall_back") });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    const fights = state.granted && action.enemy;
    if (fights) state.fought += 1;
    const receipts: Receipt[] = state.unaccepted.map((id) => ({
      command_id: id,
      status: "accepted",
    }));
    state.unaccepted = [];
    const squad = { ...group(SQUAD), position: PLACE, status: "engaged" as const };
    const says = {
      groups: [squad],
      contacts: action.enemy ? [ENEMY] : [],
      events: fights ? [casualty(`ev-${state.game.next}`, SQUAD, PLACE)] : [],
      resources: { manpower: 0 },
      receipts,
    };
    w.hosts.stavka.send(report(state.game, says, { [HQ.id]: HOMES[state.home ?? "quiet"] }));
    if (fights) w.hosts.stavka.send({ as: "wait", ms: ASKED_MS });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(w.state.game, sent.action as Call, answer);
    for (const command of answered?.commands ?? []) w.state.unaccepted.push(command.command_id);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null || state.home === null) return;
    // Nobody but a sergeant moves a squad here.
    const withdrawn = ordered(detail)
      .filter((row) => row.order.command.type === "move_group")
      .map((row) => JSON.stringify(row.order.command.params["destination"]));
    assert(
      withdrawn.every((to) => state.home !== "lost" && to === JSON.stringify(HQ.position)),
      "a-squad-falls-back-to-ground-its-side-holds",
      `with the headquarters ${state.home} the squad withdraws to ${withdrawn.join(", ")}`,
    );
    // Its sergeant is asked after the first report of the enemy; the order leaves with the next.
    assert(
      state.home === "lost" || state.fought < 3 || withdrawn.length > 0,
      "a-squad-falls-back-when-it-can",
      `after ${state.fought} reports of the enemy, with the headquarters ${state.home}, it was not withdrawn`,
    );
  },
});
