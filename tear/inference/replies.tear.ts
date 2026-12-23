// Pass 1. What a decision becomes and what it costs (`services/inference/README.md`
// "Repair", "Idempotency", "Spend cap", "Models"): the Commander decides on the
// heavy tier, the provider's first and second reply are usable or not, and the
// Commander sends an earlier `request_id` again, with the same request or
// another one.
//
// - outcome-of-replies: a reply that is not a whole valid answer is repaired
//   once; the result is `ok` exactly when the last reply is one, with its
//   output, and names the provider's refusal otherwise.
// - charged-at-price: every reply is paid for, usable or not. Usage counts one
//   call with the tokens of both replies, and the spend at the listed price
//   ($4 in, $20 out per million tokens for `anthropic/claude-opus-5.6`).
// - repeat-from-store: a repeat gets the first result without a call; another
//   request under a used `request_id` is HTTP 400.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, type UsageDelta } from "../support/inference.ts";

const HEAVY = "stavka/heavy";
const NANO_PER_TOKEN = { input: 4_000, output: 20_000 };

/** `cut`: a whole, valid text that the provider says it stopped at `max_tokens`. */
const REPLIES = ["valid", "wrong type", "prose", "cut", "refused"] as const;
type Kind = (typeof REPLIES)[number];

/** What a repeat says otherwise than the first request, if anything. */
const CHANGES = {
  nothing: {},
  instructions: { instructions: "Answer the other question." },
  tier: { tier: "stavka/commander" },
} as const;
type Changed = keyof typeof CHANGES;

type Act =
  | {
      readonly op: "decide";
      readonly first: Kind;
      readonly second: Kind;
      readonly tokens: number;
    }
  | { readonly op: "repeat"; readonly of: number; readonly changed: Changed };

interface Sent {
  readonly body: Readonly<Record<string, unknown>>;
  readonly result: unknown;
}

interface State {
  act: Act | null;
  sent: Sent[];
  /** What the replies so far cost. */
  owed: Omit<UsageDelta, "spend_nano_usd">;
}

const answer = (kind: Kind, tokens: number) =>
  kind === "refused"
    ? {
        status: 429,
        json: { errors: [{ code: 2018, message: "AiGatewayError: 2018: rate limited" }] },
      }
    : {
        status: 200,
        json: {
          content: [
            {
              type: "text",
              text:
                kind === "prose" ? "Hold." : kind === "wrong type" ? '{"ok":"yes"}' : '{"ok":true}',
            },
          ],
          stop_reason: kind === "cut" ? "max_tokens" : "end_turn",
          usage: { input_tokens: tokens, output_tokens: 2 * tokens + 1 },
        },
      };

/** The replies a decision gets: a refusal is an answer of its own, not a reply to repair. */
const replies = (act: Extract<Act, { op: "decide" }>): ReadonlyArray<Kind> =>
  act.first === "valid" || act.first === "refused" ? [act.first] : [act.first, act.second];

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-replies",
  maxSteps: 8,
  hosts: { inference },
  state: () => ({ act: null, sent: [], owed: { calls: 0, input_tokens: 0, output_tokens: 0 } }),
  choices(w): Choice<Act>[] {
    const decide = generated<Act>(
      "decide",
      g.object({
        op: "decide" as const,
        first: g.element(REPLIES),
        second: g.element(REPLIES),
        tokens: g.element([1, 700, 3000]),
      }) as never,
      2,
    );
    if (w.state.sent.length === 0) return [decide];
    return [
      decide,
      generated<Act>(
        "repeat",
        g.object({
          op: "repeat" as const,
          of: g.int(0, w.state.sent.length - 1),
          changed: g.element<Changed>(["nothing", "nothing", "instructions", "tier"]),
        }) as never,
      ),
    ];
  },
  act(w, action) {
    w.state.act = action;
    if (action.op === "repeat") {
      const { body } = w.state.sent[action.of] as Sent;
      w.hosts.inference.send({
        as: "inference",
        method: "POST",
        path: "/v1/decide",
        marker: String(body["request_id"]),
        body: { ...body, ...CHANGES[action.changed] },
      } satisfies Call);
      return;
    }
    const id = `{trial}-reply-${w.state.sent.length + 1}`;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/decide",
      marker: id,
      upstream: [action.first, action.second].map((kind) => ({
        contains: id,
        answer: answer(kind, action.tokens),
      })),
      body: {
        request_id: id,
        tier: HEAVY,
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
  reply(w, sent, raw) {
    const act = w.state.act as Act;
    const call = sent.action as Extract<Call, { as: "inference" }>;
    const reply = raw as Reply;
    if (act.op === "repeat") {
      const before = w.state.sent[act.of] as Sent;
      const same = act.changed === "nothing";
      expect(
        same ? { status: reply.status, result: reply.body } : reply.status,
        "repeat-from-store",
      ).toEqual(same ? { status: 200, result: before.result } : 400);
      return;
    }
    const got = replies(act);
    const last = got.at(-1);
    const result = reply.body as { status: string; output?: unknown };
    expect(
      { calls: reply.upstream.length, status: result.status, output: result.output ?? null },
      "outcome-of-replies",
    ).toEqual({
      calls: got.length,
      status: last === "valid" ? "ok" : last === "refused" ? "limited" : "invalid",
      output: last === "valid" ? { ok: true } : null,
    });
    const paid = got.filter((kind) => kind !== "refused").length;
    const { owed } = w.state;
    w.state.owed = {
      calls: owed.calls + 1,
      input_tokens: owed.input_tokens + paid * act.tokens,
      output_tokens: owed.output_tokens + paid * (2 * act.tokens + 1),
    };
    w.state.sent.push({ body: call.body as Sent["body"], result: reply.body });
  },
  check(w) {
    const { owed } = w.state;
    const rows = Object.entries(w.snapshots.inference.usage);
    const used = { calls: 0, input_tokens: 0, output_tokens: 0, spend_nano_usd: 0 };
    for (const [key, row] of rows) {
      if (!key.includes(` ${HEAVY} `)) continue;
      used.calls += row.calls;
      used.input_tokens += row.input_tokens;
      used.output_tokens += row.output_tokens;
      used.spend_nano_usd += row.spend_nano_usd;
    }
    expect(used, "charged-at-price").toEqual({
      ...owed,
      spend_nano_usd:
        owed.input_tokens * NANO_PER_TOKEN.input + owed.output_tokens * NANO_PER_TOKEN.output,
    });
  },
});
