// Pass 1. What probes cost (`services/inference/README.md` "Probes", "Spend
// cap"): the owner probes models on the Models page, from one tab or several at
// once, and reads the day's usage.
//
// - probes-counted: the report's `probes` grow by every probe that was sent,
//   at the model's price.
// - probes-have-a-cap: a probe alone is refused, unsent, once the day's probes
//   have cost 1 dollar, and not before; however many are sent together, the day
//   ends above that by less than one probe.
// - priced-only: a model without a price is not probed.
// - probes-are-one-call: one whose reply is of no use is `invalid` and is not
//   asked again, as a decision would be; it is paid for like the others.
// - our-cap-is-not-the-providers: the Models page does not take a refusal of
//   our own for one of the provider, which answered every probe it got.
import { assert, type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const CAP_NANO = 1_000_000_000;
const INPUT = 100;

/** The models the owner tries, with nano-dollars per token. */
const MODELS = {
  jev: {
    operation: "classify",
    id: "typesafe/jev-1.13.0",
    calledAs: "typesafe/jev",
    in: 42,
    out: 0,
  },
  opus: {
    operation: "decide",
    id: "anthropic/claude-opus-5.6",
    calledAs: "anthropic/claude-opus-5.6",
    in: 4_000,
    out: 20_000,
  },
  sonnet: {
    operation: "decide",
    id: "anthropic/claude-sonnet-5.5",
    calledAs: "anthropic/claude-sonnet-5.5",
    in: 2_000,
    out: 10_000,
  },
  haiku: {
    operation: "decide",
    id: "anthropic/claude-haiku-5.5",
    calledAs: "anthropic/claude-haiku-5.5",
    in: 100,
    out: 500,
  },
} as const;
type Model = keyof typeof MODELS;

type Act =
  | {
      readonly op: "probe";
      readonly model: Model;
      readonly tabs: number;
      /** Output tokens the provider reports. */
      readonly output: number;
      /** Whether the reply is the object the probe asks for. */
      readonly usable: boolean;
    }
  | { readonly op: "unpriced" }
  /** The owner reads the day's usage. */
  | { readonly op: "look" };

interface State {
  act: Act | null;
  /** What the report showed when it was last read; `null` before. */
  seen: { calls: number; spend: number } | null;
  /** What was sent since then. */
  since: { calls: number; spend: number };
  /** What the dearest probe so far cost. */
  dearest: number;
  /** The day's spend on probes when this step began. */
  before: number;
}

const answer = ({ model, output, usable }: Extract<Act, { op: "probe" }>) =>
  model === "jev"
    ? {
        model: "jev-1.13.0",
        answers: usable ? { clear: { type: "noul", noul: 0.9 } } : {},
        usage: { input_tokens: INPUT, output_tokens: 0 },
      }
    : {
        content: [{ type: "text", text: usable ? '{"ok": true}' : "Hold." }],
        stop_reason: "end_turn",
        usage: { input_tokens: INPUT, output_tokens: output },
      };

const costOf = (act: Extract<Act, { op: "probe" }>): number =>
  INPUT * MODELS[act.model].in + act.output * MODELS[act.model].out;

const inference = inferenceHost();

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-probe-spend",
  maxSteps: 8,
  hosts: { inference },
  state: () => ({
    act: null,
    seen: null,
    since: { calls: 0, spend: 0 },
    dearest: 1,
    before: 0,
  }),
  choices(w): Choice<Act>[] {
    if (w.state.seen === null) return [choice<Act>({ op: "look" })];
    return [
      generated<Act>(
        "probe",
        g.object({
          op: "probe" as const,
          model: g.element(["jev", "opus", "opus", "opus", "sonnet", "haiku"] as const),
          tabs: g.int(1, 3),
          output: g.element([20, 4000, 8192]),
          usable: g.element([true, true, false]),
        }) as never,
        4,
      ),
      choice<Act>({ op: "unpriced" }),
      choice<Act>({ op: "look" }),
    ];
  },
  act(w, action) {
    const { state } = w;
    state.act = action;
    state.before = (state.seen?.spend ?? 0) + state.since.spend;
    if (action.op === "look") {
      w.hosts.inference.send({ as: "operator", method: "GET", path: "/models/usage" });
      return;
    }
    if (action.op === "unpriced") {
      w.hosts.inference.send({
        as: "operator",
        method: "POST",
        path: "/models/probe",
        body: { operation: "decide", model: "anthropic/claude-unpriced-1" },
      });
      return;
    }
    const { operation, id, calledAs } = MODELS[action.model];
    state.dearest = Math.max(state.dearest, costOf(action));
    for (let tab = 0; tab < action.tabs; tab += 1) {
      w.hosts.inference.send({
        as: "operator",
        method: "POST",
        path: "/models/probe",
        body: { operation, model: id },
        // A probe carries no marker: the entry answers a call without the trial's.
        upstream: [
          {
            lacks: "{trial}",
            model: calledAs,
            // Long enough for the probes of all tabs to be out together.
            answer: { status: 200, delayMs: 150, json: answer(action) },
          },
        ],
      } satisfies Call);
    }
  },
  reply(w, _sent, raw) {
    const { state } = w;
    const act = state.act as Act;
    const reply = raw as Reply;
    if (act.op === "unpriced") {
      expect([reply.status, reply.upstream.length], "priced-only").toEqual([400, 0]);
      return;
    }
    expect(reply.status, "answered").toEqual(200);
    if (act.op === "look") {
      const day = new Date().toISOString().slice(0, 10);
      const { probes } = reply.body as {
        probes?: ReadonlyArray<{ day: string; calls: number; spend_usd: number }>;
      };
      assert(probes !== undefined, "probes-counted", "the usage report has no `probes`");
      const total = { calls: 0, spend: 0 };
      for (const row of probes.filter((each) => each.day === day)) {
        total.calls += row.calls;
        total.spend += Math.round(row.spend_usd * 1_000_000_000);
      }
      if (state.seen !== null) {
        expect(total, "probes-counted").toEqual({
          calls: state.seen.calls + state.since.calls,
          spend: state.before,
        });
      }
      state.seen = total;
      state.since = { calls: 0, spend: 0 };
      return;
    }
    const { status, message } = reply.body as { status: string; message: string };
    const answered = act.usable ? "ok" : "invalid";
    if (status === answered) {
      state.since.calls += 1;
      state.since.spend += costOf(act);
    } else {
      expect([status, message.includes("daily spend cap")], "refused-for-the-cap").toEqual([
        "limited",
        true,
      ]);
    }
    if (act.tabs === 1) {
      const closed = state.before >= CAP_NANO;
      expect(status, "probes-have-a-cap").toEqual(closed ? "limited" : answered);
      expect(reply.upstream.length, "probes-are-one-call").toEqual(closed ? 0 : 1);
    }
  },
  check(w) {
    const { seen, since, dearest } = w.state;
    const lines = Object.values(w.snapshots.inference.providers);
    expect(
      lines.filter((outcome) => outcome !== "ok"),
      "our-cap-is-not-the-providers",
    ).toEqual([]);
    // An earlier trial may have reached the cap with a dearer probe than this one's.
    if (seen === null || since.calls === 0) return;
    const over = seen.spend + since.spend - CAP_NANO;
    assert(
      over < dearest,
      "probes-have-a-cap",
      `the day's probes cost ${over} nano-dollars more than their cap; the dearest cost ${dearest}`,
    );
  },
});
