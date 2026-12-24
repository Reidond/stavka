// Pass 1. The situation the general is given says what the game reported
// (`PRODUCT.md` section 5.2), in the words its instructions explain: where the
// bases and squads are, how strong a squad is, how near its enemy, who stands
// at a base, what it costs to raise a squad and how many would be accepted.
// The game reports one of a few situations, the expected document is worked
// out here from that report alone, and the general answers without an order.
// Of a base not held the document has the most defenders ever seen at once,
// remembered for longer than a trial; of a held one, the enemies near it now.
// A base the game counts for the win is marked, and the instructions say what
// the mark means (`PRODUCT.md` section 5.3, "Which bases win the match").
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { type Detail, group, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { contact, full, ordered, type Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { grant, tierOf } from "./provider.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const RESERVE = 12;
const COST = 6;

/** Enemies by the place they are seen at: two within 300 m of the base there, one within 600 m. */
const beside = (at: Vector3, name: string) =>
  [100, 220, 450].map((metres, index) =>
    contact(`e-${name}-${index}`, "g-alpha", [at[0] - metres, at[1], at[2]]),
  );
const SEEN = {
  nobody: [],
  airport: beside(AIRPORT.position, "airport"),
  home: beside(HQ.position, "home").slice(1),
} as const;
type Seen = keyof typeof SEEN;

const SUPPLIES = {
  plenty: { manpower: 26, max_active_units: 12, reinforcement_cooldown_seconds: 0 },
  full: { manpower: 26, max_active_units: 4, reinforcement_cooldown_seconds: 0 },
  waiting: { manpower: 26, max_active_units: 12, reinforcement_cooldown_seconds: 40 },
  poor: { manpower: 17, max_active_units: 12, reinforcement_cooldown_seconds: 0 },
} as const;
type Supply = keyof typeof SUPPLIES;

const COUNTS = [AIRPORT.id, HQ.id, "unsaid"] as const;
type Counts = (typeof COUNTS)[number];

type Act =
  | {
      readonly op: "tick";
      readonly seen: Seen;
      readonly supply: Supply;
      /** g-alpha has lost two of its six. */
      readonly hurt: boolean;
      /** The base that says `control_point: true`; `unsaid`: the addon says the key of none. */
      readonly counts: Counts;
    }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  now: {
    readonly seen: Seen;
    readonly supply: Supply;
    readonly hurt: boolean;
    readonly counts: Counts;
  };
  /** The most defenders seen at once at the airport. */
  defenders: number;
  /** The newest call of the general before this step. */
  top: number;
}

const squads = (hurt: boolean): Row[] => [
  {
    ...group("g-alpha"),
    position: [700.4, 40.5, 2895.5],
    status: "engaged",
    strength: { current: hurt ? 4 : 6, max: 6 },
  },
  { ...group("g-bravo"), status: "defending" },
  // The game is still raising this one.
  { ...group("g-forming", 3), status: "initializing", strength: { current: 0, max: 0 } },
];

const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);
const flat = (at: Vector3) => [Math.round(at[0]), Math.round(at[2])];

/** What this test reads of the general's document. */
interface Document {
  readonly mission: { readonly map: string; readonly doctrine: string };
  readonly resources: Readonly<Record<string, unknown>>;
  readonly objectives: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly groups: ReadonlyArray<Readonly<Record<string, unknown>>>;
  readonly contacts: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

const expected = ({ now, defenders }: State, spawning: number) => {
  const enemies = SEEN[now.seen].map((enemy) => enemy.last_known_position);
  const supply = SUPPLIES[now.supply];
  const rows = squads(now.hurt);
  const within = (places: ReadonlyArray<Vector3>, at: Vector3, range: number) =>
    places.filter((place) => metres(place, at) <= range).length;
  const affordable = Math.min(
    Math.floor((supply.manpower - RESERVE) / COST),
    supply.max_active_units - rows.length,
  );
  return {
    mission: { map: "Arland", doctrine: "balanced" },
    resources: {
      manpower: supply.manpower,
      spawn_cost: COST,
      reserve: RESERVE,
      reinforcements_left:
        supply.reinforcement_cooldown_seconds > 0 ? 0 : Math.max(0, affordable - spawning),
      squads_on_the_way: spawning,
      groups: rows.length,
      group_cap: supply.max_active_units,
      reinforcement_cooldown_seconds: supply.reinforcement_cooldown_seconds,
    },
    objectives: OBJECTIVES.map((base) => ({
      id: base.id,
      name: base.name,
      status: base.status,
      capture_progress: base.id === AIRPORT.id ? 0.35 : base.capture_progress,
      ...("capturable" in base ? { can_take_now: base.capturable } : {}),
      ...(base.id === now.counts ? { control_point: true } : {}),
      position: flat(base.position),
      own_groups_within_300m: within(
        rows.map((row) => row.position),
        base.position,
        300,
      ),
      contacts_within_600m: within(enemies, base.position, 600),
      ...(base.status === "friendly"
        ? { enemies_within_300m: within(enemies, base.position, 300) }
        : { known_defenders: base.id === AIRPORT.id ? defenders : 0 }),
    })),
    groups: rows.map((row) => ({
      id: row.id,
      position: flat(row.position),
      strength: `${row.strength.current}/${row.strength.max}`,
      status: row.status,
      controllable: row.status !== "initializing",
      nearest_contact_m:
        enemies.length === 0
          ? null
          : Math.round(Math.min(...enemies.map((enemy) => metres(enemy, row.position)))),
      casualties_last_2_min: 0,
    })),
    contacts: SEEN[now.seen].map((enemy) => ({
      id: enemy.id,
      position: flat(enemy.last_known_position),
      type: "infantry",
      estimated_count: 1,
      confidence: "confirmed",
      age_seconds: 1,
      reported_by: "g-alpha",
    })),
  };
};

const pick = (row: Readonly<Record<string, unknown>>, keys: ReadonlyArray<string>) =>
  Object.fromEntries(keys.map((key) => [key, row[key]]));
const SQUAD_KEYS = [
  "id",
  "position",
  "strength",
  "status",
  "controllable",
  "nearest_contact_m",
  "casualties_last_2_min",
];

const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-document",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    now: { seen: "nobody", supply: "plenty", hurt: false, counts: "unsaid" },
    defenders: 0,
    top: 0,
  }),
  choices(w): Choice<Act>[] {
    const { game, now } = w.state;
    // Most often defenders are seen, and are out of sight at the next report.
    const next: Seen = now.seen === "airport" ? "nobody" : "airport";
    const ticks = (Object.keys(SEEN) as Seen[]).flatMap((seen) =>
      (Object.keys(SUPPLIES) as Supply[]).flatMap((supply) =>
        [false, true].flatMap((hurt) =>
          COUNTS.map((counts) =>
            choice<Act>({ op: "tick", seen, supply, hurt, counts }, seen === next ? 3 : 1),
          ),
        ),
      ),
    );
    if (game.acked === null) return ticks;
    const [call] = generals(w.calls);
    if (call === undefined) return [choice<Act>({ op: "grant" })];
    return [...ticks, choice<Act>({ op: "answer", call: call.id }, 24)];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      w.hosts.stavka.send(grant(state.game.epoch, 1000));
      return;
    }
    if (action.op === "answer") {
      const wait = { intent: "Wait and see.", orders: [], standing_orders: [] };
      w.services["llm"]?.reply(action.call, answered(wait));
      return;
    }
    const { op: _, ...now } = action;
    state.now = now;
    const near = SEEN[now.seen].filter(
      (enemy) => metres(enemy.last_known_position, AIRPORT.position) <= 300,
    );
    state.defenders = Math.max(state.defenders, near.length);
    const call = full(state.game, {
      groups: squads(now.hurt),
      contacts: SEEN[now.seen],
      resources: SUPPLIES[now.supply],
    }) as Extract<Call, { as: "game" }>;
    const objectives = OBJECTIVES.map((base) => ({
      ...base,
      ...(base.id === AIRPORT.id ? { capture_progress: 0.35 } : {}),
      ...(now.counts === "unsaid" ? {} : { control_point: base.id === now.counts }),
    }));
    const snapshot = { ...(call.body["snapshot"] as Record<string, unknown>), objectives };
    w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const asked = generals(w.calls).find((call) => sequence(call.id) > state.top);
    if (detail === null || asked === undefined) return;
    const { mission, resources, objectives, groups, contacts } = documentOf(asked) as Document;
    // The rules may have ordered a squad before the grant; the game never raises it.
    const spawning = ordered(detail).filter(
      (row) =>
        row.order.command.type === "spawn_group" &&
        !["completed", "failed", "rejected"].includes(row.status),
    ).length;
    expect(
      {
        mission: { map: mission.map, doctrine: mission.doctrine },
        resources,
        objectives,
        groups: groups.map((row) => pick(row, SQUAD_KEYS)),
        contacts,
      },
      "the-general-is-given-what-the-game-reported",
    ).toEqual(expected(state, spawning));
    const instructions = String((asked.body as { inputs?: { system?: unknown } }).inputs?.system);
    assert(
      /"control_point": true marks a base that counts for the win/.test(instructions),
      "the-instructions-say-what-a-control-point-is",
    );
  },
});
