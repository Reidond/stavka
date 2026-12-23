// Pass 1. Classify on Claude (`services/inference/README.md` "Classify on
// Claude", "How a Claude reply ends"): the sergeant tier runs on Haiku, the
// provider's reply is a whole, usable one or is off in one of the ways the
// README lists.
//
// - answers-as-written: the Commander gets the model's own answers, with every
//   probability inside 0..1, or `invalid` and no answers at all when a label
//   was not offered, a level is outside the criteria, a probability is missing
//   or the reply was cut off.
// - no-thinking-on-haiku: the call switches thinking off and asks for no more
//   output than the answers need, about 200 tokens for three questions.
// - haiku-at-its-price: every answer is charged, usable or not, at $0.1 in and
//   $0.5 out per million tokens.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";
import { TIERS } from "../support/stack.ts";

const HAIKU = "anthropic/claude-haiku-5.5";
/** What every reply reports, and the price in nano-dollars per token. */
const TOKENS = { input: 300, output: 90 };
const NANO = { input: 100, output: 500 };
const QUESTIONS = {
  clear: { type: "noul", text: "Is the objective clear?" },
  order: {
    type: "choice",
    text: "What next?",
    criteria: { hold: "Stay in place.", push: "Move up." },
  },
  threat: { type: "score", text: "How strong?", criteria: ["none", "some", "heavy"] },
};

type Act =
  /** The owner saves Haiku for the sergeant tier. */
  | { readonly op: "map" }
  | {
      readonly op: "classify";
      readonly probability: number;
      readonly label: string;
      readonly level: number;
      readonly whole: boolean;
      readonly fenced: boolean;
      readonly stop: "end_turn" | "stop_sequence" | "max_tokens" | "refusal";
    };
type Classify = Extract<Act, { op: "classify" }>;

const replyText = (act: Classify): string => {
  const { probability } = act;
  const text = JSON.stringify({
    clear: { probability },
    order: {
      label: act.label,
      confidence: probability,
      probabilities: { hold: probability, ...(act.whole ? { push: 0.25 } : {}) },
    },
    threat: { level: act.level, confidence: 0.5, probabilities: [0, probability, 1] },
  });
  return act.fenced ? `\`\`\`json\n${text}\n\`\`\`` : text;
};

const expected = (act: Classify): { status: string; answers: object | null } => {
  const usable =
    Object.hasOwn(QUESTIONS.order.criteria, act.label) &&
    act.level >= 0 &&
    act.level < QUESTIONS.threat.criteria.length &&
    act.whole &&
    (act.stop === "end_turn" || act.stop === "stop_sequence");
  if (!usable) return { status: "invalid", answers: null };
  const probability = Math.min(1, Math.max(0, act.probability));
  return {
    status: "ok",
    answers: {
      clear: { type: "noul", probability },
      order: {
        type: "choice",
        label: act.label,
        confidence: probability,
        probabilities: { hold: probability, push: 0.25 },
      },
      threat: {
        type: "score",
        score: act.level,
        confidence: 0.5,
        probabilities: [0, probability, 1],
      },
    },
  };
};

/** Mostly `usual`, now and then one of the others. */
const mostly = <T extends string | number | boolean>(
  usual: ReadonlyArray<T>,
  odd: ReadonlyArray<T>,
) => g.frequency<T>([6, g.element(usual)], [1, g.element(odd)]);

const inference = inferenceHost();

export default test<Act, { act: Act | null; sent: number }, { inference: typeof inference }>({
  id: "inference-claude-answers",
  maxSteps: 10,
  hosts: { inference },
  state: () => ({ act: null, sent: 0 }),
  choices(w): Choice<Act>[] {
    if (w.state.act === null) return [choice<Act>({ op: "map" })];
    return [
      generated<Act>(
        "classify",
        g.object({
          op: "classify" as const,
          probability: g.element([-0.5, 0, 0.4, 1, 1.5]),
          label: mostly(["hold", "push"], ["retreat", "toString"]),
          level: mostly([0, 1, 2], [-1, 3]),
          whole: mostly([true], [false]),
          fenced: g.bool(),
          stop: mostly<Classify["stop"]>(["end_turn", "stop_sequence"], ["max_tokens", "refusal"]),
        }) as never,
      ),
    ];
  },
  act(w, action) {
    w.state.act = action;
    if (action.op === "map") {
      w.hosts.inference.send({
        as: "operator",
        method: "PUT",
        path: "/models/tiers",
        // The probe the save makes carries no marker.
        upstream: [{ lacks: "{trial}", model: HAIKU, answer: { status: 200, wellFormed: true } }],
        body: { ...TIERS, "stavka/sergeant": { ...TIERS["stavka/sergeant"], model: HAIKU } },
      } satisfies Call);
      return;
    }
    w.state.sent += 1;
    const id = `{trial}-claude-${w.state.sent}`;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/classify",
      marker: id,
      upstream: [
        {
          contains: id,
          answer: {
            status: 200,
            json: {
              content: [{ type: "text", text: replyText(action) }],
              stop_reason: action.stop,
              usage: { input_tokens: TOKENS.input, output_tokens: TOKENS.output },
            },
          },
        },
      ],
      body: {
        request_id: id,
        tier: "stavka/sergeant",
        state: { marker: id },
        questions: QUESTIONS,
        deadline_ms: 5000,
      },
    } satisfies Call);
  },
  reply(w, _sent, raw) {
    const act = w.state.act as Act;
    const reply = raw as Reply;
    if (act.op === "map") {
      expect(reply.status, "mapping-saved").toEqual(200);
      return;
    }
    const [limits] = reply.upstream.map((call) => call.limits);
    expect(
      { thinking: limits?.thinking, short: Number(limits?.max_tokens) <= 400 },
      "no-thinking-on-haiku",
    ).toEqual({ thinking: "disabled", short: true });
    const { status, answers } = reply.body as { status: string; answers?: object };
    expect({ status, answers: answers ?? null }, "answers-as-written").toEqual(expected(act));
  },
  check(w) {
    const rows = Object.entries(w.snapshots.inference.usage).filter(([key]) => key.includes(HAIKU));
    expect(
      rows.reduce((sum, [, row]) => sum + row.spend_nano_usd, 0),
      "haiku-at-its-price",
    ).toEqual(w.state.sent * (TOKENS.input * NANO.input + TOKENS.output * NANO.output));
  },
});
