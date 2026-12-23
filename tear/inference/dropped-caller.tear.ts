// Pass 1. A caller that goes away (`PRODUCT.md` 4.5, `services/inference/README.md`
// "Idempotency"): the Commander's request is dropped while the model is still
// answering, as when its Durable Object restarts, and the Commander asks again
// under the same `request_id`.
//
// - answer-kept: the call goes on and is made once: the repeat gets its
//   answer, whether the call is still out or has ended.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const KINDS = ["classify", "decide"] as const;
type Kind = (typeof KINDS)[number];

const TIER = { classify: "stavka/sergeant", decide: "stavka/commander" } as const;
const TOKENS = {
  classify: { input_tokens: 700, output_tokens: 0 },
  decide: { input_tokens: 700, output_tokens: 90 },
} as const;
/** The caller is gone well before the model answers. */
const DROP_MS = 150;
const ANSWER_MS = 500;

type Act =
  | { readonly op: "drop"; readonly kind: Kind }
  /** Long enough for the dropped request's call to end. */
  | { readonly op: "wait" }
  /** The dropped request once more. */
  | { readonly op: "again" };

interface State {
  sent: number;
  /** The dropped request nobody has asked for again. */
  open: { readonly kind: Kind; readonly id: string; readonly waited: boolean } | null;
}

const body = (kind: Kind, id: string) => ({
  request_id: id,
  tier: TIER[kind],
  deadline_ms: 5000,
  ...(kind === "classify"
    ? {
        state: { marker: id },
        questions: { clear: { type: "noul", text: "Is the objective clear?" } },
      }
    : {
        instructions: "Answer with an object whose `ok` is true.",
        input: { marker: id },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
      }),
});

const answer = (kind: Kind) => ({
  status: 200,
  delayMs: ANSWER_MS,
  json:
    kind === "classify"
      ? {
          model: "jev-1.13.0",
          answers: { clear: { type: "noul", noul: 0.4 } },
          usage: TOKENS.classify,
        }
      : {
          content: [{ type: "text", text: '{"ok": true}' }],
          stop_reason: "end_turn",
          usage: TOKENS.decide,
        },
});

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-dropped-caller",
  maxSteps: 9,
  hosts: { inference },
  state: () => ({ sent: 0, open: null }),
  choices({ state: { open } }): Choice<Act>[] {
    if (open === null) return KINDS.map((kind) => choice<Act>({ op: "drop", kind }));
    return [choice<Act>({ op: "again" }), ...(open.waited ? [] : [choice<Act>({ op: "wait" })])];
  },
  act(w, action) {
    const { state } = w;
    if (action.op === "drop") {
      state.sent += 1;
      const id = `{trial}-dropped-${state.sent}`;
      state.open = { kind: action.kind, id, waited: false };
      w.hosts.inference.send({
        as: "inference",
        method: "POST",
        path: `/v1/${action.kind}`,
        giveUpAfterMs: DROP_MS,
        upstream: [{ contains: id, answer: answer(action.kind) }],
        body: body(action.kind, id),
      } satisfies Call);
      return;
    }
    if (state.open === null) return;
    const { kind, id } = state.open;
    if (action.op === "wait") {
      state.open = { kind, id, waited: true };
      w.hosts.inference.send({ as: "wait", ms: 2 * ANSWER_MS });
      return;
    }
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: `/v1/${kind}`,
      marker: id,
      body: body(kind, id),
    } satisfies Call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const reply = raw as Reply;
    const { open } = w.state;
    if (call.as !== "inference" || open === null) return;
    if (call.giveUpAfterMs !== undefined) {
      expect(reply.status, "dropped").toEqual(0);
      return;
    }
    const { status, usage } = reply.body as { status: string; usage?: unknown };
    expect({ status, usage, calls: reply.upstream.length }, "answer-kept").toEqual({
      status: "ok",
      usage: TOKENS[open.kind],
      calls: 1,
    });
    w.state.open = null;
  },
  check() {},
});
