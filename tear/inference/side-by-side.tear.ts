// Pass 1. Calls side by side under a spend cap (`PRODUCT.md` 4.5,
// `services/inference/README.md` "Spend cap"): the owner leaves a tier a
// little to spend, and several sessions ask it at the same moment, beside
// others that ask a tier with room for all of them. Once the cap is reached the
// owner raises it, mostly.
//
// - cap-holds-side-by-side: however many calls are made together, the day's
//   spend ends above the cap by less than one call, a call that needs its one
//   repair included.
// - closed-only-when-reached: a refusal names the next UTC midnight only once
//   the spend itself has reached the cap. Room that other calls hold comes
//   back when they end.
// - a-cap-is-for-one-tier: the tier with room is always answered, and a call
//   that is alone on the other one is too, until that one's own spend has
//   reached its cap, whatever the first tier spends or has open.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply, type Spent } from "../support/inference.ts";

const HEAVY = "stavka/heavy";
/** Keeps the cap of the stack's own mapping, far above what these trials spend. */
const COMMANDER = "stavka/commander";
/** Nano-dollars per token of `anthropic/claude-opus-5.6`, the heavy tier's model. */
const NANO = { input: 4_000, output: 20_000 };
/** What the provider counts of a short request: far less than its text allows. */
const INPUT = 100;
/**
 * A long situation in a script of three bytes to a character, of which the
 * provider counts every byte as a token, the most there can be. With its repair
 * such a call costs $1.76, and its characters say half of that: under a cap of
 * `ROOMY` dollars they have room for three, and its bytes for one.
 */
const LONG = "ა".repeat(60_000);
const LONG_INPUT = 180_000;
const ROOMY = 3;

type Act =
  /** The owner sets the tier's cap to today's spend plus this many dollars. */
  | { readonly op: "cap"; readonly above: number }
  /** Sessions ask the capped tier together. */
  | {
      readonly op: "ask";
      readonly sessions: number;
      /** Sessions that ask the tier with room at the same moment, just before them. */
      readonly beside: number;
      /** The tokens of each reply; `max_tokens` is 8192. */
      readonly output: number;
      /** The first reply does not match the schema, so the call is two replies. */
      readonly repaired: boolean;
      /** The requests to the capped tier hold `LONG`. */
      readonly long: boolean;
    };

interface State {
  step: number;
  sent: number;
  /** The dollars the cap left when it was set last; `null` before that. */
  above: number | null;
  /** The cap was set in this step. */
  capped: boolean;
  /** The spend since the trial opened at which that cap is reached. */
  limit: number;
  /** What the dearest call since then cost. */
  dearest: number;
  /** Refusals of this step that named the next midnight. */
  untilMidnight: number;
  /** The calls of this step to the capped tier, and whether it had reached its cap before. */
  heavy: number;
  closed: boolean;
}

const inference = inferenceHost();

/** The capped tier's spend since the trial opened. */
const spentOn = (usage: Readonly<Record<string, Spent>>): number =>
  Object.entries(usage)
    .filter(([key]) => key.includes(` ${HEAVY} `))
    .reduce((sum, [, row]) => sum + row.spend_nano_usd, 0);

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-side-by-side",
  maxSteps: 6,
  concurrency: 2,
  hosts: { inference },
  state: () => ({
    step: -1,
    sent: 0,
    above: null,
    capped: false,
    limit: 0,
    dearest: 0,
    untilMidnight: 0,
    heavy: 0,
    closed: false,
  }),
  choices(w): Choice<Act>[] {
    const { above } = w.state;
    const cap = generated<Act>(
      "cap",
      g.object({ op: "cap" as const, above: g.element([0.001, 0.2, 0.2, ROOMY]) }) as never,
      3,
    );
    if (above === null) return [cap];
    const ask = { op: "ask" as const, repaired: g.element([false, true, true]) };
    const short = {
      sessions: g.element([0, 0, 1, 1, 2, 4]),
      beside: g.element([0, 2, 4]),
      output: g.element([50, 1500, 8000, 8000, 8000]),
    };
    const long = { sessions: g.int(3, 4), beside: g.constant(0), output: g.constant(8000) };
    return [
      generated<Act>("ask", g.object({ ...ask, ...short, long: g.constant(false) }) as never),
      ...(w.snapshots.inference.headroom[HEAVY] === 0 ? [cap] : []),
      ...(above === ROOMY
        ? [
            generated<Act>(
              "ask-long",
              g.object({ ...ask, ...long, long: g.constant(true) }) as never,
              3,
            ),
          ]
        : []),
    ];
  },
  act(w, action) {
    const { state } = w;
    if (state.step !== w.step) {
      state.step = w.step;
      state.untilMidnight = 0;
      state.heavy = 0;
      state.closed = w.snapshots.inference.headroom[HEAVY] === 0;
      state.capped = action.op === "cap";
      // It is saved once and alone: a call beside it could be under either cap.
    } else if (state.capped || action.op === "cap") return;
    if (action.op === "cap") {
      state.above = action.above;
      state.limit = spentOn(w.snapshots.inference.usage) + Math.round(action.above * 1_000_000_000);
      state.dearest = 0;
      w.hosts.inference.send({ as: "cap", tier: HEAVY, aboveUsd: action.above });
      return;
    }
    const texts = action.repaired ? ['{"ok": 1}', '{"ok": true}'] : ['{"ok": true}'];
    const heavyInput = action.long ? LONG_INPUT : INPUT;
    const costs = texts.length * (heavyInput * NANO.input + action.output * NANO.output);
    state.heavy += action.sessions;
    if (action.sessions > 0) state.dearest = Math.max(state.dearest, costs);
    for (let session = 0; session < action.beside + action.sessions; session += 1) {
      const tier = session < action.beside ? COMMANDER : HEAVY;
      const long = action.long && tier === HEAVY;
      state.sent += 1;
      // Of one length: a call is found by its id, which no other may hold.
      const id = `{trial}-side-${String(state.sent).padStart(3, "0")}`;
      w.hosts.inference.send({
        as: "inference",
        method: "POST",
        path: "/v1/decide",
        marker: id,
        upstream: texts.map((text) => ({
          contains: id,
          answer: {
            status: 200,
            // Long enough for the calls of a round to be out together.
            delayMs: 150,
            json: {
              content: [{ type: "text", text }],
              stop_reason: "end_turn",
              usage: { input_tokens: long ? LONG_INPUT : INPUT, output_tokens: action.output },
            },
          },
        })),
        body: {
          request_id: id,
          tier,
          instructions: "Answer with an object whose `ok` is true.",
          input: { marker: id, ...(long ? { situation: LONG } : {}) },
          output_schema: {
            type: "object",
            properties: { ok: { type: "boolean" } },
            required: ["ok"],
          },
          deadline_ms: 5000,
        },
      } satisfies Call);
    }
  },
  reply(w, sent, raw) {
    const call = sent.action as Extract<Call, { as: "cap" | "inference" }>;
    const reply = raw as Reply;
    expect(reply.status, "answered").toEqual(200);
    if (call.as === "cap") return;
    const body = reply.body as { status: string; reason?: string };
    const refused = body.status === "limited";
    expect(
      [body.status, body.reason ?? null, reply.upstream.length],
      "asked-once-or-refused",
    ).toEqual(refused ? ["limited", "spend_cap", 0] : ["ok", null, call.upstream?.length ?? 0]);
    const { tier } = call.body as { readonly tier: string };
    if (tier === COMMANDER || (w.state.heavy === 1 && !w.state.closed)) {
      expect([tier, body.status], "a-cap-is-for-one-tier").toEqual([tier, "ok"]);
    }
    if (refused && reply.opens === "next midnight") w.state.untilMidnight += 1;
  },
  check(w) {
    const { above, limit, dearest, untilMidnight } = w.state;
    if (above === null) return;
    const { usage, headroom } = w.snapshots.inference;
    const spent = spentOn(usage);
    assert(
      spent - limit < Math.max(1, dearest),
      "cap-holds-side-by-side",
      `the day's spend ended ${spent - limit} nano-dollars above the cap; the dearest call cost ${dearest}`,
    );
    if (headroom[HEAVY] !== 0) expect(untilMidnight, "closed-only-when-reached").toEqual(0);
  },
});
