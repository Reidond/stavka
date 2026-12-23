// Pass 1. Spend caps and usage on the sergeant tier (`PRODUCT.md` 4.4–4.5,
// `services/inference/README.md` "Spend cap", "Probes"): the owner sets the
// tier's daily cap from the Models page, probes its model, and the Commander
// classifies over the inference contract while that happens.
//
// - A call is refused with `limited`, `reason: "spend_cap"` once the day's
//   spend on the tier has reached its cap, and is then not sent; a call made
//   while the spend is below the cap is not refused for it, unless the calls
//   made beside it can reach the cap (`side-by-side.tear.ts`).
// - Usage counts every call that was sent, with the tokens the provider
//   reported (kept for an `invalid` answer), spend at the listed price
//   ($0.042 per million input tokens for `typesafe/jev-1.13.0`). A probe is
//   counted in no tier (`probe-spend.tear.ts`), and nothing ever decreases.
import { assert, type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, type UsageDelta } from "../support/inference.ts";

const SERGEANT = "stavka/sergeant";
/** Nano-dollars per input token of `typesafe/jev-1.13.0`. */
const JEV_NANO_PER_TOKEN = 42;

type Act =
  | {
      readonly op: "classify";
      readonly tokens: number;
      /** What the provider answers: a usable response, one missing an answer, or a refusal. */
      readonly answer: "ok" | "missing" | "refused";
    }
  /**
   * The cap becomes today's spend plus this many dollars, so 0 is a cap the
   * spend has just reached; a negative one sets the cap to 0.
   */
  | { readonly op: "cap"; readonly above: number }
  | { readonly op: "probe" };

interface Totals {
  calls: number;
  input_tokens: number;
  spend_nano_usd: number;
}

/** What the replies of this step showed, and what the step started from. */
interface State {
  sent: number;
  step: number;
  before: Totals;
  closedAtStart: boolean;
  classifies: number;
  capChanged: boolean;
  /** Calls the replies say were sent, and the tokens they reported. */
  calls: number;
  tokens: number;
}

const sergeantTotals = (usage: Readonly<Record<string, UsageDelta>>): Totals => {
  const out = { calls: 0, input_tokens: 0, spend_nano_usd: 0 };
  for (const [key, row] of Object.entries(usage)) {
    if (!key.includes(` ${SERGEANT} `)) continue;
    out.calls += row.calls;
    out.input_tokens += row.input_tokens;
    out.spend_nano_usd += row.spend_nano_usd;
  }
  return out;
};

const jevResponse = (act: Extract<Act, { op: "classify" }>) => {
  if (act.answer === "refused") {
    return { status: 451, text: "AiGatewayError: 7003: Typesafe is not available in your region" };
  }
  return {
    status: 200,
    json: {
      model: "jev-1.13.0",
      answers: act.answer === "ok" ? { clear: { type: "noul", noul: 0.4 } } : {},
      usage: { input_tokens: act.tokens, output_tokens: 0 },
    },
  };
};

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-budget",
  maxSteps: 10,
  // The Commander's calls and the owner's clicks overlap.
  concurrency: 2,
  hosts: { inference },
  state: () => ({
    sent: 0,
    step: -1,
    before: { calls: 0, input_tokens: 0, spend_nano_usd: 0 },
    closedAtStart: false,
    classifies: 0,
    capChanged: false,
    calls: 0,
    tokens: 0,
  }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "classify",
        g.object({
          op: "classify" as const,
          tokens: g.element([0, 2000, 40000]),
          answer: g.frequency<"ok" | "missing" | "refused">(
            [4, g.constant("ok")],
            [1, g.constant("missing")],
            [1, g.constant("refused")],
          ),
        }),
        4,
      ),
      generated(
        "cap",
        g.object({ op: "cap" as const, above: g.element([-1, 0, 0.0001, 0.003, 1]) }),
        2,
      ),
      choice<Act>({ op: "probe" }),
    ];
  },
  act(w, action) {
    const state = w.state;
    if (state.step !== w.step) {
      const snap = w.snapshots.inference;
      state.step = w.step;
      state.before = sergeantTotals(snap.usage);
      state.closedAtStart = snap.headroom[SERGEANT] === 0;
      state.classifies = 0;
      state.capChanged = false;
      state.calls = 0;
      state.tokens = 0;
    }
    if (action.op === "cap") {
      state.capChanged = true;
      w.hosts.inference.send({ as: "cap", tier: SERGEANT, aboveUsd: action.above });
      return;
    }
    if (action.op === "probe") {
      w.hosts.inference.send({
        as: "operator",
        method: "POST",
        path: "/models/probe",
        body: { operation: "classify", model: "typesafe/jev-1.13.0" },
      });
      return;
    }
    state.sent += 1;
    state.classifies += 1;
    const id = `{trial}-spend-${state.sent}`;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: "/v1/classify",
      marker: id,
      upstream: [{ contains: id, answer: jevResponse(action) }],
      body: {
        request_id: id,
        tier: SERGEANT,
        state: { marker: id, tokens: action.tokens },
        questions: { clear: { type: "noul", text: "Is the objective clear?" } },
        deadline_ms: 5000,
      },
    } satisfies Call);
  },
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const reply = raw as Reply;
    if (call.as === "cap") {
      expect(reply.status, "cap-saved").toEqual(200);
      return;
    }
    if (call.as === "operator") {
      expect([reply.status, (reply.body as { status?: string }).status], "probe-ok").toEqual([
        200,
        "ok",
      ]);
      return;
    }
    if (call.as !== "inference") return;
    const body = reply.body as { status: string; reason?: string };
    assert(reply.status === 200, "classify-answered", `classify answered HTTP ${reply.status}`);
    const refused = body.status === "limited" && body.reason === "spend_cap";
    if (refused) {
      expect(reply.upstream.length, "refused-without-call").toEqual(0);
      expect(reply.opens, "refused-until-midnight").toEqual("next midnight");
    } else {
      w.state.calls += reply.upstream.length;
      if (body.status === "ok" || body.status === "invalid") {
        w.state.tokens += (call.body as { state: { tokens: number } }).state.tokens;
      }
    }
    // The cap's own rule, for a call alone in its step and no cap change beside it.
    if (!w.state.capChanged && (w.state.closedAtStart || w.state.classifies === 1)) {
      assert(
        refused === w.state.closedAtStart,
        "cap-decides",
        w.state.closedAtStart
          ? `the tier had reached its cap and ${String(call.marker)} was answered ${body.status}`
          : `the tier was under its cap and ${String(call.marker)} was refused for it`,
      );
    }
  },
  check(w) {
    if (w.state.step !== w.step) return;
    const now = sergeantTotals(w.snapshots.inference.usage);
    const before = w.state.before;
    const added = {
      calls: now.calls - before.calls,
      input_tokens: now.input_tokens - before.input_tokens,
    };
    expect(added, "usage-accounted").toEqual({
      calls: w.state.calls,
      input_tokens: w.state.tokens,
    });
    const spend = now.spend_nano_usd - before.spend_nano_usd;
    assert(
      Math.abs(spend - added.input_tokens * JEV_NANO_PER_TOKEN) <= added.calls,
      "spend-at-price",
      `${added.input_tokens} tokens were charged ${spend} nano-dollars`,
    );
  },
});
