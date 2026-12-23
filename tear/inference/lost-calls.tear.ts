// Pass 1. Calls that are open when the service restarts (`PRODUCT.md` 4.5,
// `services/inference/README.md` "Spend cap"), as in a deployment: the provider
// has the request and charges for it, and nobody is left to read its answer.
//
// - lost-calls-counted: the day's usage has every call and every probe that
//   the provider received, at no less than it charged, and says how many of them
//   were lost; without those it is exactly what the provider charged for the rest.
// - cap-remembers: what the provider charged a tier ends above its cap by less
//   than one call, however often the service restarted.
import { type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "../support/inference.ts";

const HEAVY = "stavka/heavy";
const OPUS = "anthropic/claude-opus-5.6";
const INPUT = 100;
/** Nano-dollars the provider charges for a reply of so many tokens. */
const charge = (output: number): number => INPUT * 4_000 + output * 20_000;

type Act =
  /** The owner sets the tier's cap to today's spend plus this many dollars. */
  | { readonly op: "cap"; readonly above: number }
  /** A session asks the tier, or the owner probes its model. */
  | {
      readonly op: "ask" | "probe";
      readonly output: number;
      /** The service restarts while the provider works on it. */
      readonly restart: boolean;
    };

interface Tally {
  /** What the provider received and charged. */
  calls: number;
  charged: number;
  /** Of these, the calls whose answer came to a service that had stopped. */
  lost: number;
  lostCharge: number;
}

interface State {
  sent: number;
  /** The charge since the trial opened at which the cap is reached; `null` before one is set. */
  limit: number | null;
  dearest: number;
  act: Act | null;
  ask: Tally;
  probe: Tally;
}

const inference = inferenceHost();
const none = (): Tally => ({ calls: 0, charged: 0, lost: 0, lostCharge: 0 });

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-lost-calls",
  maxSteps: 7,
  hosts: { inference },
  state: () => ({ sent: 0, limit: null, dearest: 0, act: null, ask: none(), probe: none() }),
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
              output: g.element([1500, 8000]),
              restart: g.bool(),
            }) as never,
            2,
          ),
          generated<Act>(
            "probe",
            g.object({
              op: "probe" as const,
              output: g.element([50, 1500]),
              restart: g.bool(),
            }) as never,
          ),
        ],
  act(w, action) {
    const { state } = w;
    state.act = action;
    if (action.op === "cap") {
      state.limit = Math.round(action.above * 1_000_000_000);
      w.hosts.inference.send({ as: "cap", tier: HEAVY, aboveUsd: action.above });
      return;
    }
    state.sent += 1;
    const id = `{trial}-lost-${state.sent}`;
    const answer = {
      status: 200,
      // Long enough for a restart to come before it.
      ...(action.restart ? { delayMs: 1000 } : {}),
      json: {
        content: [{ type: "text", text: '{"ok": true}' }],
        stop_reason: "end_turn",
        usage: { input_tokens: INPUT, output_tokens: action.output },
      },
    };
    w.hosts.inference.send(
      (action.op === "probe"
        ? {
            as: "operator",
            method: "POST",
            path: "/models/probe",
            restart: action.restart,
            upstream: [{ model: OPUS, answer }],
            body: { operation: "decide", model: OPUS },
          }
        : {
            as: "inference",
            method: "POST",
            path: "/v1/decide",
            marker: id,
            restart: action.restart,
            upstream: [{ contains: id, answer }],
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
          }) satisfies Call,
    );
  },
  reply(w, _sent, raw) {
    const { act, ask, probe } = w.state;
    if (act === null || act.op === "cap") return;
    const { status, upstream } = raw as Reply;
    // A call the cap refused was not sent; there is nothing open to lose then.
    const sent = upstream.length;
    if (!act.restart || sent === 0) expect(status, "answered").toEqual(200);
    const tally = act.op === "ask" ? ask : probe;
    tally.calls += sent;
    tally.charged += sent * charge(act.output);
    if (act.restart) {
      tally.lost += sent;
      tally.lostCharge += sent * charge(act.output);
    }
    if (act.op === "ask") w.state.dearest = Math.max(w.state.dearest, sent * charge(act.output));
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
