// Pass 1. A selection the owner closes (`packages/commander-api/README.md`,
// "`order` is what happened to the command"): the game was sent a native task
// and has not answered yet when the owner renews the grant, revokes it or
// switches the mode. The Commander closed the order, so the owner's view may
// not say the addon answered it, and what the game says of it later is kept.
// The first grant pays for one request (`PRODUCT.md` section 5.3): its choice
// is sent, and the session keeps the seat until the game has answered, because
// the addon refuses a selection once a reply is not in `llm`.
import { assert, choice, type Choice, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, type Detail, fullTick, tickReply } from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";

type Act =
  | { readonly op: "connect" }
  /** `silent`: the game has not answered the selection yet. */
  | { readonly op: "tick"; readonly silent: boolean }
  | { readonly op: "grant" }
  | { readonly op: "answer"; readonly call: string }
  | { readonly op: "revoke" }
  | { readonly op: "mode-rule" };

interface State {
  /** Marks this trial's option: the provider also sees calls of an earlier trial's session. */
  nonce: string;
  connected: boolean;
  granted: boolean;
  next: number;
  acked: number | null;
  /** The general chose the task. */
  chosen: boolean;
  /** The selection the game was sent, and whether an owner change came before its receipt. */
  sent: string | null;
  closed: boolean;
  /** The game's receipt for it was acknowledged. */
  receipted: boolean;
}

const EPOCH = 1;
const TASK = "USSR_SeizeCampaignMilitaryBase_1";

const seat = (nonce: string) => ({
  revision: 0,
  seat: "vacant",
  options: [
    { option_id: "seize:1", kind: "seize", target_id: "base-AirportNorth", label: `Base ${nonce}` },
  ],
});

const SELECTION = {
  content: [
    {
      type: "text",
      text: JSON.stringify({
        intent: "Give the faction a base to take.",
        option_id: "seize:1",
        reason: "Closest legal option.",
      }),
    },
  ],
  stop_reason: "end_turn",
  usage: { input_tokens: 10, output_tokens: 10 },
};

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-closed-selection",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    granted: false,
    next: 0,
    acked: null,
    chosen: false,
    sent: null,
    closed: false,
    receipted: false,
  }),
  // Up to the selection there is one way to go; from then on the owner and the game race.
  choices: (w): Choice<Act>[] => {
    const { state } = w;
    if (!state.connected) return [choice<Act>({ op: "connect" })];
    if (!state.granted) return [choice<Act>({ op: "grant" })];
    const open = w.calls
      .filter((call) => JSON.stringify(call.body).includes(state.nonce))
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 3));
    if (state.sent === null) return [choice<Act>({ op: "tick", silent: true }), ...open];
    return [
      choice<Act>({ op: "tick", silent: false }, 2),
      choice<Act>({ op: "tick", silent: true }, 2),
      choice<Act>({ op: "grant" }, 2),
      choice<Act>({ op: "revoke" }),
      choice<Act>({ op: "mode-rule" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    switch (action.op) {
      case "connect":
        return send({ as: "game", call: "connect", body: { ...connect(EPOCH), hq_mode: true } });
      case "answer":
        state.chosen = true;
        w.services["llm"]?.reply(action.call, reply.json(200, SELECTION));
        return;
      case "grant":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/grant",
          body: {
            mission_epoch: EPOCH,
            request_budget: state.granted ? 4 : 1,
            expires_in_ms: 600_000,
          },
        });
      case "revoke":
        return send({ as: "operator", method: "DELETE", path: "{session}/grant" });
      case "mode-rule":
        return send({
          as: "operator",
          method: "PUT",
          path: "{session}/mode",
          body: { mode: "rule" },
        });
      case "tick": {
        const tickId = state.next;
        state.next += 1;
        const receipts =
          state.sent === null || state.receipted || action.silent
            ? []
            : [{ command_id: state.sent, status: "completed" as const, reason: TASK }];
        if (state.acked === null) {
          const full = fullTick({ epoch: EPOCH, tickId, groups: [], receipts });
          return send({
            as: "game",
            call: "tick",
            body: { ...full, snapshot: { ...full.snapshot, hq: seat(state.nonce) } },
          });
        }
        const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked, receipts });
        return send({
          as: "game",
          call: "tick",
          body: { ...delta, changes: { ...delta.changes, hq: seat(state.nonce) } },
        });
      }
    }
  },
  reply(w, sent, answer) {
    const { state } = w;
    const call = sent.action as Call;
    const got = answer as { status: number; body: unknown };
    if (call.as === "operator") {
      if (got.status !== 200) return;
      state.granted = true;
      if (state.sent !== null && !state.receipted) state.closed = true;
      return;
    }
    if (call.as !== "game") return;
    if (call.call === "connect") {
      state.connected = got.status === 200;
      return;
    }
    const tick = tickReply(got);
    if (tick === null) return;
    state.acked = call.body["tick_id"] as number;
    if ((call.body["command_results"] as unknown[]).length > 0) state.receipted = true;
    state.sent ??= tick.commands[0]?.command_id ?? null;
    assert(
      !state.chosen || state.sent !== null,
      "the-last-paid-choice-is-sent",
      `the grant's one request chose a task, and the next reply, in ${tick.commander_status.mode}, does not carry it`,
    );
    assert(
      state.sent === null ||
        state.closed ||
        state.receipted ||
        tick.commander_status.mode === "llm",
      "the-seat-is-kept-until-the-game-answers",
      `the game has not answered ${state.sent} yet, and a reply gives the seat back: ${tick.commander_status.mode}`,
    );
  },
  check(w) {
    const { state } = w;
    if (state.sent === null) return;
    const detail = w.snapshots.stavka.detail as Detail | null;
    const order = detail?.receipts.find((entry) => entry.command_id === state.sent)?.order;
    if (!state.closed) {
      if (!state.receipted) return;
      assert(
        order?.state === "completed" && order.answer?.reason === TASK,
        "answer-is-the-games",
        `the game completed ${state.sent}, and the owner's view shows ${JSON.stringify(order ?? null)}`,
      );
      return;
    }
    assert(
      order?.state === "expired" && order.answer === null,
      "closed-selection-has-no-answer",
      `the owner's change closed ${state.sent} before the game answered, and the owner's view shows ${JSON.stringify(order ?? null)}`,
    );
    assert(
      !state.receipted ||
        (detail?.unmatched_receipts ?? []).some((late) => late.command_id === state.sent),
      "late-receipt-is-kept",
      `the game's late receipt for ${state.sent} is not in the owner's view`,
    );
  },
});
