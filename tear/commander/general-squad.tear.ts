// Pass 1. What the general is told of a squad with an order (`PRODUCT.md`
// section 5.3): why it has it, how old the order is, how far the squad still
// has to go, for how long it has not moved, the men it lost in the last two
// minutes, what became of its last order, and that a player leads it. Each is
// worked out here from what the general said and the game reported, with the
// clock moved 45 s a report. The general sends g-alpha to the airport once; a
// call of the general's is open at every report, so each document is made by
// its answer and shows the last report. The squads appear only under the grant:
// the rules order none.
import { assert, choice, type Choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  type Detail,
  group,
  OBJECTIVES,
  type Receipt,
  sequence,
  type Vector3,
} from "../support/wire.ts";
import type { GameEvent, Row } from "./field.ts";
import { acknowledged, type Game, newGame } from "./game.ts";
import { documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { decision, grant, tierOf } from "./provider.ts";
import { report } from "./standing.ts";

const [, AIRPORT] = OBJECTIVES;
const SQUAD = "g-alpha";
const STEP_SECONDS = 45;
/** For so long a squad must not have moved, and its casualties count as recent. */
const WINDOW_SECONDS = 120;
/** What a trial takes beside the seconds the clock is moved. */
const SLACK_SECONDS = 25;

type Act =
  | { readonly op: "grant" }
  /** Until the general is asked again. */
  | { readonly op: "wait" }
  | { readonly op: "decide"; readonly call: string; readonly attack: boolean }
  | {
      readonly op: "tick";
      /** g-alpha is seen 100 m farther on. */
      readonly walks: boolean;
      /** One of its men fell. */
      readonly loses: boolean;
      /** A player leads the other squad. */
      readonly led: boolean;
      /** The game ends g-alpha's order. */
      readonly end: "completed" | "failed" | null;
    };

interface State {
  game: Game;
  /** Seconds the clock was moved. */
  clock: number;
  /** The game reported since the general's last answer. */
  reported: boolean;
  /** How far g-alpha has walked, where it was last seen, and since when it has been about there. */
  metres: number;
  position: Vector3;
  stoodSince: number;
  /** When its men fell. */
  fell: number[];
  led: boolean;
  /** When the general sent it to the airport, and how that ended. */
  ordered: number | null;
  /** The order the game was sent. */
  sent: string | null;
  end: "completed" | "failed" | null;
  /** The newest call of the general before this step. */
  top: number;
  /** The newest call before the grant: it is of the session of an earlier trial. */
  foreign: number | null;
}

/** What this test reads of the general's document. */
interface Document {
  readonly mission: { readonly friendly_players: number | null };
  readonly groups: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

/** Where g-alpha is seen: it looks for cover 30 m to and fro, and that is no movement. */
const place = ({ metres, game }: State) =>
  [1160 + metres + (game.next % 2) * 30, 1.2, 3270] as const;
const generals = (calls: ReadonlyArray<OpenCall>): OpenCall[] =>
  calls.filter((call) => tierOf(call) === "general");

const stack = stavkaHost(GENERAL_ALWAYS_CALLS, undefined, true);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-general-squad",
  maxSteps: 14,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    game: newGame(),
    clock: 0,
    reported: false,
    metres: 0,
    position: [0, 0, 0],
    stoodSince: 0,
    fell: [],
    led: false,
    ordered: null,
    sent: null,
    end: null,
    top: 0,
    foreign: null,
  }),
  choices(w): Choice<Act>[] {
    const { state } = w;
    const still = { op: "tick", walks: false, loses: false, led: state.led, end: null } as const;
    if (state.game.acked === null) return [choice<Act>(still)];
    const { foreign } = state;
    if (foreign === null) return [choice<Act>({ op: "grant" })];
    const call = generals(w.calls).find(({ id }) => sequence(id) > foreign);
    if (call === undefined) return [choice<Act>({ op: "wait" })];
    if (state.reported) {
      const decide = { op: "decide", call: call.id } as const;
      return [
        choice<Act>({ ...decide, attack: false }),
        ...(state.ordered === null ? [choice<Act>({ ...decide, attack: true }, 2)] : []),
      ];
    }
    const running = state.sent !== null && state.end === null;
    return [
      choice<Act>(still, 5),
      choice<Act>({ ...still, walks: true }),
      choice<Act>({ ...still, loses: true }, 2),
      choice<Act>({ ...still, led: !state.led }),
      ...(running
        ? (["completed", "failed"] as const).map((end) => choice<Act>({ ...still, end }, 2))
        : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.top = Math.max(state.top, ...generals(w.calls).map((call) => sequence(call.id)));
    if (action.op === "grant") {
      state.foreign = state.top;
      w.hosts.stavka.send(grant(state.game.epoch, 1000, 7_200_000));
      return;
    }
    if (action.op === "wait") {
      w.hosts.stavka.send({ as: "wait", ms: 300 });
      return;
    }
    if (action.op === "decide") {
      state.reported = false;
      if (action.attack) state.ordered = state.clock;
      const attack = { action: "attack", group_id: SQUAD, objective_id: AIRPORT.id };
      w.services["llm"]?.reply(action.call, decision(action.attack ? [attack] : []));
      return;
    }
    // The game starts with no squad on the map.
    const first = state.game.next === 0;
    if (!first) {
      w.hosts.stavka.send({ as: "clock", seconds: STEP_SECONDS });
      state.clock += STEP_SECONDS;
      state.reported = true;
    }
    if (action.walks) state.metres += 100;
    if (action.walks || state.game.next === 1) state.stoodSince = state.clock;
    if (action.loses) state.fell.push(state.clock);
    state.led = action.led;
    const receipts: Receipt[] = [];
    if (state.sent !== null && state.end === null) {
      const command_id = state.sent;
      if (action.end === null) receipts.push({ command_id, status: "accepted" });
      else if (action.end === "completed") receipts.push({ command_id, status: "completed" });
      else receipts.push({ command_id, status: "failed", reason: "order_timeout" });
      state.end = action.end;
    }
    const position = place(state);
    state.position = position;
    const alpha: Row = { ...group(SQUAD), position };
    const bravo: Row = { ...group("g-bravo", 5), ...(state.led ? { controllable: false } : {}) };
    const event: GameEvent = {
      id: `tear:${state.game.epoch}:${state.game.next}`,
      type: "casualty",
      timestamp: 1_796_926_017 + state.clock,
      significance: "notable",
      group_id: SQUAD,
      position,
    };
    const call = report(state.game, {
      groups: first ? [] : [alpha, bravo],
      events: action.loses ? [event] : [],
      receipts,
      resources: { manpower: 0 },
    }) as Extract<Call, { as: "game" }>;
    const shown = call.body["snapshot"] as { readonly mission: object };
    const mission = { ...shown.mission, player_count: { friendly: 3, enemy: 2 } };
    w.hosts.stavka.send({ ...call, body: { ...call.body, snapshot: { ...shown, mission } } });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const answer = reply as { status: number; body: unknown };
    const answered = acknowledged(state.game, sent.action as Call, answer);
    const [order] = answered?.commands ?? [];
    if (order !== undefined && state.sent === null) state.sent = order.command_id;
  },
  check(w) {
    const { state } = w;
    const asked = generals(w.calls).find((call) => sequence(call.id) > state.top);
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (asked === undefined || detail === null || state.clock === 0) return;
    const { mission, groups } = documentOf(asked) as Document;
    const alpha = groups.find((row) => row["id"] === SQUAD) ?? {};
    const bravo = groups.find((row) => row["id"] === "g-bravo") ?? {};
    const { clock, ordered, end, position } = state;
    const running = ordered !== null && end === null;
    const [x = 0, , z = 0] = position;
    const away = Math.hypot(x - AIRPORT.position[0], z - AIRPORT.position[2]);
    const still = ordered === null ? 0 : clock - Math.max(state.stoodSince, ordered);
    /** A number of seconds told is that many, or a few more: the trial takes time itself. */
    const seconds = (told: unknown, right: number) =>
      typeof told === "number" && told >= right && told <= right + SLACK_SECONDS ? right : told;
    expect(
      {
        players: mission.friendly_players,
        ordered: typeof alpha["order"] === "string",
        why: alpha["order_why"],
        age: seconds(alpha["order_seconds_ago"], running ? clock - ordered : 0),
        away: alpha["order_target_m"],
        still: seconds(alpha["standing_still_s"], still),
        last: alpha["last_order"],
        fell: alpha["casualties_last_2_min"],
        led: [bravo["controllable"], bravo["player_controlled"]],
      },
      "the-general-is-told-how-its-order-goes",
    ).toEqual({
      players: 3,
      ordered: running,
      why: running ? `attack ${SQUAD}` : undefined,
      age: running ? clock - ordered : undefined,
      away: running ? Math.round(away) : undefined,
      still: running && still >= WINDOW_SECONDS ? still : undefined,
      last:
        end === null
          ? undefined
          : `attack_group ${AIRPORT.id}${end === "failed" ? " (failed)" : ""}`,
      fell: state.fell.filter((at) => clock - at <= WINDOW_SECONDS).length,
      led: state.led ? [false, true] : [true, undefined],
    });
    const { system } = (asked.body as { inputs: { system?: unknown } }).inputs;
    const instructions = String(system);
    for (const key of ["order_why", "last_order", "standing_still_s", "player_controlled"]) {
      assert(
        groups.every((row) => row[key] === undefined) || instructions.includes(`"${key}"`),
        "what-comes-and-goes-is-explained",
        `a squad is shown with "${key}", which the instructions do not explain`,
      );
    }
  },
});
