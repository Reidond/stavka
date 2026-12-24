// Pass 1. Calls that the gateway says it got no answer for
// (`services/inference/README.md` "Calls that time out", `PRODUCT.md` 4.5):
// AI Gateway's 2005 "Failed to get response from provider" and Workers AI's
// 3007 "Request timeout" and 3008 "Request was aborted", each thrown by the
// binding with its code. The provider has the request and may charge for it,
// as with a deadline or a lost connection. A call the platform refused before
// any model ran (3006 "Request is too large") was answered and costs nothing.
//
// - answered: a call says how it ended: Workers AI's 3007 is a `timeout`, the
//   others are `failed`.
// - no-answer-is-lost: the day's usage says of every call that ended without an
//   answer that it is lost, and counts the tier no less than the provider may
//   have charged (#416).
// - answered-costs-what-it-cost: without the lost ones, the tier's usage is
//   exactly what the provider charged for the answers; a refused call adds nothing.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const TIER = "stavka/heavy";
/** Nano-dollars per token of Opus 5.6, and the tokens of the answer the provider wrote. */
const PRICE = { input: 4_000, output: 20_000 };
const USAGE = { input_tokens: 100, output_tokens: 1500 };
const CHARGE = USAGE.input_tokens * PRICE.input + USAGE.output_tokens * PRICE.output;

/** What the platform says of a call that ended without the provider's answer, and what the caller is told. */
const NO_ANSWER = {
  "gateway-2005": {
    status: 400,
    code: 2005,
    message: "Failed to get response from provider",
    said: "failed",
  },
  "workers-ai-3007": { status: 408, code: 3007, message: "Request timeout", said: "timeout" },
  "workers-ai-3008": { status: 408, code: 3008, message: "Request was aborted", said: "failed" },
} as const;
type NoAnswer = keyof typeof NO_ANSWER;
const ENDS = ["answered", "too-large", ...(Object.keys(NO_ANSWER) as NoAnswer[])] as const;
type End = (typeof ENDS)[number];
const noAnswer = (end: End): end is NoAnswer => end in NO_ANSWER;

type Act =
  /** The owner sets the tier's cap to today's spend plus two dollars. */
  { readonly op: "cap" } | { readonly op: "decide"; readonly end: End };

interface State {
  capped: boolean;
  sent: number;
  /** How the step's call ends; `null` for a step that sends none. */
  end: End | null;
  /** The calls the provider answered, and the ones it received and nobody heard of again. */
  answered: number;
  unanswered: number;
}

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-no-answer",
  maxSteps: 6,
  hosts: { inference },
  state: () => ({ capped: false, sent: 0, end: null, answered: 0, unanswered: 0 }),
  choices: (w): Choice<Act>[] =>
    w.state.capped
      ? [
          generated<Act>(
            "decide",
            g.object({ op: "decide" as const, end: g.element(ENDS) }) as never,
          ),
        ]
      : [generated<Act>("cap", g.object({ op: "cap" as const }) as never)],
  act(w, action) {
    const { state } = w;
    state.end = action.op === "cap" ? null : action.end;
    if (action.op === "cap") {
      state.capped = true;
      w.hosts.inference.send({ as: "cap", tier: TIER, aboveUsd: 2 });
      return;
    }
    state.sent += 1;
    const id = `{trial}-no-answer-${state.sent}`;
    const { end } = action;
    const coded = (status: number, code: number, message: string) => ({
      status,
      json: { errors: [{ code, message }] },
    });
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/decide",
      marker: id,
      upstream: [
        {
          contains: id,
          answer: noAnswer(end)
            ? coded(NO_ANSWER[end].status, NO_ANSWER[end].code, NO_ANSWER[end].message)
            : end === "too-large"
              ? coded(413, 3006, "Request is too large")
              : {
                  status: 200,
                  json: {
                    content: [{ type: "text", text: '{"ok": true}' }],
                    stop_reason: "end_turn",
                    usage: USAGE,
                  },
                },
        },
      ],
      body: {
        request_id: id,
        tier: TIER,
        instructions: "Answer with an object whose `ok` is true.",
        input: { marker: id },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
        deadline_ms: 5000,
      },
    } satisfies Call);
  },
  reply(w, _sent, raw) {
    const { end } = w.state;
    if (end === null) return;
    const { status, body, upstream } = raw as Reply;
    const said = (body as { status?: string } | null)?.status;
    expect([status, upstream.length], "answered").toEqual([200, 1]);
    const ended = noAnswer(end) ? NO_ANSWER[end].said : end === "answered" ? "ok" : "failed";
    expect(said, "answered").toEqual(ended);
    if (end === "answered") w.state.answered += 1;
    if (noAnswer(end)) w.state.unanswered += 1;
  },
  check(w) {
    const { answered, unanswered } = w.state;
    const { usage, lost } = w.snapshots.inference;
    const spent = Object.entries(usage)
      .filter(([key]) => key.includes(` ${TIER} `))
      .reduce((sum, [, row]) => sum + row.spend_nano_usd, 0);
    const told = {
      lost: lost.calls,
      covered: spent >= (answered + unanswered) * CHARGE,
    };
    expect(told, "no-answer-is-lost").toEqual({ lost: unanswered, covered: true });
    expect(spent - lost.spend_nano_usd, "answered-costs-what-it-cost").toEqual(answered * CHARGE);
  },
});
