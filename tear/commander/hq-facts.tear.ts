// Pass 1. What the native seat's model is told once the addon says it
// (`packages/protocol/README.md`, "What the seat is told"): the win rule with
// the faction's count, its squads and supplies, every control point with its
// reach, and on a seize option and a live seize task how far that base relays
// and which control points out of reach its capture opens. A control point
// that the radio of a held base reaches is in reach also while the game
// offers no task on it, and no capture is said to open it. A tick that says
// none of it, as an older addon's never does, leaves the situation without
// them. The instructions are one text whatever a tick says: a prompt-cache hit
// needs them the same byte for byte.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { OBJECTIVES, tickReply } from "../support/wire.ts";
import { type Game, newGame } from "./game.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";
import { seatConnect, seatTick, SEIZE_AIRPORT, SEIZE_FARM } from "./seat.ts";

/** What one tick said: how far the airport and the headquarters relay, whether the farm is offered and whether a seize task on the airport is live; `null` says nothing. */
interface Told {
  readonly range: number;
  readonly home: number;
  readonly farmOffered: boolean;
  readonly held: number;
  readonly task: boolean;
}

type Act =
  | { readonly op: "tick"; readonly told: Told | null }
  | { readonly op: "answer"; readonly call: string };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  game: Game;
  revision: number;
  farmOffered: boolean;
  /** What each tick said, by the mission time it carried. */
  said: Record<number, Told | null>;
  seen: string[];
  /** The instructions of the trial's first call. */
  text: string | null;
  round: { step: number; answers: boolean };
}

interface Shown {
  readonly mission: { readonly elapsed_seconds: number };
  readonly options: ReadonlyArray<{
    readonly label: string;
    readonly relays_meters?: number;
    readonly opens?: ReadonlyArray<string>;
  }>;
  readonly live_tasks: ReadonlyArray<{
    readonly relays_meters?: number;
    readonly opens?: ReadonlyArray<string>;
  }>;
  readonly control_points?: unknown;
  readonly victory?: unknown;
  readonly squads?: unknown;
  readonly supplies?: unknown;
}

const [HQ, AIRPORT, FARM] = OBJECTIVES;
/** How far the farm is from a base, on the ground. */
const toFarm = (base: { readonly position: readonly [number, number, number] }) =>
  Math.hypot(base.position[0] - FARM.position[0], base.position[2] - FARM.position[2]);
const APART = toFarm(AIRPORT);
/** A radio at the headquarters that reaches the farm, 1115 m away, and one that reaches nothing. */
const HOME = [1, 1200] as const;
const SUPPLIES = { available: 1000, kept: 170, squad_price: 300 };
const SQUADS = { total: 2, free: 1 };
const victory = (held: number) => ({ needed: 5, total: 7, hold_seconds: 900, held });

/** The instructions a model call was given: the system text of its request. */
const instructionsOf = (call: OpenCall): string => {
  const system = (call.body as { inputs?: { system?: unknown } } | null)?.inputs?.system;
  return typeof system === "string" ? system : JSON.stringify(system ?? null);
};

const shownIn = (call: OpenCall, nonce: string): Shown | null => {
  const shown = documentOf(call) as Shown | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

/** What the model must have been shown of a tick that said `told`. */
const expected = (told: Told | null) => {
  if (told === null) return {};
  const reach = told.farmOffered
    ? "offered"
    : told.home >= toFarm(HQ)
      ? "in_reach"
      : "out_of_reach";
  const relay = {
    relays_meters: told.range <= 1 ? 0 : told.range,
    ...(reach !== "out_of_reach" || told.range < APART ? {} : { opens: [FARM.name] }),
  };
  return {
    control_points: [
      {
        name: FARM.name,
        status: FARM.status,
        reach,
      },
    ],
    victory: victory(told.held),
    squads: SQUADS,
    supplies: SUPPLIES,
    option: relay,
    ...(told.task ? { task: relay } : {}),
  };
};
/** How far a base relays and what that opens, as the model was shown it. */
const relayIn = (item: Shown["live_tasks"][number] | undefined) =>
  item?.relays_meters === undefined
    ? undefined
    : {
        relays_meters: item.relays_meters,
        ...(item.opens === undefined ? {} : { opens: item.opens }),
      };

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-facts",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    game: newGame(),
    revision: 1,
    farmOffered: false,
    said: {},
    seen: [],
    text: null,
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "tick", told: null }),
    ...[1, 1000, 1500].flatMap((range) =>
      [false, true].flatMap((farmOffered) =>
        HOME.map((home) =>
          choice<Act>(
            {
              op: "tick",
              told: { range, home, farmOffered, held: range === 1 ? 0 : 3, task: range === 1500 },
            },
            // Not offered and in the headquarters' radio is the rare case in a game.
            !farmOffered && home > 1 ? 3 : 1,
          ),
        ),
      ),
    ),
    ...w.calls
      .filter((call) => shownIn(call, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 6)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const shown = shownIn(call, state.nonce);
      if (shown === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      const told = state.said[shown.mission.elapsed_seconds] ?? null;
      const option = relayIn(shown.options.find((item) => item.label.includes(state.nonce)));
      const task = relayIn(shown.live_tasks[0]);
      const got = {
        ...(shown.control_points === undefined ? {} : { control_points: shown.control_points }),
        ...(shown.victory === undefined ? {} : { victory: shown.victory }),
        ...(shown.squads === undefined ? {} : { squads: shown.squads }),
        ...(shown.supplies === undefined ? {} : { supplies: shown.supplies }),
        ...(option === undefined ? {} : { option }),
        ...(task === undefined ? {} : { task }),
      };
      assert(
        JSON.stringify(got) === JSON.stringify(expected(told)),
        "the-model-is-told-what-the-game-said",
        `the game said ${JSON.stringify(told)}; the model was shown ${JSON.stringify(got)}, not ${JSON.stringify(expected(told))}`,
      );
      const text = instructionsOf(call);
      state.text ??= text;
      assert(
        text === state.text &&
          ["control_points", "in_reach", "victory", "squad_price"].every((word) =>
            text.includes(word),
          ),
        "the-instructions-are-one-text",
        `with ${JSON.stringify(told)} said, the instructions are not the first call's, or do not name every fact: ${text.slice(-1800)}`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call) => w.hosts.stavka.send(call);
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Hold." }));
      return;
    }
    if (!state.connected) {
      state.connected = true;
      const connect = seatConnect(state.game.epoch) as Extract<Call, { as: "game" }>;
      // Squads and supplies are said only in an epoch that runs squads.
      return void send({ ...connect, body: { ...connect.body, hq_squads: true } });
    }
    if (state.game.acked !== null && !state.grantSent) {
      state.grantSent = true;
      return void send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: state.game.epoch,
          request_budget: 20,
          expires_in_ms: 600_000,
          hq_squads: true,
        },
      });
    }
    const { told } = action;
    const farmOffered = told?.farmOffered === true;
    // The revision grows whenever the options change.
    if (farmOffered !== state.farmOffered) state.revision += 1;
    state.farmOffered = farmOffered;
    const tick = seatTick(
      state.game,
      {
        revision: state.revision,
        seat: "vacant",
        options: [
          { ...SEIZE_AIRPORT, label: `Airport ${state.nonce}` },
          ...(farmOffered ? [SEIZE_FARM] : []),
        ],
        // A capture of the airport that is already running.
        ...(told?.task === true
          ? {
              tasks: [
                {
                  task_id: "seize-airport",
                  kind: "seize",
                  target_id: AIRPORT.id,
                  state: "assigned",
                },
              ],
            }
          : {}),
        ...(told === null
          ? {}
          : { victory: victory(told.held), squads: SQUADS, supplies: SUPPLIES }),
      } as Parameters<typeof seatTick>[1],
      { whole: true },
    ) as Extract<Call, { as: "game" }>;
    const snapshot = tick.body["snapshot"] as {
      mission: { time_elapsed_seconds: number };
      objectives: unknown;
    };
    if (told !== null) {
      // What each base is: only the farm counts for the win, and only the
      // airport's range varies.
      snapshot.objectives = OBJECTIVES.map((objective) => ({
        ...objective,
        control_point: objective.id === FARM.id,
        radio_range_meters:
          objective.id === AIRPORT.id ? told.range : objective.id === HQ.id ? told.home : 1,
      }));
    }
    state.said[snapshot.mission.time_elapsed_seconds] = told;
    send(tick);
  },
  reply(w, sent, reply) {
    const call = sent.action as Call;
    const answer = reply as { status: number; body: unknown };
    assert(answer.status === 200, "accepted", `answered ${JSON.stringify(answer)}`);
    if (call.as !== "game" || call.call !== "tick") return;
    if (tickReply(answer) !== null) w.state.game.acked = call.body["tick_id"] as number;
  },
});
