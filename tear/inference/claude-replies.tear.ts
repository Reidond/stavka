// Pass 1. How a decision on Claude ends (`services/inference/README.md`,
// "Repair" and "How a Claude reply ends"): the Commander decides on
// `stavka/commander`, mapped to `anthropic/claude-sonnet-5.5`, and the test
// draws what the provider answers to the first attempt and to the repair.
//
// - A reply that does not match the output schema, or that was cut off at
//   `max_tokens`, is asked again once, with the problems; the decision is
//   `ok` when the second reply matches and `invalid` otherwise.
// - A refusal (`stop_reason: "refusal"`) ends the decision as `invalid`
//   without a second call: the same request is refused, and billed, again.
// - Usage counts the request once, with the tokens of every reply received.
import { assert, type Choice, expect, g, generated, knownBug, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, type UsageDelta } from "../support/inference.ts";

const COMMANDER = "stavka/commander";

type First = "ok" | "wrong" | "cut" | "refusal";
type Second = "ok" | "wrong" | "refusal";

interface Act {
  readonly op: "decide";
  readonly first: First;
  /** The answer to the repair, when there is one. */
  readonly second: Second;
  readonly tokens: number;
}

interface State {
  sent: number;
  /** What usage has to show for the trial's decisions so far. */
  calls: number;
  input: number;
  output: number;
}

/** An Anthropic message as the binding returns it. */
const message = (kind: First | Second, input: number, output: number) => ({
  status: 200,
  json: {
    content:
      kind === "refusal"
        ? []
        : [
            {
              type: "text",
              text:
                kind === "ok" ? '{"ok": true}' : kind === "wrong" ? '{"ok": "no"}' : '{"ok": tr',
            },
          ],
    stop_reason: kind === "refusal" ? "refusal" : kind === "cut" ? "max_tokens" : "end_turn",
    usage: { input_tokens: input, output_tokens: output },
  },
});

const FIRST_OUTPUT = 100;
const SECOND_OUTPUT = 40;
/** The repair's prompt carries the rejected reply, so it is longer. */
const SECOND_EXTRA_INPUT = 300;

const commanderTotals = (usage: Readonly<Record<string, UsageDelta>>) =>
  Object.entries(usage)
    .filter(([key]) => key.includes(` ${COMMANDER} `))
    .reduce(
      (sum, [, row]) => ({
        calls: sum.calls + row.calls,
        input_tokens: sum.input_tokens + row.input_tokens,
        output_tokens: sum.output_tokens + row.output_tokens,
      }),
      { calls: 0, input_tokens: 0, output_tokens: 0 },
    );

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-claude-replies",
  maxSteps: 10,
  hosts: { inference },
  state: () => ({ sent: 0, calls: 0, input: 0, output: 0 }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "decide",
        g.object({
          op: "decide" as const,
          first: g.element<First>(["ok", "wrong", "cut", "refusal"]),
          second: g.element<Second>(["ok", "wrong", "refusal"]),
          tokens: g.int(500, 9000),
        }),
      ),
    ];
  },
  act(w, action) {
    w.state.sent += 1;
    const id = `{trial}-reply-${w.state.sent}`;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/decide",
      marker: id,
      // One call each, in order: the first attempt, then the repair.
      upstream: [
        { contains: id, answer: message(action.first, action.tokens, FIRST_OUTPUT) },
        {
          contains: id,
          answer: message(action.second, action.tokens + SECOND_EXTRA_INPUT, SECOND_OUTPUT),
        },
      ],
      body: {
        request_id: id,
        tier: COMMANDER,
        instructions: "Answer with an object whose `ok` is true.",
        input: { marker: id, first: action.first, second: action.second, tokens: action.tokens },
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
    const { first, second, tokens } = (call.body as { input: Omit<Act, "op"> }).input;
    const body = reply.body as { status: string; message?: string };
    assert(reply.status === 200, "decide-answered", `decide answered HTTP ${reply.status}`);
    const repaired = first === "wrong" || first === "cut";
    // A refusal is asked again today, as if a repair could change it.
    if (first === "refusal" && reply.upstream.length === 2) {
      knownBug("refused-decision-asked-twice", { issue: "#133" });
    }
    expect(
      reply.upstream.length,
      first === "refusal" ? "refusal-asked-once" : "one-repair",
    ).toEqual(repaired ? 2 : 1);
    expect(body.status, "decision-status").toEqual(
      first === "ok" || (repaired && second === "ok") ? "ok" : "invalid",
    );
    if (first === "refusal") {
      assert(
        String(body.message).includes("refusal"),
        "refusal-named",
        `a refused decision reads: ${String(body.message)}`,
      );
    }
    w.state.calls += 1;
    w.state.input += tokens + (repaired ? tokens + SECOND_EXTRA_INPUT : 0);
    w.state.output += FIRST_OUTPUT + (repaired ? SECOND_OUTPUT : 0);
  },
  check(w) {
    expect(commanderTotals(w.snapshots.inference.usage), "usage-accounted").toEqual({
      calls: w.state.calls,
      input_tokens: w.state.input,
      output_tokens: w.state.output,
    });
  },
});
