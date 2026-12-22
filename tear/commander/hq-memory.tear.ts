// Pass 1. What the native seat's model is shown of its own past
// (`recent_decisions`). The instructions say the newest decision comes first,
// and that a refusal by the game counts against an option while the newest
// decision shows it, so the order the model is told must hold: the answers it
// gave are shown last one first, none of the latest missing.
import { assert, choice, type Choice, reply, test } from "@anomaly/tear/mbt";

import { type Call, stavkaHost } from "../support/host.ts";
import { connect, deltaTick, fullTick, tickReply } from "../support/wire.ts";
import { GENERAL_ALWAYS_CALLS } from "./llm.ts";

type Act =
  | { readonly op: "tick" }
  /** Answers the open model call and creates nothing, so the next look follows at once. */
  | { readonly op: "answer"; readonly call: string };

interface State {
  /**
   * Marks this trial's option: the fake provider also sees calls a session of
   * an earlier trial still makes, which are not this session's.
   */
  nonce: string;
  connected: boolean;
  grantSent: boolean;
  next: number;
  acked: number | null;
  /** The intents answered so far, newest first. */
  answered: string[];
  /** Model calls already checked. */
  seen: string[];
  round: { step: number; answers: boolean };
}

const EPOCH = 1;

/** The intents of the decisions a call was shown, in that order; `null` for a call that is not this trial's. */
const shownIntents = (body: unknown, nonce: string): string[] | null => {
  const content = (body as { inputs?: { messages?: { content?: unknown }[] } } | null)?.inputs
    ?.messages?.[0]?.content;
  if (typeof content !== "string" || !content.includes(nonce)) return null;
  const { recent_decisions } = JSON.parse(content) as { recent_decisions?: { intent: string }[] };
  return recent_decisions?.map((decision) => decision.intent) ?? null;
};

const hqOf = (nonce: string) => ({
  revision: 1,
  seat: "vacant",
  options: [
    { option_id: "seize:1", kind: "seize", target_id: "base-Farm", label: `Seize Farm ${nonce}` },
  ],
});

const stack = stavkaHost(GENERAL_ALWAYS_CALLS);

export default test<Act, State, { stavka: typeof stack }>({
  id: "commander-hq-memory",
  maxSteps: 10,
  hosts: { stavka: stack },
  services: ["llm"],
  state: () => ({
    nonce: `t${Math.random().toString(36).slice(2, 10)}`,
    connected: false,
    grantSent: false,
    next: 0,
    acked: null,
    answered: [],
    seen: [],
    round: { step: -1, answers: false },
  }),
  choices: (w): Choice<Act>[] => [
    choice<Act>({ op: "tick" }, 1),
    ...w.calls
      .filter((call) => shownIntents(call.body, w.state.nonce) !== null)
      .map((call) => choice<Act>({ op: "answer", call: call.id }, 4)),
  ],
  act(w, action) {
    const { state } = w;
    for (const call of w.calls) {
      const intents = shownIntents(call.body, state.nonce);
      if (intents === null || state.seen.includes(call.id)) continue;
      state.seen.push(call.id);
      assert(
        (intents.length > 0 || state.answered.length === 0) &&
          intents.every((intent, index) => intent === state.answered[index]),
        "recent-decisions-newest-first",
        `the model was shown ${JSON.stringify(intents)}; it answered, newest first, ${JSON.stringify(state.answered)}`,
      );
    }
    const answers = action.op === "answer";
    if (state.round.step !== w.step) state.round = { step: w.step, answers };
    if (state.round.answers !== answers) return;
    const send = (call: Call): void => {
      w.hosts.stavka.send(call);
    };
    if (action.op === "answer") {
      const intent = `Hold, answer ${state.answered.length + 1}.`;
      state.answered.unshift(intent);
      w.services["llm"]?.reply(
        action.call,
        reply.json(200, {
          content: [{ type: "text", text: JSON.stringify({ intent }) }],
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
    if (state.acked !== null && !state.grantSent) {
      state.grantSent = true;
      send({
        as: "operator",
        method: "PUT",
        path: "{session}/grant",
        body: { mission_epoch: EPOCH, request_budget: 20, expires_in_ms: 600_000 },
      });
      return;
    }
    const tickId = state.next;
    state.next += 1;
    const hq = hqOf(state.nonce);
    const full = fullTick({ epoch: EPOCH, tickId, groups: [] });
    const delta = deltaTick({ epoch: EPOCH, tickId, sinceTick: state.acked ?? 0 });
    send({
      as: "game",
      call: "tick",
      body:
        state.acked === null
          ? { ...full, snapshot: { ...full.snapshot, hq } }
          : { ...delta, changes: { ...delta.changes, hq } },
    });
  },
  reply(w, sent, answer) {
    const call = sent.action as Call;
    if (call.as !== "game" || call.call !== "tick") return;
    const got = answer as { status: number; body: unknown };
    assert(got.status === 200, "hq-tick-accepted", `an hq tick was answered ${got.status}`);
    if (tickReply(got) !== null) w.state.acked = call.body["tick_id"] as number;
  },
});
