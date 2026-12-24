// Pass 1. Every value the addon may send is taken, and one step beyond it is
// not (`packages/protocol/README.md`; `PRODUCT.md` section 7, "Limits"). A
// tick that is refused is lost with all its reports, and the next one repeats
// what was wrong with it, so a value the Commander does not know stops a match
// for good. Each step sends one tick of the native seat's epoch with one thing
// changed; a refused one is not acknowledged and its number is used again.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  errorCode,
  fullTick,
  group,
  OBJECTIVES,
  tickReply,
  type Vector3,
} from "../support/wire.ts";

const [HQ, AIRPORT] = OBJECTIVES;
const EPOCH = 1;
const many = <A>(count: number, make: (index: number) => A): A[] =>
  Array.from({ length: count }, (_, index) => make(index));

const event = (index: number, type = "casualty", group_id = "g-alpha") => ({
  id: `tear:${EPOCH}:${index}`,
  type,
  timestamp: 1_796_926_017,
  significance: "notable",
  group_id,
  position: HQ.position satisfies Vector3,
});
const enemy = (id: string, type: string, confidence: string) => ({
  id,
  reported_by: "g-alpha",
  type,
  estimated_count: 1,
  last_known_position: AIRPORT.position satisfies Vector3,
  confidence,
  age_seconds: 20,
});
const option = (index: number) => ({
  option_id: `seize:${index}`,
  kind: "seize",
  target_id: AIRPORT.id,
  label: "Seize the airport",
});
const task = (stage: string, index: number) => ({
  task_id: `task-${index}`,
  kind: "seize",
  target_id: AIRPORT.id,
  state: "assigned",
  squads: "can_capture",
  activity: { groups: 1, members_alive: 6, stage },
});
const ended = (outcome: string, index: number) => ({
  task_id: `ended-${index}`,
  kind: "seize",
  target_id: AIRPORT.id,
  outcome,
});
const receipt = (index: number) => ({ command_id: `c1-${1000 + index}`, status: "completed" });
/** The bases with what an addon asked with `report_hq_facts` says of each. */
const bases = (facts: ReadonlyArray<Readonly<Record<string, unknown>>>): Change => ({
  snapshot: { objectives: OBJECTIVES.map((base, index) => ({ ...base, ...facts[index] })) },
});
const victory = { needed: 3, total: 5, hold_seconds: 300, held: 0 };

/** What differs from a plain tick: keys of the tick, of its snapshot and of its `hq`. */
interface Change {
  readonly tick?: Readonly<Record<string, unknown>>;
  readonly snapshot?: Readonly<Record<string, unknown>>;
  readonly hq?: Readonly<Record<string, unknown>>;
}

const squads = (rows: ReadonlyArray<Readonly<Record<string, unknown>>>): Change => ({
  snapshot: { friendly_groups: rows.map((row, index) => ({ ...group(`g-${index}`), ...row })) },
});

/** Every value of a kind in one tick; a refusal names the one it did not know. */
const TAKEN: Readonly<Record<string, Change>> = {
  "256 receipts": { tick: { command_results: many(256, receipt) } },
  "256 events": { tick: { events: many(256, (index) => event(index)) } },
  "every event": {
    tick: {
      events: [
        "group_spawned",
        "group_despawned",
        "group_destroyed",
        "group_control_lost",
        "group_control_returned",
        "casualty",
        "enemy_detected",
      ].map((type, index) => event(index, type)),
    },
  },
  "every squad": squads([
    { id: "g".repeat(128) },
    { status: "initializing", strength: { current: 0, max: 0 } },
    ...["idle", "moving", "engaged", "defending", "patrolling"].map((status) => ({ status })),
  ]),
  "every contact": {
    snapshot: {
      known_enemies: [
        enemy("e-1", "unknown", "confirmed"),
        enemy("e-2", "infantry", "confirmed"),
        enemy("e-3", "vehicle", "stale"),
      ],
    },
  },
  "32 options": { hq: { options: many(32, option) } },
  "every task": {
    hq: {
      tasks: [
        "moving",
        "capturing",
        "holding",
        "building",
        "awaiting_supplies",
        "awaiting_capacity",
        "idle",
      ].map(task),
    },
  },
  "every end of a task": {
    hq: { ended_tasks: ["completed", "cancelled", "failed", "deleted"].map(ended) },
  },
  "every fact of a base": bases([
    { control_point: true, radio_range_meters: 1 },
    { control_point: false, radio_range_meters: 2000.5 },
    { control_point: true },
  ]),
  "the win rule": { hq: { victory } },
  "a win timer at its end": { hq: { victory: { ...victory, held: 5, seconds_left: 0 } } },
  "no squad and no supplies": {
    hq: {
      squads: { total: 0, free: 0 },
      supplies: { available: 0, kept: 0, squad_price: 0 },
    },
  },
  "squads without a price": { hq: { squads: { total: 20, free: 20 } } },
};

const REFUSED: Readonly<Record<string, Change>> = {
  "257 receipts": { tick: { command_results: many(257, receipt) } },
  "a receipt twice": { tick: { command_results: [receipt(1), receipt(1)] } },
  "257 events": { tick: { events: many(257, (index) => event(index)) } },
  "a name of 129 characters": squads([{ id: "g".repeat(129) }]),
  "a squad that is resting": squads([{ status: "resting" }]),
  "33 options": { hq: { options: many(33, option) } },
  "a radio range below zero": bases([{ control_point: true, radio_range_meters: -1 }]),
  "a base that counts a little": bases([{ control_point: 1 }]),
  "a win timer below zero": { hq: { victory: { ...victory, seconds_left: -1 } } },
  "a win rule without its count": { hq: { victory: { needed: 3, total: 5, hold_seconds: 300 } } },
  "half a squad": { hq: { squads: { total: 1.5, free: 0 } } },
  "supplies without a price": { hq: { supplies: { available: 800, kept: 500 } } },
  "a key nobody knows": { tick: { weather: "rain" } },
  "a key of a squad nobody knows": squads([{ morale: 3 }]),
};

type Act =
  | { readonly op: "connect" }
  | { readonly op: "tick"; readonly sends: string; readonly taken: boolean };

interface State {
  connected: boolean;
  next: number;
  sent: Extract<Act, { op: "tick" }> | null;
}

const stack = stavkaHost();

export default test<Act, State, { stavka: typeof stack }>({
  id: "app-wire-values",
  maxSteps: 13,
  hosts: { stavka: stack },
  state: () => ({ connected: false, next: 0, sent: null }),
  choices(w): Choice<Act>[] {
    if (!w.state.connected) return [choice<Act>({ op: "connect" })];
    return [
      ...Object.keys(TAKEN).map((sends) => choice<Act>({ op: "tick", sends, taken: true })),
      ...Object.keys(REFUSED).map((sends) => choice<Act>({ op: "tick", sends, taken: false })),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "connect") {
      state.connected = true;
      const body = { ...connect(EPOCH), hq_mode: true, hq_squads: true };
      send({ as: "game", call: "connect", body });
      return;
    }
    state.sent = action;
    const change = (action.taken ? TAKEN : REFUSED)[action.sends] ?? {};
    const plain = fullTick({ epoch: EPOCH, tickId: state.next, groups: [group("g-alpha")] });
    // A list of options is told once; another list is another revision.
    const hq = { revision: state.next + 1, seat: "vacant", options: [option(1)], ...change.hq };
    const snapshot = { ...plain.snapshot, hq, ...change.snapshot };
    send({ as: "game", call: "tick", body: { ...plain, ...change.tick, snapshot } });
  },
  reply(w, _sent, raw) {
    const { state } = w;
    const answer = raw as { readonly status: number; readonly body: unknown };
    if (tickReply(answer) !== null && state.sent !== null) state.next += 1;
    if (state.sent === null) return;
    const { sends, taken } = state.sent;
    expect(
      { sends, status: answer.status, code: errorCode(answer) },
      "what-the-addon-may-send-is-taken-and-nothing-else",
    ).toEqual({ sends, status: taken ? 200 : 400, code: taken ? null : "INVALID_MESSAGE" });
  },
  check() {},
});
