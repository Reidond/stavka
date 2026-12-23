// Pass 1. TypeSafe Jev's answers, as the sergeant tier receives them
// (`services/inference/README.md`, "Jev's response" and "Jev's answers"):
// a classify on `stavka/sergeant`, mapped to `typesafe/jev-1.13.0`, sent over
// the inference contract as the Commander sends it, with what the provider
// answers drawn by the test.
//
// - The response is read bare (`{model, answers, usage}`) or inside a run
//   object (`{"state":"Completed","result":{…}}`, the state compared without
//   case). A run in another state is `failed`; a region refusal (HTTP 451) is
//   `failed` with `failure: "region_refused"`; a response that reports
//   another Jev version is `failed`; anything else unreadable is `invalid`.
// - An answer that is missing, of another type than its question, or a
//   `choice` of a label that was not asked makes the whole result `invalid`.
// - Otherwise the result is `ok`, with one answer per question asked:
//   `noul` → `{probability}`, `choice` → `{label, confidence, probabilities}`
//   with one probability per label asked (left out: 0; not asked: dropped),
//   `score` → the nearest level, its confidence and one probability per
//   level; numbers clamped to 0..1.
// - Every response is charged with the tokens it reports, usable or not.
// - jev-no-credential: a key that a failed run quotes is not in the result.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, calledAs, inferenceHost, type Reply } from "../support/inference.ts";

/** A key in the shape Anthropic gives them; made up. */
const KEY = "sk-ant-api03-tearTearTearTearTearTear0123456789";
const LABELS = ["hold", "push", "withdraw"] as const;
const LEVELS = ["calm", "tense", "critical"] as const;

const QUESTIONS = {
  clear: { type: "noul", text: "Is the objective clear of enemies?" },
  order: {
    type: "choice",
    text: "What should the squad do?",
    criteria: { hold: "stay in place", push: "advance on the objective", withdraw: "fall back" },
  },
  threat: { type: "score", text: "How threatened is the squad?", criteria: [...LEVELS] },
} as const;
type Name = keyof typeof QUESTIONS;

type Kind =
  | "match"
  | "extra"
  | "missing"
  | "wrong-type"
  | "unknown-label"
  | "not-completed"
  | "refused"
  | "wrong-version"
  | "misshapen"
  | "garbage";

interface Draw {
  readonly ask: ReadonlyArray<Name>;
  readonly kind: Kind;
  /** `bare`, or the state of the run object the response comes in. */
  readonly wrap: "bare" | "Completed" | "completed" | "COMPLETED";
  readonly noul: number;
  readonly label: (typeof LABELS)[number];
  /** Which labels Jev gives a probability for. */
  readonly probs: "all" | "some" | "with-unasked";
  readonly score: number;
  readonly tokens: number;
}

type Act = Draw;

/** Only what the service cannot tell: what the test asked and drew, by request id. */
interface State {
  sent: number;
  draws: Record<string, Draw>;
  /** The kinds drawn in the current step. */
  step: number;
  kinds: Kind[];
  /** The input tokens the responses of this trial reported. */
  tokens: number;
}

const DRAW = g.object({
  ask: g.element<ReadonlyArray<Name>>([
    ["clear"],
    ["order"],
    ["threat"],
    ["clear", "order"],
    ["order", "threat"],
    ["clear", "order", "threat"],
  ]),
  kind: g.frequency<Kind>(
    [6, g.constant("match")],
    [1, g.constant("extra")],
    [1, g.constant("missing")],
    [1, g.constant("wrong-type")],
    [1, g.constant("unknown-label")],
    [1, g.constant("not-completed")],
    [1, g.constant("refused")],
    [1, g.constant("wrong-version")],
    [1, g.constant("misshapen")],
    [1, g.constant("garbage")],
  ),
  wrap: g.element(["bare", "Completed", "completed", "COMPLETED"] as const),
  noul: g.element([-0.4, 0, 0.35, 1, 1.6]),
  label: g.element(LABELS),
  probs: g.element(["all", "some", "with-unasked"] as const),
  // No x.5: the nearest level is never a tie.
  score: g.element([0, 0.4, 0.6, 1.2, 1.8, 2]),
  tokens: g.int(0, 3000),
});

const clamp = (value: number): number => Math.min(1, Math.max(0, value));

/** The questions a draw asks: `unknown-label` needs the choice question. */
const asked = (draw: Draw): ReadonlyArray<Name> =>
  draw.kind === "unknown-label" && !draw.ask.includes("order") ? [...draw.ask, "order"] : draw.ask;

const choiceProbabilities = (draw: Draw): Record<string, number> => {
  const all: Record<string, number> = { hold: 0.2, push: 1.3, withdraw: -0.1 };
  if (draw.probs === "some") delete all["withdraw"];
  if (draw.probs === "with-unasked") all["regroup"] = 0.4;
  return all;
};

/** Jev's answer to one question, as its output schema gives it. */
const jevAnswer = (name: Name, draw: Draw): Record<string, unknown> => {
  if (name === "clear") return { type: "noul", noul: draw.noul };
  if (name === "order") {
    return {
      type: "choice",
      choice: draw.kind === "unknown-label" ? "regroup" : draw.label,
      confidence: 0.7,
      probabilities: choiceProbabilities(draw),
    };
  }
  return {
    type: "score",
    score: draw.score,
    confidence: 1.2,
    legend: [...LEVELS],
    probabilities: { "0": 0.1, "1": 0.6, "2": 0.3 },
  };
};

/** What the Workers AI stand-in answers for this draw. */
const upstreamAnswer = (draw: Draw) => {
  const names = asked(draw);
  if (draw.kind === "refused") {
    return { status: 451, text: "AiGatewayError: 7003: Typesafe is not available in your region" };
  }
  if (draw.kind === "not-completed") {
    const message = `the run was cancelled: x-api-key: ${KEY}`;
    return { status: 200, json: { state: "Failed", error: { message } } };
  }
  if (draw.kind === "garbage") return { status: 200, json: { result: "no answers here" } };
  const answers: Record<string, unknown> = {};
  for (const name of names) answers[name] = jevAnswer(name, draw);
  if (draw.kind === "extra") answers["unasked"] = { type: "noul", noul: 0.5 };
  const first = names[0] as Name;
  if (draw.kind === "missing") delete answers[first];
  if (draw.kind === "wrong-type") {
    answers[first] = first === "clear" ? jevAnswer("threat", draw) : { type: "noul", noul: 0.5 };
  }
  // An answer type of a later Jev, which this version's schema does not have.
  if (draw.kind === "misshapen") answers[first] = { type: "box", box: [0, 0, 1, 1] };
  const response = {
    model: draw.kind === "wrong-version" ? "jev-1.14.0" : "jev-1.13.0",
    answers,
    usage: { input_tokens: draw.tokens, output_tokens: 0 },
  };
  return {
    status: 200,
    json: draw.wrap === "bare" ? response : { state: draw.wrap, result: response },
  };
};

/** The answers the contract promises for a well-formed response. */
const expectedAnswers = (draw: Draw): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const name of asked(draw)) {
    if (name === "clear") out[name] = { type: "noul", probability: clamp(draw.noul) };
    else if (name === "order") {
      const given = choiceProbabilities(draw);
      out[name] = {
        type: "choice",
        label: draw.label,
        confidence: 0.7,
        probabilities: Object.fromEntries(LABELS.map((label) => [label, clamp(given[label] ?? 0)])),
      };
    } else {
      out[name] = {
        type: "score",
        score: Math.round(draw.score),
        confidence: 1,
        probabilities: [0.1, 0.6, 0.3],
      };
    }
  }
  return out;
};

/**
 * What `credentials.providers` shows for TypeSafe after a call of each kind
 * ("Observed provider state"): an unusable reply is `ok`, the provider took
 * the call.
 */
const PROVIDER: Record<Kind, string> = {
  match: "ok",
  extra: "ok",
  missing: "ok",
  "wrong-type": "ok",
  "unknown-label": "ok",
  misshapen: "ok",
  garbage: "ok",
  "not-completed": "failed",
  refused: "region_refused",
  "wrong-version": "failed",
};

/** The status each kind of response is documented to give. */
const STATUS: Record<Kind, string> = {
  match: "ok",
  extra: "ok",
  missing: "invalid",
  "wrong-type": "invalid",
  "unknown-label": "invalid",
  misshapen: "invalid",
  garbage: "invalid",
  "not-completed": "failed",
  refused: "failed",
  "wrong-version": "failed",
};

/** The kinds that are a response of Jev's, with its `usage`. */
const reportsUsage = (kind: Kind): boolean =>
  kind !== "refused" && kind !== "not-completed" && kind !== "garbage";

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-jev-answers",
  maxSteps: 10,
  // Several sergeants classify at once.
  concurrency: 2,
  hosts: { inference },
  state: () => ({ sent: 0, draws: {}, step: -1, kinds: [], tokens: 0 }),
  choices(): Choice<Act>[] {
    return [generated("classify", DRAW)];
  },
  act(w, draw) {
    if (w.state.step !== w.step) {
      w.state.step = w.step;
      w.state.kinds = [];
    }
    w.state.kinds.push(draw.kind);
    w.state.sent += 1;
    const id = `{trial}-jev-${w.state.sent}`;
    w.state.draws[id] = draw;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/classify",
      marker: id,
      upstream: [{ contains: id, answer: upstreamAnswer(draw) }],
      body: {
        request_id: id,
        tier: "stavka/sergeant",
        state: { marker: id, facts: ["two enemy squads near the farm"] },
        questions: Object.fromEntries(asked(draw).map((name) => [name, QUESTIONS[name]])),
        deadline_ms: 5000,
      },
    } satisfies Call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Extract<Call, { as: "inference" }>;
    const id = call.marker as string;
    const draw = w.state.draws[id] as Draw;
    const reply = raw as Reply;
    assert(
      reply.status === 200,
      "classify-answered",
      `classify ${id} answered HTTP ${reply.status}`,
    );
    expect(
      reply.upstream.map((upstream) => upstream.model),
      "jev-called-once",
    ).toEqual([calledAs("typesafe/jev-1.13.0")]);
    const body = reply.body as {
      status: string;
      failure?: string;
      answers?: unknown;
      usage?: unknown;
      model?: string;
    };
    if (reportsUsage(draw.kind)) w.state.tokens += draw.tokens;
    expect(body.status, "jev-status").toEqual(STATUS[draw.kind]);
    if (draw.kind === "refused") {
      expect(body.failure, "jev-region-refused").toEqual("region_refused");
    }
    assert(
      !JSON.stringify(body).includes(KEY),
      "jev-no-credential",
      `the result quotes the key: ${JSON.stringify(body)}`,
    );
    if (body.status === "ok") {
      expect(
        { model: body.model, usage: body.usage, answers: body.answers },
        "jev-answers",
      ).toEqual({
        model: "typesafe/jev-1.13.0",
        usage: { input_tokens: draw.tokens, output_tokens: 0 },
        answers: expectedAnswers(draw),
      });
    }
  },
  check(w) {
    const charged = Object.entries(w.snapshots.inference.usage)
      .filter(([key]) => key.includes(" stavka/sergeant "))
      .reduce((sum, [, row]) => sum + row.input_tokens, 0);
    expect(charged, "jev-tokens-charged").toEqual(w.state.tokens);
    // Calls in one step finish in any order; a call alone says what is shown.
    const [kind, ...others] = w.state.step === w.step ? w.state.kinds : [];
    if (kind === undefined || others.length > 0) return;
    expect(w.snapshots.inference.providers["typesafe"], "jev-provider-state").toEqual(
      PROVIDER[kind],
    );
  },
});
