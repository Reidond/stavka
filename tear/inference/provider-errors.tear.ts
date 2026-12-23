// Pass 1. What a provider's error becomes (`services/inference/README.md`,
// "Decisions": Statuses, Observed provider state): the Commander decides on
// `stavka/commander`, mapped to an Anthropic model, and the provider answers
// with an error the test draws.
//
// - A rate limit (429) is `limited` with `reason: "rate_limit"`, an empty
//   balance (402 `billing_error`) is `limited` with `reason: "usage"`, a
//   rejected key (401) is `unauthenticated`: bare, or behind the gateway's
//   generic code. A provider fault (500, 529) is `failed`. None is asked again.
// - The Models page's provider line shows the outcome of the last call.
import { type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const ANSWERS = [
  "ok",
  "rate",
  "rate-coded",
  "balance",
  "balance-coded",
  "key",
  "key-coded",
  "fault",
  "overloaded",
] as const;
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

const RATE = anthropicError("rate_limit_error", "This request would exceed your rate limit.");
const REJECTED = anthropicError("authentication_error", "invalid x-api-key");

/** As the region refusal arrived: the provider's body behind the generic code. */
const coded = (body: unknown): string => `AiGatewayError: 7003: ${JSON.stringify(body)}`;

const UPSTREAM: Record<
  Answer,
  { status: number; json?: unknown; text?: string; wellFormed?: true }
> = {
  ok: { status: 200, wellFormed: true },
  rate: { status: 429, json: RATE },
  "rate-coded": { status: 429, text: coded(RATE) },
  balance: { status: 402, json: BILLING },
  "balance-coded": { status: 402, text: coded(BILLING) },
  key: { status: 401, json: REJECTED },
  "key-coded": { status: 401, text: coded(REJECTED) },
  fault: { status: 500, json: anthropicError("api_error", "Internal server error") },
  overloaded: { status: 529, text: coded(anthropicError("overloaded_error", "Overloaded")) },
};

/** The result's `status` and `reason`, and the provider line after it. */
const EXPECTED: Record<Answer, { result: [string, string | null]; provider: string }> = {
  ok: { result: ["ok", null], provider: "ok" },
  rate: { result: ["limited", "rate_limit"], provider: "limited" },
  "rate-coded": { result: ["limited", "rate_limit"], provider: "limited" },
  balance: { result: ["limited", "usage"], provider: "limited" },
  "balance-coded": { result: ["limited", "usage"], provider: "limited" },
  key: { result: ["unauthenticated", null], provider: "unauthenticated" },
  "key-coded": { result: ["unauthenticated", null], provider: "unauthenticated" },
  fault: { result: ["failed", null], provider: "failed" },
  overloaded: { result: ["failed", null], provider: "failed" },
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
    expect([reply.status, reply.upstream.length], "answered-after-one-call").toEqual([200, 1]);
    if ((answer === "rate-coded" || answer === "key-coded") && body.status === "failed") {
      knownBug("provider-error-behind-a-generic-code", {
        issue: "https://github.com/Reidond/stavka/issues/186",
      });
    }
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
