// Pass 1. A caller that goes away (`PRODUCT.md` 4.5, `services/inference/README.md`
// "Idempotency"): the Commander's request is dropped while the model is still
// answering, as when its Durable Object restarts, and the Commander asks again
// under the same `request_id`. Or the owner closes the Models page while it probes
// a model. A late alarm may not have sent the call yet when its caller goes.
//
// - answer-kept: the repeat gets an answer, whether the call is still out or has
//   ended, and one call is made for both requests.
// - counted: the day's usage has every call at what the provider charged for it,
//   whoever was there to read the answer.
import { type Choice, choice, expect, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const KINDS = ["classify", "decide"] as const;
type Kind = (typeof KINDS)[number];

const TOKENS = 700;
/** What Jev costs per token, in nano-dollars. */
const JEV_NANO_USD = 42;

const TIER = { classify: "stavka/sergeant", decide: "stavka/commander" } as const;

/** The caller is gone well before the model answers. */
const DROP_MS = 150;
const ANSWER_MS = 500;
/** An alarm this late sends the call when its caller has gone. */
const LATE_MS = 400;

type Act =
  | { readonly op: "drop"; readonly kind: Kind | "probe"; readonly late: boolean }
  /** Long enough for the dropped request's call to end. */
  | { readonly op: "wait" }
  /** The dropped request once more. */
  | { readonly op: "again" };

interface State {
  sent: number;
  /** The dropped request nobody has asked for again. */
  open: { readonly kind: Kind | "probe"; readonly id: string; readonly waited: boolean } | null;
  /** The calls and probes that have ended. */
  calls: number;
  probes: number;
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

const answer = (kind: Kind | "probe") => ({
  status: 200,
  delayMs: ANSWER_MS,
  json:
    kind === "decide"
      ? {
          content: [{ type: "text", text: '{"ok": true}' }],
          stop_reason: "end_turn",
          usage: { input_tokens: TOKENS, output_tokens: 90 },
        }
      : {
          model: "jev-1.13.0",
          answers: { clear: { type: "noul", noul: 0.4 } },
          usage: { input_tokens: TOKENS, output_tokens: 0 },
        },
});

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-dropped-caller",
  maxSteps: 9,
  hosts: { inference },
  state: () => ({ sent: 0, open: null, calls: 0, probes: 0 }),
  choices({ state: { open } }): Choice<Act>[] {
    if (open === null) {
      return [...KINDS, "probe" as const].flatMap((kind) =>
        [false, true].map((late) => choice<Act>({ op: "drop", kind, late })),
      );
    }
    if (open.kind === "probe") return [choice<Act>({ op: "wait" })];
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
        ...(action.late ? { lateAlarmMs: LATE_MS } : {}),
        ...(action.kind === "probe"
          ? {
              upstream: [{ model: "typesafe/jev", answer: answer("probe") }],
              body: { operation: "classify", model: "typesafe/jev-1.13.0" },
            }
          : {
              upstream: [{ contains: id, answer: answer(action.kind) }],
              body: body(action.kind, id),
            }),
      } satisfies Call);
      return;
    }
    if (state.open === null) return;
    const { kind, id } = state.open;
    if (action.op === "wait") {
      state.open = kind === "probe" ? null : { kind, id, waited: true };
      if (kind === "probe") state.probes += 1;
      w.hosts.inference.send({ as: "wait", ms: 2 * ANSWER_MS });
      return;
    }
    if (kind === "probe") return;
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
    const { status } = reply.body as { status: string };
    expect({ status, calls: reply.upstream.length }, "answer-kept").toEqual({
      status: "ok",
      calls: 1,
    });
    w.state.open = null;
    w.state.calls += 1;
  },
  check(w) {
    const { open, calls, probes } = w.state;
    if (open !== null) return;
    const { usage, probes: probed, lost } = w.snapshots.inference;
    const rows = Object.values(usage);
    expect(
      {
        calls: rows.reduce((sum, row) => sum + row.calls, 0),
        tokens: rows.reduce((sum, row) => sum + row.input_tokens, 0),
        probes: [probed.calls, probed.spend_nano_usd],
        lost: lost.calls,
      },
      "counted",
    ).toEqual({
      calls,
      tokens: calls * TOKENS,
      probes: [probes, probes * TOKENS * JEV_NANO_USD],
      lost: 0,
    });
  },
});
