import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { InferenceService } from "../src/inference-service";
import { BackendFailed, BackendUnauthenticated } from "../src/model-backend";
import {
  classifyOk,
  classifyRequest,
  decideRequest,
  decideText,
  HAIKU,
  harness,
  JEV,
  OPUS,
  SETTINGS,
  SONNET,
} from "./harness";

/** Every model answers its probe until `down` is set; then every call fails. */
const provider = () => {
  const state = { down: false };
  const h = harness({
    classify: (call) =>
      state.down
        ? Effect.fail(new BackendUnauthenticated({ message: "key rejected" }))
        : Effect.succeed(classifyOk(call)),
    decide: () =>
      state.down
        ? Effect.fail(new BackendFailed({ message: "provider is down" }))
        : Effect.succeed(decideText('{"ok":true}')),
  });
  const calls = () => h.backend.classifyCalls.length + h.backend.decideCalls.length;
  return { h, state, calls };
};

describe("saving the tier mapping", () => {
  it("changes a cap without a model call, and keeps the probe that allowed the model", async () => {
    const { h, calls } = provider();
    const { before, after, sent } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const before = yield* service.putTiers(SETTINGS);
        const sent = calls();
        const after = yield* service.putTiers({
          ...SETTINGS,
          "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.5 },
        });
        return { before, after, sent: calls() - sent };
      }),
    );
    expect(sent).toBe(0);
    expect(after.tiers["stavka/commander"]).toEqual({
      model: SONNET,
      daily_spend_cap_usd: 0.5,
      last_probe: before.tiers["stavka/commander"]?.last_probe,
    });
    expect(after.tiers["stavka/sergeant"]).toEqual(before.tiers["stavka/sergeant"]);
    expect(after.tiers["stavka/heavy"]).toEqual(before.tiers["stavka/heavy"]);
  });

  it("lowers or raises a cap and unmaps a tier while every provider is failing", async () => {
    const { h, state, calls } = provider();
    const { after, sent, capped, unmapped } = await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* TestClock.setTime(1_000);
        yield* service.putTiers(SETTINGS);
        state.down = true;
        const sent = calls();
        yield* TestClock.setTime(2_000);
        const after = yield* service.putTiers({
          "stavka/sergeant": { model: JEV, daily_spend_cap_usd: 0 },
          "stavka/commander": { model: SONNET, daily_spend_cap_usd: 50 },
          "stavka/heavy": null,
        });
        const afterSave = calls();
        return {
          after,
          sent: afterSave - sent,
          // The new cap of 0 closes the tier at once: no call is made.
          capped: yield* service.classify(classifyRequest()),
          unmapped: yield* service.decide(decideRequest({ tier: "stavka/heavy" })),
        };
      }).pipe(Effect.provide(Layer.merge(h.layer, TestClock.layer()))),
    );
    expect(sent).toBe(0);
    expect(after.updated_at_ms).toBe(2_000);
    expect(after.tiers["stavka/sergeant"]).toMatchObject({
      model: JEV,
      daily_spend_cap_usd: 0,
      last_probe: { status: "ok", probed_at_ms: 1_000 },
    });
    expect(after.tiers["stavka/commander"]).toMatchObject({ daily_spend_cap_usd: 50 });
    expect(after.tiers["stavka/heavy"]).toBeNull();
    expect(capped).toMatchObject({ status: "limited", reason: "spend_cap" });
    expect(unmapped.status).toBe("failed");
    expect(h.live().classify).toHaveLength(0);
  });

  it("probes only the tier whose model changed", async () => {
    const { h } = provider();
    const { after, classifyProbes, decideProbes } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers(SETTINGS);
        const classifyBefore = h.backend.classifyCalls.length;
        const decideBefore = h.backend.decideCalls.length;
        const after = yield* service.putTiers({
          ...SETTINGS,
          "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 2 },
        });
        return {
          after,
          classifyProbes: h.backend.classifyCalls.slice(classifyBefore).map((call) => call.model),
          decideProbes: h.backend.decideCalls.length - decideBefore,
        };
      }),
    );
    expect(classifyProbes).toEqual([HAIKU]);
    expect(decideProbes).toBe(0);
    expect(after.tiers["stavka/sergeant"]).toMatchObject({
      model: HAIKU,
      daily_spend_cap_usd: 2,
      last_probe: { status: "ok", model: HAIKU },
    });
  });

  it("saves nothing, not even a cap, when the one changed model fails its probe", async () => {
    const { h, state } = provider();
    const { before, error, after } = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        const before = yield* service.putTiers(SETTINGS);
        state.down = true;
        const error = yield* Effect.flip(
          service.putTiers({
            "stavka/sergeant": { model: HAIKU, daily_spend_cap_usd: 1 },
            "stavka/commander": { model: SONNET, daily_spend_cap_usd: 0.5 },
            "stavka/heavy": null,
          }),
        );
        return { before, error, after: yield* service.getTiers };
      }),
    );
    expect(error).toMatchObject({
      _tag: "ProbeRejectedError",
      probes: [{ status: "unauthenticated", operation: "classify", model: HAIKU }],
    });
    expect(after.tiers).toEqual(before.tiers);
    expect(after.updated_at_ms).toBe(before.updated_at_ms);
  });

  it("probes a tier that is mapped again after it was unmapped", async () => {
    const { h } = provider();
    const probes = await h.run(
      Effect.gen(function* () {
        const service = yield* InferenceService;
        yield* service.putTiers(SETTINGS);
        yield* service.putTiers({ ...SETTINGS, "stavka/heavy": null });
        const before = h.backend.decideCalls.length;
        yield* service.putTiers(SETTINGS);
        return h.backend.decideCalls.slice(before).map((call) => call.model);
      }),
    );
    expect(probes).toEqual([OPUS]);
  });

  it("still probes every model on the first save", async () => {
    const { h } = provider();
    await h.run(InferenceService.use((service) => service.putTiers(SETTINGS)));
    expect(h.backend.classifyCalls.map((call) => call.model)).toEqual([JEV]);
    expect(h.backend.decideCalls.map((call) => call.model).sort()).toEqual([OPUS, SONNET]);
  });
});
