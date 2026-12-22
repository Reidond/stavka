// Pass 1. What a provider's error becomes (`services/inference/README.md`,
// "Decisions": Statuses, Observed provider state): the Commander decides on
// `stavka/commander`, mapped to an Anthropic model, and the provider answers
// with an error the test draws.
//
// - A rate limit (429) is `limited` with `reason: "rate_limit"`. An empty
//   balance (402 `billing_error`, bare or behind a generic gateway code) is
//   `limited` with `reason: "usage"`. A rejected key (401) is
//   `unauthenticated`, a provider fault (500) is `failed`. None is asked again.
// - The Models page's provider line shows the outcome of the last call.
import { type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const ANSWERS = ["ok", "rate", "balance", "balance-coded", "key", "fault"] as const;
type Answer = (typeof ANSWERS)[number];

interface Act {
  readonly op: "decide";
  readonly answer: Answer;
}

interface State {
  sent: number;
  /** What the provider line has to show: the outcome of the last call. */
  last: string | null;
}

const anthropicError = (type: string, message: string) => ({
  type: "error",
  error: { type, message },
});

const BILLING = anthropicError(
  "billing_error",
  "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
);

const UPSTREAM: Record<
  Answer,
  { status: number; json?: unknown; text?: string; wellFormed?: true }
> = {
  ok: { status: 200, wellFormed: true },
  rate: {
    status: 429,
    json: anthropicError("rate_limit_error", "This request would exceed your rate limit."),
  },
  balance: { status: 402, json: BILLING },
  // As the region refusal arrived: the provider's body behind the generic code.
  "balance-coded": { status: 402, text: `AiGatewayError: 7003: ${JSON.stringify(BILLING)}` },
  key: { status: 401, json: anthropicError("authentication_error", "invalid x-api-key") },
  fault: { status: 500, json: anthropicError("api_error", "Internal server error") },
};

/** The result's `status` and `reason`, and the provider line after it. */
const EXPECTED: Record<Answer, { result: [string, string | null]; provider: string }> = {
  ok: { result: ["ok", null], provider: "ok" },
  rate: { result: ["limited", "rate_limit"], provider: "limited" },
  balance: { result: ["limited", "usage"], provider: "limited" },
  "balance-coded": { result: ["limited", "usage"], provider: "limited" },
  key: { result: ["unauthenticated", null], provider: "unauthenticated" },
  fault: { result: ["failed", null], provider: "failed" },
};

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-provider-errors",
  maxSteps: 10,
  hosts: { inference },
  state: () => ({ sent: 0, last: null }),
  choices(): Choice<Act>[] {
    return [generated("decide", g.object({ op: "decide" as const, answer: g.element(ANSWERS) }))];
  },
  act(w, action) {
    w.state.sent += 1;
    const id = `{trial}-error-${w.state.sent}`;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/decide",
      marker: id,
      // Every call of the request gets this answer, so a retry would show.
      upstream: [{ contains: id, times: 0, answer: UPSTREAM[action.answer] }],
      body: {
        request_id: id,
        tier: "stavka/commander",
        instructions: "Answer with an object whose `ok` is true.",
        input: { marker: id, answer: action.answer },
        output_schema: {
          type: "object",
          properties: { ok: { type: "boolean" } },
          required: ["ok"],
        },
        deadline_ms: 5000,
      },
    } satisfies Call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const reply = raw as Reply;
    if (call.as !== "inference") return;
    const { answer } = (call.body as { input: { answer: Answer } }).input;
    const body = reply.body as { status: string; reason?: string };
    const expected = EXPECTED[answer];
    // An empty balance reads as a failing provider today.
    if (expected.result[1] === "usage" && body.status === "failed") {
      knownBug("empty-balance-reads-failed", { issue: "#136" });
    }
    expect([reply.status, reply.upstream.length], "answered-after-one-call").toEqual([200, 1]);
    expect([body.status, body.reason ?? null], "status-for-provider-error").toEqual(
      expected.result,
    );
    w.state.last = expected.provider;
  },
  check(w) {
    if (w.state.last === null) return;
    expect(w.snapshots.inference.providers["anthropic"], "provider-line").toEqual(w.state.last);
  },
});
