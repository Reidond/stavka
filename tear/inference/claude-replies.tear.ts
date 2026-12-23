// Pass 1. How a decision on Claude ends (`services/inference/README.md`,
// "Repair" and "How a Claude reply ends"): the Commander decides on
// `stavka/commander`, mapped to `anthropic/claude-sonnet-5.5`, and the test
// draws what the provider answers to the first attempt and to the repair.
//
// - A reply that does not match the output schema, that was cut off at
//   `max_tokens` or that Anthropic could not hold to its schema
//   (`schema_enforcement_failed`) is asked again once, with the problems; the
//   decision is `ok` when the second reply matches and `invalid` otherwise.
// - What the repair says beside the request and the rejected reply is bounded,
//   however long the names are that the model made up.
// - What asking again cannot change ends the decision as `invalid` without a
//   second call: a refusal (`refusal`), a full context window
//   (`model_context_window_exceeded`: the repair's prompt is longer) and a
//   response that is no Anthropic message.
// - Usage counts the request once, with the tokens of every reply received.
// - asks-as-set: every call, the repair too, may cost what the service's
//   settings allow and no more: `max_tokens` 8192, effort `medium`, and no
//   word about thinking, which this model would refuse.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, type UsageDelta } from "../support/inference.ts";

const COMMANDER = "stavka/commander";

type First =
  | "ok"
  | "wrong"
  | "long names"
  | "cut"
  | "unenforced"
  | "refusal"
  | "window"
  | "no message";
type Second = "ok" | "wrong" | "refusal";

/** The replies that are asked again, and those whose `stop_reason` is not `end_turn`. */
const REPAIRED: ReadonlyArray<First> = ["wrong", "long names", "cut", "unenforced"];
/** An object with fields the schema has no room for, of 1,500 characters each. */
const LONG_NAMES = JSON.stringify(
  Object.fromEntries(["a", "b", "c", "d"].map((letter) => [letter.repeat(1500), "no"])),
);
/** The problems the repair quotes (`services/inference/README.md`, "Repair"), and room for its own words. */
const QUOTED_AT_MOST = 2_000 + 500;
const STOPS: Partial<Record<First, string>> = {
  cut: "max_tokens",
  unenforced: "schema_enforcement_failed",
  refusal: "refusal",
  window: "model_context_window_exceeded",
};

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
    ...(kind === "no message"
      ? { completion: '{"ok": true}' }
      : {
          content:
            kind === "refusal"
              ? []
              : [
                  // Opus 5.6 always thinks; its thinking comes first, without text.
                  { type: "thinking", thinking: "", signature: "dGVhcg==" },
                  {
                    type: "text",
                    text:
                      kind === "wrong"
                        ? '{"ok": "no"}'
                        : kind === "long names"
                          ? LONG_NAMES
                          : kind === "cut" || kind === "window"
                            ? '{"ok": tr'
                            : '{"ok": true}',
                  },
                ],
          stop_reason: STOPS[kind] ?? "end_turn",
        }),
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
          first: g.element<First>([
            "ok",
            "wrong",
            "long names",
            "cut",
            "unenforced",
            "refusal",
            "window",
            "no message",
          ]),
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
          additionalProperties: { type: "boolean" },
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
    const repaired = REPAIRED.includes(first);
    expect(reply.upstream.length, repaired ? "one-repair" : "asked-once").toEqual(repaired ? 2 : 1);
    for (const { limits } of reply.upstream) {
      expect(limits, "asks-as-set").toEqual({ max_tokens: 8192, effort: "medium", thinking: null });
    }
    if (first === "long names") {
      const [asked, repair] = reply.upstream.map(({ length }) => length);
      const quoted = Number(repair) - Number(asked) - LONG_NAMES.length;
      assert(
        quoted <= QUOTED_AT_MOST,
        "repair-is-bounded",
        `the repair says ${quoted} characters beside the request and the reply`,
      );
    }
    expect(body.status, "decision-status").toEqual(
      first === "ok" || (repaired && second === "ok") ? "ok" : "invalid",
    );
    if (first === "refusal" || first === "window") {
      assert(
        String(body.message).includes(String(STOPS[first])),
        "stop-named",
        `a decision that stopped with ${String(STOPS[first])} reads: ${String(body.message)}`,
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
