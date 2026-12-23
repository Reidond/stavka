// Pass 1. Establish on the native seat (`packages/protocol/README.md`,
// "Establish and logistics"). The addon reports what it does for a task as
// `activity`, which changes every few seconds while squads drive, load and
// build: that churn must neither wake the model nor stop a selection already
// chosen from going out. A side builds one base at a time: while an Establish
// task is live the model is shown no Establish option and none is sent, even
// one it guessed. Revisions only go forward for the whole epoch, across a
// reconnect too: an earlier one coming back is refused, so an option id
// cannot come back meaning another site.
import { assert, choice, type Choice, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, errorCode, fullTick, tickReply } from "../support/wire.ts";

type OptionId = "seize:1" | "seize:2" | "establish:1";
/** Each set differs from the others in what the model is shown, whatever tasks are live. */
type Options = "seize:1+site" | "seize:2+site" | "site";

const OPTIONS: Record<Options, ReadonlyArray<OptionId>> = {
  "seize:1+site": ["seize:1", "establish:1"],
  "seize:2+site": ["seize:2", "establish:1"],
  site: ["establish:1"],
};

type Act =
  | { readonly op: "churn" }
  | { readonly op: "options"; readonly options: Options }
  | { readonly op: "task" }
  | { readonly op: "regress" }
  | { readonly op: "reconnect" }
  | { readonly op: "answer"; readonly call: string; readonly option: OptionId | null };

interface Shown {
  readonly options: ReadonlyArray<string>;
  readonly establishLive: boolean;
  readonly revision: number;
}

interface State {
  /**
   * Marks this trial's options: the fake provider also sees calls a session of
   * an earlier trial still makes, which are not this session's.
   */
  nonce: string;
  connected: boolean;
  /** The owner's grant was sent (the trial's second action), and accepted. */
  grantSent: boolean;
  granted: boolean;
  revision: number;
  options: Options;
  /** A live Establish task: from a completed selection of the site, or one the game lists. */
  building: boolean;
  /** Changes the activity of the live task, never anything else. */
  activity: number;
  next: number;
  acked: number | null;
  /** Options each revision listed. */
  reported: Record<number, Options>;
  /** Selections of the last reply, completed by the next tick, with their option. */
  toReceipt: Array<{ readonly id: string; readonly option: string }>;
  /** A selection still unanswered by the game, or the next tick's receipt for it. */
  pending: boolean;
  /** Options the model chose from a call that showed them. */
  chosen: string[];
  /** An answer that must go out with the next tick, while still selectable. */
  expect: { readonly option: string; readonly revision: number } | null;
  /** Model calls seen, and the changes since the grant that may each be worth one. */
  calls: string[];
  wakes: number;
  round: { step: number; answers: boolean };
}

const EPOCH = 1;

/** What a native-seat model call was shown: its situation is the user message. */
const shownOf = (body: unknown, nonce: string): Shown | null => {
  const messages = (body as { inputs?: { messages?: { content?: unknown }[] } } | null)?.inputs
    ?.messages;
  const content = messages?.[0]?.content;
  if (
    typeof content !== "string" ||
    !content.includes("pending_selections") ||
    !content.includes(nonce)
  ) {
    return null;
  }
  try {
    const situation = JSON.parse(content) as {
      revision?: number;
      options?: { option_id: string }[];
      live_tasks?: { kind: string }[];
    };
    if (typeof situation.revision !== "number") return null;
    return {
      revision: situation.revision,
      options: (situation.options ?? []).map((option) => option.option_id),
      establishLive: (situation.live_tasks ?? []).some((task) => task.kind === "establish"),
    };
  } catch {
    return null;
  }
};

const hqCalls = <C extends { readonly id: string; readonly body: unknown }>(
  calls: ReadonlyArray<C>,
  nonce: string,
): Array<C & { readonly shown: Shown }> =>
  calls.flatMap((call) => {
    const shown = shownOf(call.body, nonce);
    return shown === null ? [] : [{ ...call, shown }];
  });

const optionOf = (id: OptionId, nonce: string) =>
  id === "establish:1"
    ? {
        option_id: id,
        kind: "establish",
        target_id: "base-Farm",
        label: `Establish base toward Farm ${nonce}`,
        position: [1200, 40, 3400],
        squads: "can_capture",
      }
    : {
        option_id: id,
        kind: "seize",
        target_id: id === "seize:1" ? "base-AirportNorth" : "base-Farm",
        label: `${id === "seize:1" ? "Airport Base" : "Farm"} ${nonce}`,
        squads: "can_capture",
      };

const hqOf = (state: State, revision: number, options: Options) => ({
  revision,
  seat: "vacant",
  options: OPTIONS[options].map((id) => optionOf(id, state.nonce)),
  tasks: [
    // A Seize task squads are on all along: its activity churns too.
    {
      task_id: "USSR_SeizeCampaignMilitaryBase_0",
      kind: "seize",
      target_id: "base-AirportNorth",
      state: "assigned",
      squads: "can_capture",
      activity: {
        groups: 1 + (state.activity % 2),
        members_alive: 6 - (state.activity % 4),
        stage: state.activity % 3 === 0 ? "moving" : "capturing",
      },
    },
    ...(state.building
      ? [
          {
            task_id: "USSR_EstablishBase_1",
            kind: "establish",
            target_id: "base-Farm",
            state: "assigned",
            squads: "can_capture",
            activity: {
              groups: 1,
              members_alive: 4 - (state.activity % 3),
              stage: state.activity % 2 === 0 ? "moving" : "awaiting_supplies",
              supplies: { delivered: (state.activity * 37) % 500, required: 500 },
              vehicles: 1,
            },
          },
        ]
      : []),
  ],
});

/** Whether the game would let `option` be selected now: listed, and no Establish while one is live. */
const selectable = (state: State, option: string) =>
  OPTIONS[state.options].includes(option as OptionId) &&
  !(option === "establish:1" && state.building);

const answerText = (option: string | null) =>
  JSON.stringify({
    intent: "Give the faction a base.",
    ...(option === null ? {} : { option_id: option }),
    reason: "Closest legal option.",
  });

// The general looks often, but an unchanged situation is not asked about
// again before the default five minutes of silence. The seat's own pause before
// it is asked is in `hq-settle`.
const stack = stavkaHost({ GENERAL_INTERVAL_SECONDS: "0.1", HQ_QUIET_SECONDS: "0" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-establish",
  maxSteps: 9,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    granted: false,
    revision: 1,
    options: "seize:1+site",
    building: false,
    activity: 0,
    next: 0,
    acked: null,
    reported: { 1: "seize:1+site" },
    toReceipt: [],
    pending: false,
    chosen: [],
    expect: null,
    calls: [],
    wakes: 0,
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => {
    const out: Choice<Act>[] = [];
    for (const call of hqCalls(w.calls, w.state.nonce)) {
      out.push(choice<Act>({ op: "answer", call: call.id, option: null }, 2));
      out.push(choice<Act>({ op: "answer", call: call.id, option: "establish:1" }, 2));
      out.push(choice<Act>({ op: "answer", call: call.id, option: "seize:1" }, 1));
    }
    // While the model decides, the game goes on: its activity, or its task list.
    if (out.length > 0) {
      out.push(choice<Act>({ op: "churn" }, 1), choice<Act>({ op: "task" }, 1));
      return out;
    }
    out.push(
      choice<Act>({ op: "churn" }, 4),
      choice<Act>({ op: "task" }, 2),
      choice<Act>({ op: "options", options: "seize:1+site" }, 1),
      choice<Act>({ op: "options", options: "seize:2+site" }, 1),
      choice<Act>({ op: "options", options: "site" }, 1),
      choice<Act>({ op: "regress" }, 1),
      choice<Act>({ op: "reconnect" }, 1),
    );
    return out;
  },
  act(w, action) {
    const { state } = w;
    for (const call of hqCalls(w.calls, state.nonce)) {
      if (state.calls.includes(call.id)) continue;
      state.calls.push(call.id);
      assert(
        call.shown.options.length > 0,
        "no-call-without-a-choice",
        `the model was called with nothing to choose (revision ${call.shown.revision})`,
      );
      assert(
        !(call.shown.establishLive && call.shown.options.includes("establish:1")),
        "one-establish-at-a-time-shown",
        `the model was shown an Establish option while an Establish task was live: ${JSON.stringify(call.shown)}`,
      );
      assert(
        state.calls.length <= state.wakes,
        "activity-does-not-wake-the-model",
        `${state.calls.length} model calls after ${state.wakes} grant and situation changes; the rest only changed activity`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      const open = hqCalls(w.calls, state.nonce).find((call) => call.id === action.call);
      if (open === undefined) return;
      const shown = open.shown;
      const visible = action.option !== null && shown.options.includes(action.option);
      if (visible) state.chosen.push(action.option as string);
      const sendable =
        visible &&
        shown.revision === state.revision &&
        selectable(state, action.option as string) &&
        state.granted &&
        !state.pending;
      state.expect = sendable
        ? { option: action.option as string, revision: shown.revision }
        : null;
      // An answer the Commander refuses (hidden, stale, a selection still open)
      // makes it look again; one it sends or one that selects nothing does not.
      if (action.option !== null && !sendable) state.wakes += 1;
      w.services["llm"]?.reply(
        action.call,
        reply.json(200, {
          content: [{ type: "text", text: answerText(action.option) }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
      return;
    }
    if (!state.connected) {
      state.connected = true;
      send({
        as: "game",
        call: "connect",
        body: { ...connect(EPOCH), hq_mode: true, hq_squads: true, hq_construction: true },
      });
      return;
    }
    if (!state.grantSent) {
      state.grantSent = true;
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: {
          mission_epoch: EPOCH,
          request_budget: 8,
          expires_in_ms: 600_000,
          hq_squads: true,
          hq_construction: true,
        },
      });
      return;
    }
    if (action.op === "reconnect") {
      // The same game process connects again after a lost connection: the
      // epoch and its revisions go on, from a full snapshot.
      send({
        as: "game",
        call: "connect",
        body: { ...connect(EPOCH), hq_mode: true, hq_squads: true, hq_construction: true },
      });
      return;
    }
    if (action.op === "regress" && state.revision < 2) return;
    const tickId = state.next;
    state.next += 1;
    let revision = state.revision;
    let options = state.options;
    if (action.op === "regress") {
      revision = state.revision - 1;
    } else {
      if (action.op === "churn") state.activity += 1;
      // The game lists a live Establish task, or no longer does (built or cancelled).
      if (action.op === "task") {
        state.building = !state.building;
        if (state.granted) state.wakes += 1;
      }
      if (action.op === "options" && action.options !== state.options) {
        state.revision += 1;
        state.options = action.options;
        state.reported[state.revision] = action.options;
        if (state.granted) state.wakes += 1;
      }
      revision = state.revision;
      options = state.options;
    }
    const receipts =
      action.op === "regress"
        ? []
        : state.toReceipt.map(({ id }) => ({
            command_id: id,
            status: "completed" as const,
            reason: `USSR_Task_${id}`,
          }));
    const hq = hqOf(state, revision, options);
    const body =
      state.acked === null
        ? (() => {
            const full = fullTick({ epoch: EPOCH, tickId, groups: [], receipts });
            return { ...full, snapshot: { ...full.snapshot, hq } };
          })()
        : (() => {
            const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked, receipts });
            return { ...delta, changes: { ...delta.changes, hq } };
          })();
    send({ as: "game", call: "tick", body });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "operator") {
      assert(
        got.status === 200,
        "acknowledged-grant-accepted",
        `the grant was answered ${got.status}`,
      );
      if (got.status === 200) {
        state.granted = true;
        state.wakes += 1;
      }
      return;
    }
    if (call.as === "game" && call.call === "connect") {
      assert(
        got.status === 200,
        "same-epoch-connect-accepted",
        `a connect in the session's own epoch was answered ${got.status}`,
      );
      // The Commander asks for a full snapshot, and looks at the seat anew.
      state.acked = null;
      if (state.granted) state.wakes += 1;
      return;
    }
    if (call.as !== "game" || call.call !== "tick") return;
    const hq = (call.body["changes"] ?? call.body["snapshot"]) as { hq: { revision: number } };
    if (hq.hq.revision < state.revision) {
      assert(
        got.status === 400 && errorCode(got) !== null,
        "revisions-only-go-forward",
        `a tick at revision ${hq.hq.revision} after revision ${state.revision} was answered ${got.status}`,
      );
      return;
    }
    assert(
      got.status === 200,
      "establish-tick-accepted",
      `a tick was answered ${got.status}: ${JSON.stringify(got.body)}`,
    );
    const tick = tickReply(got);
    if (tick === null) return;
    state.acked = Math.max(state.acked ?? -1, call.body["tick_id"] as number);
    // The receipts this tick carried closed the selections they named.
    const receipted = (call.body["command_results"] ?? []) as Array<{ command_id: string }>;
    if (receipted.length > 0) {
      for (const done of state.toReceipt) {
        // The game creates the Establish task: the next tick shows it.
        if (done.option === "establish:1" && !state.building) {
          state.building = true;
          if (state.granted) state.wakes += 1;
        }
      }
      state.toReceipt = [];
      state.pending = false;
      if (state.granted) state.wakes += 1;
    }
    const expect = state.expect;
    state.expect = null;
    if (expect !== null && expect.revision === state.revision && selectable(state, expect.option)) {
      assert(
        tick.commands.some(
          (command) =>
            command.type === "select_hq_task" && command.params["option_id"] === expect.option,
        ),
        "chosen-option-sent-through-activity-churn",
        `the model chose ${expect.option} at revision ${expect.revision}, still selectable, and the tick reply carried ${JSON.stringify(tick.commands)}`,
      );
    }
    for (const command of tick.commands) {
      const option = command.params["option_id"] as string;
      const revision = command.params["revision"] as number;
      assert(
        command.type === "select_hq_task" && state.chosen.includes(option),
        "only-shown-choices-sent",
        `${command.type} ${option} went out; the model chose ${JSON.stringify(state.chosen)} from what it was shown`,
      );
      assert(
        revision === state.revision && selectable(state, option),
        "one-establish-at-a-time-sent",
        `select ${option} at revision ${revision} went out; the game is at ${state.revision} with ${state.options}${state.building ? " and an Establish task live" : ""}`,
      );
      state.toReceipt.push({ id: command.command_id, option });
      state.pending = true;
    }
  },
});
