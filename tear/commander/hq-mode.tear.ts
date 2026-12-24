// Pass 1. The native HQ path (`packages/protocol/README.md`, "The native
// commander seat"): a game that connected with `hq_mode` gets no squad
// command ever, and a `select_hq_task` only names an option the game listed,
// at the very revision it listed it, with the seat the AI's. The other way
// round: a model answer that picks a legal option goes out with the next tick,
// and its completed receipt shows in the owner's view with the native task id.
// The model is shown, with each option, what the map says of its base: the
// status and the distance from the nearest base held. A base the enemy is
// capturing is still held; once taken it is not, though the faction's own
// soldiers there keep it `contested`. While a player holds the seat no model
// is asked.
import { assert, choice, type Choice, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import {
  connect,
  deltaTick,
  type Detail,
  errorCode,
  fullTick,
  OBJECTIVES,
  tickReply,
} from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";

/**
 * The model calls of the native-seat decision: their input carries the seat's
 * `pending_selections` and the `revision` it was shown. The fake provider also
 * sees calls a session of an earlier trial still makes (its debrief after the
 * trial's closing disconnect); they are not this session's.
 */
const hqCalls = <C extends { readonly body: unknown }>(calls: ReadonlyArray<C>): C[] =>
  calls.filter(
    (call) =>
      /pending_selections/.test(JSON.stringify(call.body)) && shownRevision(call.body) !== null,
  );

const taskId = (commandId: string) => `USSR_SeizeCampaignMilitaryBase_${commandId}`;

/** The `revision` of the `hq` a model call was shown, from its prompt. */
const shownRevision = (body: unknown): number | null => {
  const match = /revision\\*":(\d+)/.exec(JSON.stringify(body));
  return match === null ? null : Number(match[1]);
};

/** The options a model call was shown: its situation is the user message. */
const shownOptions = (body: unknown): Array<Record<string, unknown>> => {
  const content = (body as { inputs?: { messages?: { content?: unknown }[] } } | null)?.inputs
    ?.messages?.[0]?.content;
  if (typeof content !== "string") return [];
  return (JSON.parse(content) as { options?: Array<Record<string, unknown>> }).options ?? [];
};

/**
 * The one base the faction starts with, the first of `OBJECTIVES`: its own,
 * its own while something captures it, or the enemy's with its soldiers near.
 */
type Home = "ours" | "capturing" | "taken";

const homeBase = (home: Home) => ({
  ...OBJECTIVES[0],
  status: home === "ours" ? "friendly" : "contested",
  capture_progress: { ours: 1, capturing: 0.6, taken: 0 }[home],
});

/** What the game's map says of a base to seize, with or without a base held to measure from. */
const mapSays = (targetId: unknown, held: boolean | undefined) => {
  const [home] = OBJECTIVES;
  const target = OBJECTIVES.find((base) => base.id === targetId);
  if (target === undefined) return null;
  const metres = Math.hypot(
    target.position[0] - home.position[0],
    target.position[2] - home.position[2],
  );
  return {
    target_status: target.status,
    ...(held === true ? { distance_meters: Math.round(metres) } : {}),
  };
};

type Seat = "vacant" | "player";
type Options = ReadonlyArray<"seize:1" | "seize:2">;

type Act =
  | { readonly op: "tick"; readonly seat: Seat; readonly options: Options; readonly home: Home }
  | { readonly op: "grant"; readonly budget: number }
  | { readonly op: "revoke" }
  | { readonly op: "answer"; readonly call: string; readonly option: string | null };

interface Hq {
  readonly revision: number;
  readonly seat: Seat;
  readonly options: Options;
  readonly home: Home;
  /** The home base is the faction's: `capturing` is the enemy's capture if it was, its own if not. */
  readonly held: boolean;
}

interface State {
  connected: boolean;
  /**
   * Owner changes the Commander accepted (grants and revokes), and the count
   * when each model call was first seen; `granted` while a grant stands.
   */
  grants: number;
  granted: boolean;
  /** Options the model chose, with the owner change count of the call that chose each. */
  chosen: Array<{ readonly option: string; readonly owner: number }>;
  /** Selections an owner change closed before the game answered them. */
  voided: string[];
  seenAt: Record<string, number>;
  /**
   * The tick in flight was sent while a model call of the current grant was
   * open or a selection was unanswered: its reply must keep the seat (`llm`),
   * whatever is left of the budget.
   */
  holding: boolean;
  /** Selections of the last reply: the next tick completes them. */
  toReceipt: string[];
  /** Receipts the last tick carried, to find in the owner's view. */
  receipted: string[];
  /** An answer that must go out with the next tick, if the seat and options still allow it. */
  expect: { readonly option: string; readonly revision: number } | null;
  next: number;
  acked: number | null;
  hq: Hq;
  /** Every `hq` the game reported, by revision. */
  reported: Record<number, Hq>;
  round: { step: number; answers: boolean };
}

const EPOCH = 1;

const hqOf = (hq: Hq) => ({
  revision: hq.revision,
  seat: hq.seat,
  options: hq.options.map((id) => ({
    option_id: id,
    kind: "seize",
    target_id: id === "seize:1" ? "base-AirportNorth" : "base-Farm",
    label: id === "seize:1" ? "Airport Base" : "Farm",
  })),
});

const answerText = (option: string | null) =>
  JSON.stringify({
    intent: "Give the faction a base to take.",
    ...(option === null ? {} : { option_id: option }),
    reason: "Closest legal option.",
  });

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-mode",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    connected: false,
    grants: 0,
    granted: false,
    chosen: [],
    voided: [],
    seenAt: {},
    holding: false,
    toReceipt: [],
    receipted: [],
    expect: null,
    next: 0,
    acked: null,
    hq: { revision: 0, seat: "vacant", options: ["seize:1"], home: "ours", held: false },
    reported: {},
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "tick", seat: "vacant", options: ["seize:1"], home: "ours" }, 3),
      choice<Act>({ op: "tick", seat: "vacant", options: ["seize:1", "seize:2"], home: "ours" }, 2),
      choice<Act>({ op: "tick", seat: "vacant", options: ["seize:1"], home: "capturing" }, 2),
      choice<Act>({ op: "tick", seat: "vacant", options: ["seize:1"], home: "taken" }, 1),
      choice<Act>({ op: "tick", seat: "player", options: ["seize:1"], home: "ours" }, 5),
      choice<Act>({ op: "grant", budget: 4 }, 2),
      choice<Act>({ op: "grant", budget: 1 }, 2),
      choice<Act>({ op: "revoke" }, 1),
    ];
    for (const call of hqCalls(w.calls)) {
      out.push(choice<Act>({ op: "answer", call: call.id, option: "seize:1" }, 3));
      out.push(choice<Act>({ op: "answer", call: call.id, option: "seize:2" }, 1));
      out.push(choice<Act>({ op: "answer", call: call.id, option: null }, 1));
    }
    return out;
  },
  act(w, action) {
    const { state } = w;
    for (const call of hqCalls(w.calls)) {
      if (state.seenAt[call.id] !== undefined) continue;
      state.seenAt[call.id] = state.grants;
      const { held, seat } = state.reported[shownRevision(call.body) ?? -1] ?? {};
      assert(
        seat !== "player",
        "no-model-is-asked-for-a-seat-a-player-holds",
        `${call.id} asks the model about revision ${String(shownRevision(call.body))}, in which a player holds the seat`,
      );
      for (const option of shownOptions(call.body)) {
        const { target_status, distance_meters } = option;
        assert(
          JSON.stringify({ target_status, distance_meters }) ===
            JSON.stringify(mapSays(option["target_id"], held)),
          "option-shows-its-base",
          `the model was shown ${JSON.stringify(option)}; the map says ${JSON.stringify(mapSays(option["target_id"], held))}`,
        );
      }
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      const open = w.calls.find((call) => call.id === action.call);
      const revision = open === undefined ? null : shownRevision(open.body);
      const listed = revision === null ? undefined : state.reported[revision];
      if (action.option !== null) {
        state.chosen.push({ option: action.option, owner: state.seenAt[action.call] ?? -1 });
      }
      state.expect =
        action.option !== null &&
        revision !== null &&
        revision === state.hq.revision &&
        listed?.seat === "vacant" &&
        listed.options.includes(action.option as never) &&
        state.seenAt[action.call] === state.grants &&
        state.granted &&
        state.toReceipt.length === 0
          ? { option: action.option, revision }
          : null;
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
      send({ as: "game", call: "connect", body: { ...connect(EPOCH), hq_mode: true } });
      return;
    }
    if (action.op === "revoke") {
      send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      return;
    }
    if (action.op === "grant") {
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: EPOCH, request_budget: action.budget, expires_in_ms: 600_000 },
      });
      return;
    }
    const changed =
      action.seat !== state.hq.seat ||
      action.options.join() !== state.hq.options.join() ||
      action.home !== state.hq.home;
    state.hq = {
      revision: state.hq.revision + (changed ? 1 : 0),
      seat: action.seat,
      options: action.options,
      home: action.home,
      held: action.home === "ours" || (action.home === "capturing" && state.hq.held),
    };
    state.reported[state.hq.revision] = state.hq;
    const tickId = state.next;
    state.next += 1;
    const hq = hqOf(state.hq);
    const home = homeBase(state.hq.home);
    const receipts = state.toReceipt.map((id) => ({
      command_id: id,
      status: "completed" as const,
      reason: taskId(id),
    }));
    state.receipted = state.toReceipt;
    state.toReceipt = [];
    const body =
      state.acked === null
        ? (() => {
            const full = fullTick({ epoch: EPOCH, tickId, groups: [], receipts });
            return {
              ...full,
              snapshot: { ...full.snapshot, objectives: [home, ...OBJECTIVES.slice(1)], hq },
            };
          })()
        : (() => {
            const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked, receipts });
            return { ...delta, changes: { ...delta.changes, objectives_upserted: [home], hq } };
          })();
    state.holding =
      state.granted &&
      (receipts.length === 0
        ? hqCalls(w.calls).some((open) => state.seenAt[open.id] === state.grants)
        : false);
    send({ as: "game", call: "tick", body });
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "operator") {
      if (got.status === 200) {
        state.grants += 1;
        state.granted = call.method === "PUT";
        // Sent and unanswered selections are closed by the owner's change.
        state.voided.push(...state.toReceipt);
      }
      // A grant or revoke, accepted or not, may void the selection the answer made.
      state.expect = null;
      return;
    }
    if (call.as !== "game" || call.call !== "tick") return;
    assert(
      errorCode(got) === null,
      "hq-tick-not-refused",
      `an hq tick was refused: ${JSON.stringify(got.body)}`,
    );
    assert(got.status === 200, "hq-tick-accepted", `an hq tick was answered ${got.status}`);
    const tick = tickReply(got);
    if (tick === null) return;
    state.acked = Math.max(state.acked ?? -1, call.body["tick_id"] as number);
    assert(
      !state.holding || tick.commander_status.mode === "llm",
      "seat-held-while-deciding",
      `a tick sent while the grant's model call was open was answered in ${tick.commander_status.mode}`,
    );
    // An hq epoch asks how the game and its tasks ended, for what the seat is told and for why
    // it has no option, never for a squad report.
    const config = (got.body as { config_updates?: unknown }).config_updates;
    assert(
      JSON.stringify(config) ===
        JSON.stringify({
          report_outcome: true,
          report_ended_tasks: true,
          report_hq_facts: true,
          report_no_option: true,
        }),
      "hq-asks-no-squad-reports",
      `an hq reply asked for ${JSON.stringify(config)}`,
    );
    const detail = w.snapshots.stavka.detail as
      | (Detail & { summary: { hq_mode?: boolean }; hq?: { revision: number } })
      | null;
    assert(
      detail !== null &&
        detail.summary.hq_mode === true &&
        detail.hq?.revision === state.hq.revision,
      "owner-sees-the-seat",
      `the owner's view shows hq_mode ${String(detail?.summary.hq_mode)}, hq revision ${String(detail?.hq?.revision)}; the game is at ${state.hq.revision}`,
    );
    for (const id of state.receipted) {
      const row = detail?.receipts.find((receipt) => receipt.command_id === id);
      if (state.voided.includes(id)) {
        assert(
          row?.status === "failed" &&
            row.reason === "hq_grant_ended" &&
            (detail?.unmatched_receipts ?? []).some(
              (late) => late.command_id === id && late.status === "completed",
            ),
          "closed-selection-keeps-late-receipt",
          `the selection ${id} closed by the owner shows as ${JSON.stringify(row ?? null)}, its late receipt ${JSON.stringify((detail?.unmatched_receipts ?? []).filter((late) => late.command_id === id))}`,
        );
        continue;
      }
      assert(
        row?.status === "completed" && row.reason === taskId(id),
        "native-outcome-shown",
        `the completed selection ${id} shows as ${JSON.stringify(row ?? null)}`,
      );
    }
    state.receipted = [];
    const expect = state.expect;
    state.expect = null;
    if (
      expect !== null &&
      state.hq.revision === expect.revision &&
      state.hq.seat === "vacant" &&
      state.hq.options.includes(expect.option as never)
    ) {
      assert(
        tick.commands.some(
          (command) =>
            command.type === "select_hq_task" && command.params["option_id"] === expect.option,
        ),
        "legal-choice-is-sent",
        `the model chose ${expect.option} at revision ${expect.revision}, still legal, and the tick reply carried ${JSON.stringify(tick.commands)}`,
      );
    }
    assert(
      tick.commands.length === 0 || tick.commander_status.mode === "llm",
      "select-only-with-the-seat",
      `a reply in ${tick.commander_status.mode} carried ${tick.commands.length} command(s)`,
    );
    for (const command of tick.commands) {
      state.toReceipt.push(command.command_id);
      assert(
        command.type === "select_hq_task",
        "hq-only-selects",
        `an hq epoch was sent ${command.type}`,
      );
      const revision = command.params["revision"] as number;
      assert(
        state.chosen.some(
          (choice) =>
            choice.option === command.params["option_id"] && choice.owner === state.grants,
        ),
        "select-chosen-under-current-grant",
        `select ${String(command.params["option_id"])} went out, but no answer under the current grant chose it`,
      );
      const option = command.params["option_id"] as string;
      const listed = state.reported[revision];
      assert(
        listed !== undefined &&
          listed.seat === "vacant" &&
          listed.options.includes(option as never),
        "select-names-a-listed-option",
        `select ${option} at revision ${revision}; the game listed ${JSON.stringify(listed ?? null)}`,
      );
      // The tick that carried this reply reported the current hq: a selection
      // goes out only while it is still at the revision the model saw.
      assert(
        revision === state.hq.revision,
        "select-at-current-revision",
        `select at revision ${revision} answered a tick at revision ${state.hq.revision}`,
      );
    }
  },
});
