// Pass 1. The tier mapping and where calls go (`PRODUCT.md` 4.3,
// `packages/inference-api/README.md`, `services/inference/README.md` "Models",
// "Saving the mapping"): the owner saves mappings on the Models page while the
// Commander's sergeants classify and its general decides.
//
// - `PUT /models/tiers` replaces the whole mapping. A model is saved only
//   after a probe of that exact model succeeds; only tiers whose model
//   changed are probed; one failed probe (409) or a model without a price or
//   a moving alias (400) saves nothing, and the refusal of an alias says that it
//   is one, not that a price is missing. What is read back is what was saved.
// - A save that names an older mapping than the saved one (`expected_updated_at_ms`)
//   is refused as such (409) and costs nothing: none of its models is probed.
// - Callers name a tier: a call goes to the model the tier maps to, called
//   as `typesafe/jev` for `typesafe/jev-1.13.0` and as written otherwise; an
//   unmapped tier is `failed` without a call; a cap of 0 closes the tier.
import { assert, type Choice, expect, g, generated, test } from "@anomaly/tear/mbt";

import {
  type Call,
  calledAs,
  inferenceHost,
  type Reply,
  type SavedTier,
  type Tier,
  TIER_NAMES,
} from "../support/inference.ts";

/** Per tier: documented models with a price, then ids that can never be saved. */
const CANDIDATES: Record<Tier, ReadonlyArray<string | null>> = {
  "stavka/sergeant": [
    "typesafe/jev-1.13.0",
    "typesafe/jev-1.14.0",
    "anthropic/claude-haiku-5.5",
    "anthropic/claude-opus-5.6",
    null,
    "anthropic/claude-haiku-9",
  ],
  "stavka/commander": [
    "anthropic/claude-sonnet-5.5",
    "anthropic/claude-opus-5.6",
    null,
    "anthropic/claude-sonnet-latest",
  ],
  "stavka/heavy": ["anthropic/claude-opus-5.6", "anthropic/claude-opus-5.5", null],
};

/** The README's price table. */
const PRICED = new Set([
  "typesafe/jev-1.13.0",
  "typesafe/jev-1.14.0",
  "anthropic/claude-haiku-5.5",
  "anthropic/claude-sonnet-5.5",
  "anthropic/claude-opus-5.5",
  "anthropic/claude-opus-5.6",
]);
const isAlias = (model: string): boolean => /latest$/i.test(model);

type Setting = { readonly model: string; readonly daily_spend_cap_usd: number } | null;
type Mapping = Record<Tier, Setting>;
/** How the provider answers the probes of a save: all of them, or all but those of the last model. */
type Probes = "ok" | "rejected" | "last-rejected";

type Act =
  | {
      readonly op: "save";
      readonly sergeant: number;
      readonly commander: number;
      readonly heavy: number;
      readonly cap: number;
      readonly probes: Probes;
      /** Made from a mapping that has been saved over since. */
      readonly stale: boolean;
    }
  | { readonly op: "classify" }
  | { readonly op: "decide"; readonly tier: "stavka/commander" | "stavka/heavy" };

interface State {
  sent: number;
  step: number;
  /** How many actions the step has. */
  together: number;
  /** The mapping the step started from. */
  start: Mapping;
  /** What the saves of this step asked for, how their probes were answered, and the ones saved. */
  saves: Mapping[];
  probes: Probes[];
  accepted: Mapping[];
}

/** When a mapping was saved that is not the saved one any more: no mapping of the stack is that old. */
const LONG_AGO_MS = 1;

const EMPTY: Mapping = {
  "stavka/sergeant": null,
  "stavka/commander": null,
  "stavka/heavy": null,
};

const settingOf = (saved: SavedTier | null): Setting =>
  saved === null
    ? null
    : { model: saved.model, daily_spend_cap_usd: saved.daily_spend_cap_usd as number };

const mappingOf = (tiers: Readonly<Record<Tier, SavedTier | null>>): Mapping => ({
  "stavka/sergeant": settingOf(tiers["stavka/sergeant"]),
  "stavka/commander": settingOf(tiers["stavka/commander"]),
  "stavka/heavy": settingOf(tiers["stavka/heavy"]),
});

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The answer to the probe of a model that is being saved. */
const probeAnswer = (probes: "ok" | "rejected") =>
  probes === "ok"
    ? { status: 200, wellFormed: true as const }
    : {
        status: 401,
        json: { errors: [{ code: 2009, message: "AiGatewayError: 2009: Unauthorized" }] },
      };

/** The documented outcome of a save that is alone in its step. */
const expectedSave = (start: Mapping, wanted: Mapping, probes: Probes): number => {
  const changed = TIER_NAMES.flatMap((tier) => {
    const model = wanted[tier]?.model;
    return model === undefined || model === start[tier]?.model ? [] : [model];
  });
  if (changed.some((model) => isAlias(model) || !PRICED.has(model))) return 400;
  if (changed.length > 0 && probes !== "ok") return 409;
  return 200;
};

const inference = inferenceHost({ caps: true });

export default test<Act, State, { inference: typeof inference }>({
  id: "inference-tiers",
  maxSteps: 10,
  // The owner saves while the Commander calls.
  concurrency: 2,
  hosts: { inference },
  state: () => ({
    sent: 0,
    step: -1,
    together: 0,
    start: EMPTY,
    saves: [],
    probes: [],
    accepted: [],
  }),
  choices(): Choice<Act>[] {
    return [
      generated(
        "save",
        g.object({
          op: "save" as const,
          sergeant: g.int(0, 5),
          commander: g.int(0, 3),
          heavy: g.int(0, 2),
          cap: g.element([0, 1, 50]),
          probes: g.frequency<Probes>(
            [3, g.constant("ok")],
            [1, g.constant("rejected")],
            [2, g.constant("last-rejected")],
          ),
          stale: g.frequency<boolean>([3, g.constant(false)], [1, g.constant(true)]),
        }),
        2,
      ),
      generated("classify", g.object({ op: "classify" as const })),
      generated(
        "decide",
        g.object({
          op: "decide" as const,
          tier: g.element(["stavka/commander", "stavka/heavy"] as const),
        }),
      ),
    ];
  },
  act(w, action) {
    const state = w.state;
    if (state.step !== w.step) {
      state.step = w.step;
      state.start = mappingOf(w.snapshots.inference.tiers);
      state.saves = [];
      state.probes = [];
      state.accepted = [];
      state.together = 0;
    }
    state.together += 1;
    if (action.op === "save") {
      const pick = (tier: Tier, index: number): Setting => {
        const model = CANDIDATES[tier][index] ?? null;
        return model === null ? null : { model, daily_spend_cap_usd: action.cap };
      };
      const wanted: Mapping = {
        "stavka/sergeant": pick("stavka/sergeant", action.sergeant),
        "stavka/commander": pick("stavka/commander", action.commander),
        "stavka/heavy": pick("stavka/heavy", action.heavy),
      };
      if (!action.stale) state.saves.push(wanted);
      const probed = TIER_NAMES.flatMap((tier) => {
        const model = wanted[tier]?.model;
        return model === undefined || model === state.start[tier]?.model ? [] : [model];
      });
      w.hosts.inference.send({
        as: "operator",
        method: "PUT",
        path: "/models/tiers",
        body: action.stale ? { ...wanted, expected_updated_at_ms: LONG_AGO_MS } : wanted,
        // Probes carry no marker: these entries answer calls without the trial's.
        upstream: probed.map((model) => ({
          lacks: "{trial}",
          model: calledAs(model),
          answer: probeAnswer(
            action.probes === "last-rejected"
              ? model === probed.at(-1)
                ? "rejected"
                : "ok"
              : action.probes,
          ),
        })),
      } satisfies Call);
      if (!action.stale) state.probes.push(action.probes);
      return;
    }
    state.sent += 1;
    const id = `{trial}-route-${state.sent}`;
    const tier = action.op === "classify" ? "stavka/sergeant" : action.tier;
    w.hosts.inference.send({
      as: "inference",
      method: "POST",
      path: action.op === "classify" ? "/v1/classify" : "/v1/decide",
      marker: id,
      upstream: [{ contains: id, answer: { status: 200, wellFormed: true } }],
      body:
        action.op === "classify"
          ? {
              request_id: id,
              tier,
              state: { marker: id },
              questions: { clear: { type: "noul", text: "Is the objective clear?" } },
              deadline_ms: 5000,
            }
          : {
              request_id: id,
              tier,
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
  reply(w, sent, raw) {
    const call = sent.action as Call;
    const reply = raw as Reply;
    const state = w.state;
    if (call.as === "operator") {
      const wanted = call.body as Mapping & { readonly expected_updated_at_ms?: number };
      if (wanted.expected_updated_at_ms !== undefined) {
        const { error } = reply.body as { readonly error?: { readonly code?: string } };
        expect([reply.status, error?.code], "a-save-from-an-old-mapping-is-refused").toEqual([
          409,
          "MAPPING_CHANGED",
        ]);
        // The calls of an action beside it cannot be told from its probes.
        if (state.together === 1) {
          expect(reply.upstream, "a-save-from-an-old-mapping-is-refused").toEqual([]);
        }
        return;
      }
      if (reply.status === 200) {
        state.accepted.push(wanted);
        const echoed = (reply.body as { tiers: Record<Tier, SavedTier | null> }).tiers;
        expect(mappingOf(echoed), "save-echo").toEqual(wanted);
        for (const tier of TIER_NAMES) {
          const saved = echoed[tier] as {
            model: string;
            last_probe?: { status?: string; model?: string };
          } | null;
          if (saved !== null) {
            // The probe that allowed the model is a successful probe of that model.
            expect(
              { status: saved.last_probe?.status, model: saved.last_probe?.model },
              "saved-after-ok-probe",
            ).toEqual({ status: "ok", model: saved.model });
          }
        }
      }
      if (state.saves.length === 1) {
        expect(reply.status, "save-status").toEqual(
          expectedSave(state.start, wanted, state.probes[0] ?? "ok"),
        );
        const never = TIER_NAMES.map((tier) => wanted[tier]?.model ?? null).find(
          (model) => model !== null && (isAlias(model) || !PRICED.has(model)),
        );
        if (never != null) {
          const said = JSON.stringify(reply.body).includes("is a moving alias");
          expect([never, said], "an-alias-is-refused-as-one").toEqual([never, isAlias(never)]);
        }
      }
      return;
    }
    if (call.as !== "inference") return;
    const body = reply.body as { status: string; reason?: string; model?: string };
    const tier = (call.body as { tier: Tier }).tier;
    assert(reply.status === 200, "call-answered", `${tier} call answered HTTP ${reply.status}`);
    assert(
      reply.upstream.length <= (call.path === "/v1/decide" ? 2 : 1),
      "answered-once",
      `a ${tier} call caused ${reply.upstream.length} model calls`,
    );
    const mapped = [state.start[tier], ...state.saves.map((save) => save[tier])];
    const models = mapped.flatMap((setting) => (setting === null ? [] : [setting.model]));
    if (state.saves.length === 0 && state.start[tier] === null) {
      expect([body.status, reply.upstream.length], "unmapped-fails-without-call").toEqual([
        "failed",
        0,
      ]);
    }
    if (state.saves.length === 0 && state.start[tier]?.daily_spend_cap_usd === 0) {
      expect([body.status, body.reason, reply.upstream.length], "cap-zero-closes").toEqual([
        "limited",
        "spend_cap",
        0,
      ]);
    }
    for (const upstream of reply.upstream) {
      assert(
        models.some((model) => calledAs(model) === upstream.model),
        "routed-to-mapped-model",
        `a ${tier} call went to ${upstream.model}; the tier mapped to ${models.join(" or ") || "nothing"}`,
      );
    }
    if (body.status === "ok") {
      assert(
        models.includes(String(body.model)),
        "answered-by-mapped-model",
        `a ${tier} call was answered by ${String(body.model)}`,
      );
    }
  },
  check(w) {
    if (w.state.step !== w.step) return;
    const now = mappingOf(w.snapshots.inference.tiers);
    const candidates = [w.state.start, ...w.state.accepted];
    assert(
      candidates.some((candidate) => same(candidate, now)),
      "mapping-readback",
      `the mapping read back is ${JSON.stringify(now)}; saved: ${JSON.stringify(candidates)}`,
    );
  },
});
