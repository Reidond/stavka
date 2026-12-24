// The prompt cache of a decision (`services/inference/README.md` "Prompt
// cache", "Configuration"): the Commander decides on the commander tier (the
// general) and on the heavy tier (the debrief), both saved as Opus 5.6, and
// the provider answers by what the request carried.
//
// - marked-for-the-general-only: as shipped (`PROMPT_CACHE` is `1h` in the
//   service's `wrangler.jsonc`), the general's system prompt carries the
//   documented marker with that lifetime; a debrief's never does, and with
//   `PROMPT_CACHE=off` nothing does.
// - tokens-in-the-contract: the result's `usage.input_tokens` counts the
//   cached tokens with the others.
// - cached-at-its-price: the spend prices tokens read from the cache at $0.20
//   and tokens written for an hour at $8 per million, the rest at $4 in and
//   $20 out.
import { type Choice, choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import { type Call, inferenceHost, type Reply } from "./inference.ts";
import { TIERS } from "./stack.ts";

const OPUS = "anthropic/claude-opus-5.6";
const NANO_PER_TOKEN = { input: 4_000, read: 200, written: 8_000, output: 20_000 };
const DECIDING = ["stavka/commander", "stavka/heavy"] as const;
type Deciding = (typeof DECIDING)[number];

const MARKER = '"cache_control"';
const marked = (lifetime: string): string =>
  `"cache_control":{"type":"ephemeral","ttl":"${lifetime}"}`;

export type Act =
  /** The owner saves Opus 5.6 for the general as well. */
  | { readonly op: "map" }
  | {
      readonly op: "decide";
      readonly tier: Deciding;
      /** What the provider says it read anew, read from its cache and wrote to it. */
      readonly fresh: number;
      readonly read: number;
      readonly written: number;
      readonly out: number;
    };
type Decide = Extract<Act, { op: "decide" }>;

export interface Owed {
  calls: number;
  input_tokens: number;
  output_tokens: number;
  spend_nano_usd: number;
}

/**
 * Which of the three answers a request got is read from its output tokens:
 * `out` when it carried no marker, `out + 1` with the documented one and
 * `out + 2` with any other.
 */
const SHAPES = ["unmarked", "cached", "marked otherwise"] as const;

const answer = (usage: Readonly<Record<string, number>>) => ({
  status: 200,
  json: { content: [{ type: "text", text: '{"ok":true}' }], stop_reason: "end_turn", usage },
});

/** The lifetime the service ships with. */
const SHIPPED = "1h";

export const promptCacheModel = (setting: "shipped" | "off") => {
  const lifetime = setting === "off" ? null : SHIPPED;
  const inference = inferenceHost(setting === "off" ? { vars: { PROMPT_CACHE: "off" } } : {});
  const expected = (act: Decide): (typeof SHAPES)[number] =>
    lifetime !== null && act.tier === "stavka/commander" ? "cached" : "unmarked";

  return test<
    Act,
    { act: Act | null; sent: number; owed: Record<Deciding, Owed> },
    { inference: typeof inference }
  >({
    id: lifetime === null ? "inference-prompt-cache-off" : "inference-prompt-cache",
    maxSteps: 8,
    hosts: { inference },
    state: () => ({
      act: null,
      sent: 0,
      owed: {
        "stavka/commander": { calls: 0, input_tokens: 0, output_tokens: 0, spend_nano_usd: 0 },
        "stavka/heavy": { calls: 0, input_tokens: 0, output_tokens: 0, spend_nano_usd: 0 },
      },
    }),
    choices(w): Choice<Act>[] {
      if (w.state.act === null) return [choice<Act>({ op: "map" })];
      return [
        generated<Act>(
          "decide",
          g.object({
            op: "decide" as const,
            tier: g.element(DECIDING),
            fresh: g.element([40, 900]),
            read: g.element([0, 1400]),
            written: g.element([0, 1400]),
            out: g.element([90, 400]),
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
          // The probe the save makes carries no marker of a trial.
          upstream: [{ lacks: "{trial}", model: OPUS, answer: { status: 200, wellFormed: true } }],
          body: { ...TIERS, "stavka/commander": { ...TIERS["stavka/commander"], model: OPUS } },
        } satisfies Call);
        return;
      }
      w.state.sent += 1;
      const id = `{trial}-cache-${w.state.sent}`;
      const { fresh, read, written, out } = action;
      w.hosts.inference.send({
        as: "inference",
        method: "POST",
        path: "/v1/decide",
        marker: id,
        // The first entry a request matches answers it.
        upstream: [
          {
            contains: id,
            lacks: MARKER,
            answer: answer({ input_tokens: fresh, output_tokens: out }),
          },
          {
            contains: id,
            lacks: marked(lifetime ?? SHIPPED),
            answer: answer({ input_tokens: fresh, output_tokens: out + 2 }),
          },
          {
            contains: id,
            answer: answer({
              input_tokens: fresh,
              cache_read_input_tokens: read,
              cache_creation_input_tokens: written,
              output_tokens: out + 1,
            }),
          },
        ],
        body: {
          request_id: id,
          tier: action.tier,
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
    reply(w, _sent, raw) {
      const act = w.state.act as Act;
      const reply = raw as Reply;
      if (act.op === "map") {
        expect(reply.status, "mapping-saved").toEqual(200);
        return;
      }
      const result = reply.body as {
        status: string;
        usage?: { input_tokens: number; output_tokens: number };
      };
      const usage = result.usage ?? { input_tokens: 0, output_tokens: 0 };
      const shape = expected(act);
      expect(
        { status: result.status, shape: SHAPES[usage.output_tokens - act.out] ?? "none" },
        "marked-for-the-general-only",
      ).toEqual({ status: "ok", shape });
      const cached = shape === "cached";
      const input = act.fresh + (cached ? act.read + act.written : 0);
      const output = act.out + (cached ? 1 : 0);
      expect(usage.input_tokens, "tokens-in-the-contract").toEqual(input);
      const owed = w.state.owed[act.tier];
      owed.calls += 1;
      owed.input_tokens += input;
      owed.output_tokens += output;
      owed.spend_nano_usd +=
        act.fresh * NANO_PER_TOKEN.input +
        (cached ? act.read * NANO_PER_TOKEN.read + act.written * NANO_PER_TOKEN.written : 0) +
        output * NANO_PER_TOKEN.output;
    },
    check(w) {
      const used: Record<Deciding, Owed> = {
        "stavka/commander": { calls: 0, input_tokens: 0, output_tokens: 0, spend_nano_usd: 0 },
        "stavka/heavy": { calls: 0, input_tokens: 0, output_tokens: 0, spend_nano_usd: 0 },
      };
      for (const [key, row] of Object.entries(w.snapshots.inference.usage)) {
        const tier = DECIDING.find((name) => key.includes(` ${name} `));
        if (tier === undefined) continue;
        used[tier].calls += row.calls;
        used[tier].input_tokens += row.input_tokens;
        used[tier].output_tokens += row.output_tokens;
        used[tier].spend_nano_usd += row.spend_nano_usd;
      }
      expect(used, "cached-at-its-price").toEqual(w.state.owed);
    },
  });
};
