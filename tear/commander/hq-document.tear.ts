// Pass 1. The situation the native seat's model is given says what the game
// reported (`packages/protocol/README.md`, "The native commander seat"): each
// option with the status of its base and how far it is from the nearest base
// held, what the addon does for each live task, what it may not choose while a
// base is being built, and how many bases and players the side has. The game
// reports one of a few situations, the expected document is worked out here
// from that report alone, and the model chooses nothing. Bases with an enemy
// near are in `hq-threat`, ends of tasks in `hq-told-ends`.
import { choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, fullTick, OBJECTIVES, sequence, type Vector3 } from "../support/wire.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS } from "./llm.ts";
import { isSeatCall } from "./seat.ts";

const [HQ, AIRPORT, FARM] = OBJECTIVES;
/** A place to build at, nearer to the airport than to the headquarters. */
const SITE: Vector3 = [900.4, 40.6, 2600.5];

const SEIZE_AIRPORT = {
  option_id: "seize:1",
  kind: "seize",
  target_id: AIRPORT.id,
  label: "Seize control point Airport Base",
  squads: "can_capture",
};
const SEIZE_FARM = {
  option_id: "seize:2",
  kind: "seize",
  target_id: FARM.id,
  label: "Seize Farm",
  squads: "cannot_capture",
};
const ESTABLISH = {
  option_id: "establish:1",
  kind: "establish",
  target_id: FARM.id,
  label: "Establish base at grid 009026 toward Farm (1343 m)",
  position: SITE,
  squads: "can_capture",
};

/** What Stavka already does for the seat. */
const TASKS = {
  nothing: [],
  seizing: [
    {
      task_id: "USSR_SeizeCampaignMilitaryBase_0",
      kind: "seize",
      target_id: FARM.id,
      state: "assigned",
      squads: "can_capture",
      activity: { groups: 2, members_alive: 7, stage: "capturing" },
    },
  ],
  building: [
    {
      task_id: "USSR_EstablishBase_1",
      kind: "establish",
      target_id: FARM.id,
      state: "created",
      squads: "can_capture",
      activity: {
        groups: 1,
        members_alive: 4,
        stage: "awaiting_supplies",
        supplies: { delivered: 120, required: 500 },
        vehicles: 1,
      },
    },
  ],
} as const;

type Act =
  | {
      readonly op: "tick";
      readonly airport: "enemy" | "ours";
      readonly tasks: keyof typeof TASKS;
      readonly players: 0 | 3;
    }
  | { readonly op: "connect" }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string };

interface State {
  game: Game;
  connected: boolean;
  granted: boolean;
  now: Extract<Act, { op: "tick" }> | null;
  /** The newest call before this step. */
  top: number;
}

const metres = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

const basesOf = (now: Extract<Act, { op: "tick" }>) => [
  HQ,
  now.airport === "ours"
    ? {
        id: AIRPORT.id,
        name: AIRPORT.name,
        position: AIRPORT.position,
        status: "friendly",
        capture_progress: 1,
      }
    : AIRPORT,
  { ...FARM, capture_progress: now.tasks === "seizing" ? 0.45 : 0 },
];

/** The game offers no task on a base that is held or that has one. */
const optionsOf = (now: Extract<Act, { op: "tick" }>) => [
  ...(now.airport === "enemy" ? [SEIZE_AIRPORT] : []),
  ...(now.tasks === "seizing" ? [] : [SEIZE_FARM]),
  ESTABLISH,
];

const expected = (now: Extract<Act, { op: "tick" }>, tickId: number) => {
  const bases = basesOf(now);
  const held = bases.filter((base) => base.status === "friendly");
  const away = (place: Vector3) =>
    Math.round(Math.min(...held.map((base) => metres(base.position, place))));
  const tasks = TASKS[now.tasks];
  return {
    mission: { map: "Arland", elapsed_seconds: 5 + tickId * 2 },
    seat: "vacant",
    revision: tickId + 1,
    options: optionsOf(now)
      .filter((option) => option.kind !== "establish" || now.tasks !== "building")
      .map((option) => {
        if (option.kind === "establish") {
          return { ...option, position: SITE.map(Math.round), distance_meters: away(SITE) };
        }
        const base = bases.find(({ id }) => id === option.target_id)!;
        return { ...option, target_status: base.status, distance_meters: away(base.position) };
      }),
    live_tasks: tasks,
    targets: tasks.map((task) => {
      const { id, name, status, capture_progress } = bases.find(
        (one) => one.id === task.target_id,
      )!;
      return { target_id: id, name, status, capture_progress };
    }),
    bases_held: held.length,
    bases_total: bases.length,
    bases_under_threat: [],
    players_online: now.players,
    pending_selections: [],
  };
};

const stack = stavkaHost({ ...GENERAL_ALWAYS_CALLS, HQ_QUIET_SECONDS: "0" });
const SQUADS = { hq_squads: true, hq_construction: true } as const;

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-document",
  maxSteps: 11,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({ game: newGame(), connected: false, granted: false, now: null, top: 0 }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    const ticks = (["enemy", "ours"] as const).flatMap((airport) =>
      (Object.keys(TASKS) as (keyof typeof TASKS)[]).flatMap((tasks) =>
        ([0, 3] as const).map((players) => choice<Act>({ op: "tick", airport, tasks, players })),
      ),
    );
    if (state.game.acked === null) return ticks;
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const answers = w.calls
      .filter(isSeatCall)
      .map(({ id }) => choice<Act>({ op: "answer", call: id }, 12));
    return [...ticks, ...answers];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...w.calls.filter(isSeatCall).map((call) => sequence(call.id)));
    if (action.op === "connect") {
      state.connected = true;
      const body = { ...connect(state.game.epoch), hq_mode: true, ...SQUADS };
      w.hosts.stavka.send({ as: "game", call: "connect", body });
      return;
    }
    if (action.op === "grant") {
      state.granted = true;
      w.hosts.stavka.send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: 100,
          expires_in_ms: 600_000,
          ...SQUADS,
        },
      });
      return;
    }
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Wait and see." }));
      return;
    }
    state.now = action;
    const tickId = state.game.next;
    state.game.next += 1;
    const full = fullTick({ epoch: state.game.epoch, tickId, groups: [] });
    const player_count = { friendly: action.players, enemy: 2 };
    const snapshot = {
      ...full.snapshot,
      mission: { ...full.snapshot.mission, player_count },
      objectives: basesOf(action),
      hq: {
        revision: tickId + 1,
        seat: "vacant",
        options: optionsOf(action),
        tasks: TASKS[action.tasks],
      },
    };
    w.hosts.stavka.send({ as: "game", call: "tick", body: { ...full, snapshot } });
  },
  reply(w, sent, reply) {
    const answer = reply as { status: number; body: unknown };
    expect(answer.status, "the-game-and-the-owner-are-heard").toEqual(200);
    acknowledged(w.state.game, sent.action as Call, answer);
  },
  check(w) {
    const { state } = w;
    const asked = w.calls.filter(isSeatCall).find((call) => sequence(call.id) > state.top);
    if (asked === undefined || state.now === null) return;
    const {
      trigger: _,
      recent_decisions: __,
      ...told
    } = documentOf(asked) as Record<string, unknown>;
    expect(told, "the-seat-is-told-what-the-game-reported").toEqual(
      expected(state.now, state.game.next - 1),
    );
  },
});
