// Pass 1. What a sergeant is told of its squad is what the game reported
// (`PRODUCT.md` section 5.2): "a short list of facts", each worked out from
// the squad, its order and the enemies it can see. The general sends the only
// squad to the airport once and then changes nothing; the squad meets one or
// more enemies on the way, loses men and may be told that its order is over, and
// the airport may be out of the side's radio range, where nobody knows its owner.
// Every call of the tier must show the squad as it is now or, when it was made
// just before the last report, as it was then. The sergeants are too unsure to
// be acted on, so nothing but the general and the game changes anything.
import { assert, choice, type Choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, type Receipt, type Vector3 } from "../support/wire.ts";
import { type Contact, contact, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { askedOf, decision, grant, tierOf } from "./provider.ts";
import { sergeants } from "./scripted.ts";
import { report, standing } from "./standing.ts";

const SQUAD = "g-alpha";
const ISSUE = "https://github.com/Reidond/stavka/issues/287";
const [, AIRPORT] = OBJECTIVES;
/** 500 m east of the airport and nearer to it than to any other base. */
const POST: Vector3 = [AIRPORT.position[0] + 500, 1.2, AIRPORT.position[2]];
const east = (metres: number): Vector3 => [POST[0] + metres, 1.2, POST[2]];

/** One enemy 90 m out and one 300 m out, in range of 600 m; one 800 m out, which is not. */
const ENEMIES = {
  none: [],
  one: [{ ...contact("e-1", SQUAD, east(90)), age_seconds: 7 }],
  many: [
    { ...contact("e-far", SQUAD, east(800)), age_seconds: 1 },
    { ...contact("e-2", SQUAD, east(300)), age_seconds: 3 },
    { ...contact("e-1", SQUAD, east(90)), age_seconds: 7 },
  ],
} as const satisfies Record<string, ReadonlyArray<Contact>>;
type Enemies = keyof typeof ENEMIES;

/** What the game says of the airport, and what a sergeant is to be told of it. */
const AIRPORTS = {
  "in sight": { row: { status: "enemy" }, told: "enemy" },
  "out of sight": { row: { status: "neutral", capturable: false }, told: "unknown" },
} as const;
type Airport = keyof typeof AIRPORTS;

/** What a squad of `soldiers` with these enemies and this order is told. */
interface Scene {
  readonly enemies: Enemies;
  readonly soldiers: number;
  readonly order: string;
  readonly airport: Airport;
  /** The order was carried out, and the squad has had none since. */
  readonly finished: boolean;
}

type Act =
  | { readonly op: "start" }
  | {
      readonly op: "tick";
      readonly enemies: Enemies;
      readonly soldiers: number;
      readonly airport: Airport;
    }
  /** The game says that the squad carried its order out, or could not. */
  | { readonly op: "end"; readonly id: string; readonly how: "completed" | "failed" }
  | { readonly op: "grant" }
  | { readonly op: "decide"; readonly call: string };

interface State {
  game: Game;
  /** Orders the game was sent: it can end no other. */
  sent: string[];
  started: boolean;
  decided: number;
  now: Scene;
  /** What held before this step. */
  before: Scene;
  /** How many calls of sergeants were seen before this step. */
  asked: number;
}

const metres = (left: Vector3, right: Vector3): number =>
  Math.round(Math.hypot(left[0] - right[0], left[2] - right[2]));

const facts = ({ enemies, soldiers, order, airport }: Scene): Record<string, unknown> => {
  const inRange = ENEMIES[enemies].filter((one) => metres(one.last_known_position, POST) <= 600);
  return {
    group_id: SQUAD,
    strength_current: soldiers,
    strength_fraction: Math.round((soldiers / 6) * 100) / 100,
    status: "engaged",
    order,
    objective_status: AIRPORTS[airport].told,
    distance_to_objective_m: metres(POST, AIRPORT.position),
    contacts_in_range: inRange.length,
    strength_ratio: Math.round((soldiers / inRange.length) * 100) / 100,
    nearest_contact_m: 90,
    nearest_contact_age_s: 7,
    nearest_contact_confidence: "confirmed",
    contact_to_objective_m: metres(east(90), AIRPORT.position),
    casualties_last_2_min: 0,
    seconds_since_last_casualty: null,
    may: ["press", "hold"],
  };
};

const sorted = (row: Readonly<Record<string, unknown>>): string =>
  JSON.stringify(Object.entries(row).sort(([left], [right]) => (left < right ? -1 : 1)));

const stack = stavkaHost({
  ...GENERAL_ALWAYS_CALLS,
  GENERAL_UNDER_FIRE_SECONDS: "0",
  SERGEANT_HEARTBEAT_SECONDS: "0.1",
  SERGEANT_ROUND_SECONDS: "0",
});

const QUIET: Scene = {
  enemies: "none",
  soldiers: 6,
  order: "none",
  airport: "in sight",
  finished: false,
};

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-sergeant-told",
  maxSteps: 11,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    sent: [],
    started: false,
    decided: 0,
    now: QUIET,
    before: QUIET,
    asked: 0,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.started) return [choice<Act>({ op: "start" })];
    const quiet = choice<Act>({ op: "tick", enemies: "none", soldiers: 6, airport: "in sight" });
    if (state.game.acked === null) return [quiet];
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail?.summary.grant === null) return [choice<Act>({ op: "grant" })];
    const answers = w.calls
      .filter((call) => tierOf(call) === "general")
      .map((call) => choice<Act>({ op: "decide", call: call.id }, state.decided === 0 ? 40 : 8));
    if (state.decided === 0) return answers.length > 0 ? answers : [quiet];
    const running = detail === null ? undefined : standing(detail)[0];
    const ends =
      running !== undefined && state.sent.includes(running.command_id) && state.now.order !== "none"
        ? (["completed", "failed"] as const).map((how) =>
            choice<Act>({ op: "end", id: running.command_id, how }, how === "failed" ? 3 : 1),
          )
        : [];
    return [
      ...answers,
      ...ends,
      ...(["one", "many"] as const).flatMap((enemies) =>
        [6, 4].flatMap((soldiers) =>
          (["in sight", "out of sight"] as const).map((airport) =>
            choice<Act>({ op: "tick", enemies, soldiers, airport }),
          ),
        ),
      ),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.before = state.now;
    state.asked = w.snapshots.stavka.scripted.length;
    if (action.op === "start") {
      state.started = true;
      w.hosts.stavka.send({ as: "wait", ms: 0, provider: [sergeants("hold", 0.3)] });
      return;
    }
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "decide") {
      const first = state.decided === 0;
      state.decided += 1;
      if (first) state.now = { ...state.now, order: "attack_group" };
      const attack = { action: "attack", group_id: SQUAD, objective_id: AIRPORT.id };
      const may = { group_id: SQUAD, allowed: ["press", "hold"], leash_m: 900 };
      w.services["llm"]?.reply(action.call, first ? decision([attack], [may]) : decision([]));
      return;
    }
    const receipts: Receipt[] = [];
    if (action.op === "end") {
      const { id: command_id, how: status } = action;
      receipts.push(
        status === "failed"
          ? { command_id, status, reason: "order_timeout" }
          : { command_id, status },
      );
      state.now = { ...state.now, order: "none", finished: status === "completed" };
    } else {
      const { op: _, ...seen } = action;
      state.now = { ...state.now, ...seen };
    }
    const squad: Row = {
      ...group(SQUAD),
      position: POST,
      status: "engaged",
      strength: { current: state.now.soldiers, max: 6 },
    };
    const contacts = ENEMIES[state.now.enemies];
    const { row } = AIRPORTS[state.now.airport];
    const says = { groups: [squad], contacts, receipts };
    w.hosts.stavka.send(report(state.game, says, { [AIRPORT.id]: row }));
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(w.state.game, sent.action as Call, answer);
    w.state.sent.push(...(answered?.commands ?? []).map((command) => command.command_id));
  },
  check(w) {
    const { state } = w;
    if (state.decided === 0) return;
    const scenes = [state.now, state.before].filter((scene) => scene.enemies !== "none");
    const right = scenes.map((scene) => sorted(facts(scene)));
    const finished = scenes
      .filter((scene) => scene.finished)
      .map((scene) => sorted(facts({ ...scene, order: "attack_group" })));
    for (const call of w.snapshots.stavka.scripted.slice(state.asked)) {
      for (const told of Object.values(askedOf(call).state?.groups ?? {})) {
        const shown = sorted(told as Readonly<Record<string, unknown>>);
        if (!right.includes(shown) && finished.includes(shown)) {
          knownBug("a-finished-order-is-told-as-running", { issue: ISSUE });
        }
        assert(
          right.includes(shown),
          "a-sergeant-is-told-what-the-game-reported",
          `it was told ${shown}; so it is: ${right.join(" or ")}`,
        );
      }
    }
  },
});
