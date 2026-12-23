// Pass 1. What the native seat's model is told of the step a live task is at
// (`packages/protocol/README.md`, "The native commander seat": `activity.stage`,
// one of seven words the addon reports). The step is the only sign the model
// gets of what its faction can afford: `awaiting_supplies` says a squad could
// not be paid for. A word that is shown and never named in the instructions of
// the same call is a fact the model cannot use, so the two are compared: the
// document a call carries and the instructions that call carries.
import { assert, choice, type Choice, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, fullTick, OBJECTIVES, tickReply } from "../support/wire.ts";
import { answered, documentOf, GENERAL_ALWAYS_CALLS, type OpenCall } from "./llm.ts";

const STAGES = [
  "moving",
  "capturing",
  "holding",
  "building",
  "awaiting_supplies",
  "awaiting_capacity",
  "idle",
] as const;
type Stage = (typeof STAGES)[number];

type Act =
  /** The game's next tick; `null`: the addon cannot say the step and leaves it out. */
  | { readonly op: "stage"; readonly stage: Stage | null }
  | { readonly op: "answer"; readonly call: string };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  next: number;
  acked: number | null;
  /** The step each tick reported, by the mission time it carried. */
  reported: Record<number, Stage | null>;
  seen: string[];
  round: { step: number; answers: boolean };
}

interface Situation {
  readonly mission: { readonly elapsed_seconds: number };
  readonly options: ReadonlyArray<{ readonly label: string }>;
  readonly live_tasks?: ReadonlyArray<{
    readonly task_id: string;
    readonly activity?: { readonly stage?: string };
  }>;
}

const EPOCH = 1;
const [HEADQUARTERS, AIRPORT, FARM] = OBJECTIVES;
const TASK = "USSR_SeizeCampaignMilitaryBase_1";

const situationOf = (call: OpenCall, nonce: string): Situation | null => {
  const shown = documentOf(call) as Situation | null;
  return shown?.options?.some((option) => option.label.includes(nonce)) === true ? shown : null;
};

/** The instructions a model call was given: the system text of its request. */
const instructionsOf = (call: OpenCall): string => {
  const system = (call.body as { inputs?: { system?: unknown } } | null)?.inputs?.system;
  return typeof system === "string" ? system : "";
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-stage",
  maxSteps: 12,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    next: 0,
    acked: null,
    reported: {},
    seen: [],
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "stage", stage: null }, 1),
    ...STAGES.map((stage) => choice<Act>({ op: "stage", stage }, 1)),
    ...w.calls
      .filter((call) => situationOf(call, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 8)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const shown = situationOf(call, state.nonce);
      if (shown === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      const told = state.reported[shown.mission.elapsed_seconds];
      const stage = shown.live_tasks?.find((task) => task.task_id === TASK)?.activity?.stage;
      assert(
        (stage ?? null) === (told ?? null),
        "stage-shown-as-reported",
        `the model was shown the stage ${String(stage)}; the tick reported ${String(told)}`,
      );
      assert(
        stage === undefined || instructionsOf(call).includes(`"${stage}"`),
        "stage-shown-is-explained",
        `the model was shown the stage "${String(stage)}", which its instructions never name`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      w.services["llm"]?.reply(action.call, answered({ intent: "Hold." }));
      return;
    }
    if (!state.connected) {
      state.connected = true;
      send({
        as: "game",
        call: "connect",
        body: { ...connect(EPOCH), hq_mode: true, hq_squads: true },
      });
      return;
    }
    if (state.acked !== null && !state.grantSent) {
      state.grantSent = true;
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: EPOCH,
          request_budget: 20,
          expires_in_ms: 600_000,
          hq_squads: true,
        },
      });
      return;
    }
    const tickId = state.next;
    state.next += 1;
    const hq = {
      revision: 1,
      seat: "vacant",
      options: [
        {
          option_id: "seize:2",
          kind: "seize",
          target_id: FARM.id,
          label: `Seize Farm ${state.nonce}`,
          squads: "can_capture",
        },
      ],
      tasks: [
        {
          task_id: TASK,
          kind: "seize",
          target_id: AIRPORT.id,
          state: "assigned",
          squads: "can_capture",
          activity: {
            groups: 1,
            members_alive: 4,
            ...(action.stage === null ? {} : { stage: action.stage }),
          },
        },
      ],
    };
    const full = fullTick({ epoch: EPOCH, tickId, groups: [] });
    state.reported[full.snapshot.mission.time_elapsed_seconds] = action.stage;
    if (state.acked === null) {
      const snapshot = { ...full.snapshot, objectives: [HEADQUARTERS, AIRPORT, FARM], hq };
      send({ as: "game", call: "tick", body: { ...full, snapshot } });
      return;
    }
    const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked });
    const changes = { ...delta.changes, mission: full.snapshot.mission, hq };
    send({ as: "game", call: "tick", body: { ...delta, changes } });
  },
  reply(w, sent, answer) {
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    // Without its grant no model is called and nothing above is ever checked.
    if (call.as === "operator") {
      assert(got.status === 200, "hq-grant-accepted", `the grant was answered ${got.status}`);
      return;
    }
    if (call.as !== "game" || call.call !== "tick") return;
    assert(got.status === 200, "hq-tick-accepted", `an hq tick was answered ${got.status}`);
    if (tickReply(got) !== null) w.state.acked = call.body["tick_id"] as number;
  },
});
