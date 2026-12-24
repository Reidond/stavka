// Pass 1. Calls whose answer never comes (`PRODUCT.md` 4.5,
// `services/inference/README.md` "Decisions"): the service restarts, as in a
// deployment, or the deadline passes, or the gateway gives up on the provider, or
// the connection is lost before the answer or in the middle of it.
// The provider has the request and may charge for it, and nobody learns that.
// Or the deadline passes while the call waits for a late alarm to send it, and the
// provider never has it: that costs nothing. Nor does a call answered with an error.
//
// - lost-calls-counted: the day's usage has every call and every probe that
//   the provider received, at no less than it charged, and says how many of them
//   were lost; without those it is exactly what the provider charged for the rest.
// - answered: a call says how it ended; one that no alarm has sent after half its
//   deadline ends there, as `not_started`.
// - the-alarm-is-set-again: a call whose alarm was lost is answered all the same,
//   because the service sets the alarm again while a call waits.
// - counted-at-most: a call that was lost counts as no more than its attempts
//   can have cost: what was learned of an answered one, and the bytes and
//   `max_tokens` of the one without an answer. One not sent costs nothing.
// - cap-remembers: what the provider charged a tier ends above its cap by less
//   than one call, however often the service restarted or a call was lost.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, calledAs, inferenceHost, type Reply } from "../support/inference.ts";

const HEAVY = "stavka/heavy";
const OPUS = "anthropic/claude-opus-5.6";
const JEV = "typesafe/jev-1.13.0";
type Model = typeof OPUS | typeof JEV;
/** Nano-dollars per token, and the tokens a reply ends at (`max_tokens`). */
const PRICE = {
  [OPUS]: { input: 4_000, output: 20_000, longest: 8192 },
  [JEV]: { input: 42, output: 0, longest: 0 },
};
const INPUT = 100;
/** What the provider charges for a reply of so many tokens. */
const charge = (model: Model, output: number): number =>
  INPUT * PRICE[model].input + output * PRICE[model].output;
/** The most it can charge for an attempt whose body has so many characters. */
const most = (model: Model, length: number): number =>
  length * PRICE[model].input + PRICE[model].longest * PRICE[model].output;

/**
 * How a call ends: a `repair` is one whose second attempt the gateway gives up
 * on, the deadline of an `unsent` one passes before the alarm sends it, and an
 * `unstarted` one is given up before its deadline because the alarm does not run.
 * The first alarm of a `resent` one is lost.
 * The connection of an `unanswered` or `halfway` one is lost, and an `error` is
 * answered with one.
 */
const ENDS = ["answer", "restart", "gateway", "unanswered", "halfway", "error"] as const;
type End = (typeof ENDS)[number] | "deadline" | "repair" | "unsent" | "unstarted" | "resent";
/** The deadline of a call that ends by it or is not sent; for the rest it is far away. */
const DEADLINES: Partial<Record<End, number>> = { deadline: 1000, unsent: 100, unstarted: 1200 };
/** What the caller is told; one that asks a service that restarts may be told nothing. */
const SAID = {
  answer: "ok",
  restart: "ok",
  gateway: "timeout",
  deadline: "timeout",
  repair: "timeout",
  unsent: "timeout",
  unstarted: "failed",
  resent: "ok",
  unanswered: "failed",
  halfway: "failed",
  error: "failed",
} as const satisfies Record<End, string>;

type Act =
  /** The owner sets the tier's cap to today's spend plus this many dollars. */
  | { readonly op: "cap"; readonly above: number }
  /** A session asks the tier, or the owner probes a model. */
  | {
      readonly op: "ask" | "probe";
      readonly model: Model;
      readonly output: number;
      readonly end: End;
    };

interface Tally {
  /** What the provider received and charged. */
  calls: number;
  charged: number;
  /** Of these, the calls whose answer nobody read. */
  lost: number;
  lostCharge: number;
}

interface State {
  sent: number;
  /** The charge since the trial opened at which the cap is reached; `null` before one is set. */
  limit: number | null;
  dearest: number;
  act: Act | null;
  /** What was counted for lost calls before this step, and the most this one may add. */
  counted: number;
  most: number | null;
  ask: Tally;
  probe: Tally;
}

const inference = inferenceHost();
const none = (): Tally => ({ calls: 0, charged: 0, lost: 0, lostCharge: 0 });

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-lost-calls",
  maxSteps: 7,
  hosts: { inference },
  state: () => ({
    sent: 0,
    limit: null,
    dearest: 0,
    act: null,
    counted: 0,
    most: null,
    ask: none(),
    probe: none(),
  }),
  choices: (w): Choice<Act>[] =>
    w.state.limit === null
      ? [
          generated<Act>(
            "cap",
            g.object({ op: "cap" as const, above: g.element([0.05, 2]) }) as never,
          ),
        ]
      : [
          generated<Act>(
            "ask",
            g.object({
              op: "ask" as const,
              model: g.element([OPUS] as const),
              output: g.element([1500, 8000]),
              end: g.element([
                ...ENDS,
                "deadline",
                "repair",
                "unsent",
                "unstarted",
                "resent",
              ] as const),
            }) as never,
            2,
          ),
          generated<Act>(
            "probe",
            g.object({
              op: "probe" as const,
              model: g.element([OPUS, JEV] as const),
              output: g.element([50, 1500]),
              end: g.element(ENDS),
            }) as never,
          ),
        ],
  act(w, action) {
    const { state } = w;
    Object.assign(state, {
      act: action,
      counted: w.snapshots.inference.lost.spend_nano_usd,
      most: null,
    });
    if (action.op === "cap") {
      state.limit = Math.round(action.above * 1_000_000_000);
      w.hosts.inference.send({ as: "cap", tier: HEAVY, aboveUsd: action.above });
      return;
    }
    state.sent += 1;
    const id = `{trial}-lost-${state.sent}`;
    const { end, model } = action;
    const usage = { input_tokens: INPUT, output_tokens: model === JEV ? 0 : action.output };
    const restart = end === "restart";
    const answers = {
      status: 200,
      // Long enough for a restart or the deadline to come before it.
      ...(restart || end === "deadline" ? { delayMs: restart ? 1000 : 3000 } : {}),
      json:
        model === JEV
          ? { model: "jev-1.13.0", answers: { clear: { type: "noul", noul: 0.4 } }, usage }
          : {
              content: [{ type: "text", text: end === "repair" ? '{"ok": 1}' : '{"ok": true}' }],
              stop_reason: "end_turn",
              usage,
            },
    };
    const drop = end === "unanswered" || end === "halfway" ? { drop: end } : {};
    const gaveUp = { status: 504, text: "the request to the provider timed out" };
    const script =
      end === "gateway"
        ? [gaveUp]
        : end === "error"
          ? [{ status: 500, text: "upstream connect error" }]
          : end === "repair"
            ? [answers, gaveUp]
            : [{ ...answers, ...drop }];
    w.hosts.inference.send(
      (action.op === "probe"
        ? {
            as: "operator",
            method: "POST",
            path: "/models/probe",
            restart,
            upstream: script.map((answer) => ({ model: calledAs(model), answer })),
            body: { operation: model === JEV ? "classify" : "decide", model },
          }
        : {
            as: "inference",
            method: "POST",
            path: "/v1/decide",
            marker: id,
            restart,
            ...(end === "unsent" ? { lateAlarmMs: 600 } : {}),
            ...(end === "unstarted" ? { lateAlarmMs: 900 } : {}),
            ...(end === "resent" ? { alarmLost: true as const } : {}),
            upstream: script.map((answer) => ({ contains: id, answer })),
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
              deadline_ms: DEADLINES[end] ?? 5000,
            },
          }) satisfies Call,
    );
  },
  reply(w, _sent, raw) {
    const { act, ask, probe } = w.state;
    if (act === null || act.op === "cap") return;
    const { status, body, upstream } = raw as Reply;
    // A call the cap refused was not sent; there is nothing to lose then.
    const attempts = upstream.length;
    const sent = attempts > 0 ? 1 : 0;
    const charged = act.end === "error" ? 0 : attempts * charge(act.model, act.output);
    const { status: said, failure } = (body ?? {}) as { status?: string; failure?: string };
    const tally = act.op === "ask" ? ask : probe;
    if (
      sent === 0 &&
      ((act.end === "unsent" && said === "timeout") ||
        (act.end === "unstarted" && failure === "not_started"))
    ) {
      // It is a call of the tier's all the same, and cost nothing.
      tally.calls += 1;
      w.state.most = 0;
      return;
    }
    if (act.end === "resent") {
      expect(said === "limited" || sent === 1, "the-alarm-is-set-again").toEqual(true);
    }
    if (act.end !== "restart" || sent === 0) {
      expect([status, said], "answered").toEqual([200, sent === 0 ? "limited" : SAID[act.end]]);
    }
    tally.calls += sent;
    tally.charged += charged;
    if (!["answer", "error", "resent"].includes(act.end)) {
      tally.lost += sent;
      tally.lostCharge += charged;
    }
    const last = upstream.at(-1);
    if (SAID[act.end] !== "ok" && last !== undefined) {
      w.state.most = (attempts - 1) * charge(act.model, act.output) + most(act.model, last.length);
    }
    if (act.op === "ask") w.state.dearest = Math.max(w.state.dearest, charged);
  },
  check(w) {
    const { ask, probe, limit, dearest } = w.state;
    const { usage, probes, lost } = w.snapshots.inference;
    const heavy = Object.entries(usage)
      .filter(([key]) => key.includes(` ${HEAVY} `))
      .reduce(
        (sum, [, row]) => ({
          calls: sum.calls + row.calls,
          spend_nano_usd: sum.spend_nano_usd + row.spend_nano_usd,
        }),
        { calls: 0, spend_nano_usd: 0 },
      );
    if (w.state.most !== null) {
      const added = lost.spend_nano_usd - w.state.counted;
      expect(added <= w.state.most, "counted-at-most").toEqual(true);
    }
    if (limit !== null) {
      expect(ask.charged - limit < Math.max(1, dearest), "cap-remembers").toEqual(true);
    }
    expect(
      {
        calls: [heavy.calls, probes.calls],
        lost: lost.calls,
        rest: heavy.spend_nano_usd + probes.spend_nano_usd - lost.spend_nano_usd,
      },
      "lost-calls-counted",
    ).toEqual({
      calls: [ask.calls, probe.calls],
      lost: ask.lost + probe.lost,
      rest: ask.charged - ask.lostCharge + probe.charged - probe.lostCharge,
    });
    for (const [shown, had] of [
      [heavy, ask],
      [probes, probe],
    ] as const) {
      expect(shown.spend_nano_usd >= had.charged, "lost-calls-counted").toEqual(true);
    }
  },
});
