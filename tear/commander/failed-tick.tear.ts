// Pass 1. A tick that the Commander fails on (a 5xx) is sent again with the
// same body until it is answered (`packages/commander-api/README.md`, "a 5xx
// is retried with the same body"). So a tick that was not answered must have
// changed nothing: what it reported is applied by the tick that is answered,
// once and whole. Here a tick reports that an order of the rule commander
// failed, and with it an event that makes the tick fail.
//
// - a-refused-tick-changes-nothing: a command shows the game's answer only when
//   a tick that was answered 200 reported it.
// - a-failed-order-is-reissued: when the game reported that the squad's first
//   order failed, the rules give the squad its next order within three ticks.
//   One failure is reported in a trial: what the rules do with a squad whose
//   orders keep failing is theirs to decide.
//
// Known bug (#297): what a failed tick wrote before it failed stays. The
// command shows `failed` at once, and the tick that is answered then skips the
// receipt as already final: the squad's memory never learns of the failure, and
// the rules leave the squad without an order for two minutes.
import { assert, type Choice, choice, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, type Detail, fullTick, group, tickReply } from "../support/wire.ts";

const ISSUE = "https://github.com/Reidond/stavka/issues/297";

type Act =
  | { readonly op: "connect" }
  | { readonly op: "tick" }
  /** A tick reports that the squad's order failed; `breaks`: with the event the tick fails on. */
  | { readonly op: "fail"; readonly breaks: boolean }
  /** The tick that got a 5xx, with the same body, as the addon sends it again. */
  | { readonly op: "again" };

interface State {
  connected: boolean;
  next: number;
  acked: number | null;
  /** The squad's order that was sent last and has no answer of the game yet. */
  order: string | null;
  /** What the game said of each command in a tick that was answered 200. */
  reported: Record<string, string[]>;
  /** The tick that was answered 5xx last and not answered since. */
  refused: Call | null;
  /** A tick of this trial was answered 5xx. */
  failed: boolean;
  /** The game reported the failure in the tick with this id; `null` while it has not, or once the next order came. */
  owedSince: number | null;
}

const EPOCH = 1;
const SQUAD = group("g-alpha");
const REISSUE_WITHIN_TICKS = 3;

/**
 * An event about a squad the game never listed. Its id is a name every
 * JavaScript object has, which the Commander fails on after it has applied the
 * receipts of the tick (#298).
 */
const BREAKING_EVENT = {
  id: `tear:${EPOCH}:breaks`,
  type: "casualty",
  timestamp: 1_796_926_030,
  significance: "notable",
  group_id: "constructor",
  position: [1160, 1.2, 3270],
};

const stack = stavkaHost({ RULE_INTERVAL_SECONDS: "0.1" });

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-failed-tick",
  maxSteps: 12,
  hosts: { stavka: stack },
  state: () => ({
    connected: false,
    next: 0,
    acked: null,
    order: null,
    reported: {},
    refused: null,
    failed: false,
    owedSince: null,
  }),
  choices(w): Choice<Act>[] {
    const { connected, order, refused, failed, reported } = w.state;
    if (!connected) return [choice<Act>({ op: "connect" })];
    // The addon sends nothing else until the tick is answered.
    if (refused !== null) return [choice<Act>({ op: "again" })];
    const told = failed || Object.keys(reported).length > 0;
    if (order === null || told) return [choice<Act>({ op: "tick" })];
    return [
      choice<Act>({ op: "tick" }),
      choice<Act>({ op: "fail", breaks: false }, 2),
      choice<Act>({ op: "fail", breaks: true }, 4),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "connect") {
      state.connected = true;
      return send({ as: "game", call: "connect", body: connect(EPOCH) });
    }
    if (action.op === "again") {
      if (state.refused !== null) send(state.refused);
      return;
    }
    const tickId = state.next;
    state.next += 1;
    const receipts =
      action.op === "fail" && state.order !== null
        ? [
            {
              command_id: state.order,
              status: "failed" as const,
              reason: "destination_not_reached",
            },
          ]
        : [];
    const body =
      state.acked === null
        ? fullTick({ epoch: EPOCH, tickId, groups: [SQUAD], receipts })
        : deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked, receipts });
    send({
      as: "game",
      call: "tick",
      body: action.op === "fail" && action.breaks ? { ...body, events: [BREAKING_EVENT] } : body,
    });
  },
  reply(w, sent, reply) {
    const { state } = w;
    const call = sent.action as Call;
    const got = reply as { status: number; body: unknown };
    if (call.as !== "game" || call.call !== "tick") return;
    if (got.status >= 500) {
      state.refused = call;
      state.failed = true;
      return;
    }
    assert(got.status === 200, "accepted", `a tick was answered ${got.status}`);
    state.refused = null;
    const tickId = call.body["tick_id"] as number;
    state.acked = tickId;
    for (const receipt of call.body["command_results"] as {
      command_id: string;
      status: string;
    }[]) {
      (state.reported[receipt.command_id] ??= []).push(receipt.status);
      if (receipt.command_id === state.order) {
        state.order = null;
        state.owedSince = tickId;
      }
    }
    const given = (tickReply(got)?.commands ?? []).find(
      (command) => command.params["group_id"] === SQUAD.id,
    );
    if (given === undefined) return;
    state.order = given.command_id;
    state.owedSince = null;
  },
  check(w) {
    const { state } = w;
    const detail = w.snapshots.stavka.detail as Detail | null;
    if (detail === null) return;
    for (const row of detail.receipts) {
      const answer = row.order.answer;
      if (answer === null) continue;
      const reported = (state.reported[row.command_id] ?? []).includes(answer.status);
      if (!reported && state.refused !== null) {
        knownBug("a-failed-tick-is-half-applied", { issue: ISSUE });
      }
      assert(
        reported,
        "a-refused-tick-changes-nothing",
        `${row.command_id} shows the game's answer ${answer.status}; the ticks that were answered reported ${JSON.stringify(state.reported[row.command_id] ?? [])} for it`,
      );
    }
    if (state.owedSince === null || state.acked === null) return;
    const waited = state.acked - state.owedSince;
    if (waited >= REISSUE_WITHIN_TICKS && state.failed) {
      knownBug("a-failed-tick-is-half-applied", { issue: ISSUE });
    }
    assert(
      waited < REISSUE_WITHIN_TICKS,
      "a-failed-order-is-reissued",
      `${SQUAD.id} has no new order ${waited} tick(s) after the game reported that its order failed`,
    );
  },
});
