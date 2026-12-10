import { InferenceApi } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/unstable/http";
import { HttpApiClient } from "effect/unstable/httpapi";
import { describe, expect, it } from "vitest";

import { makeWebHandler } from "../src/http";
import { BackendFailed } from "../src/model-backend";
import { replayInferenceLayer } from "../src/replay-service";
import {
  classifyOk,
  classifyRequest,
  decideRequest,
  decideText,
  ENV,
  harness,
  JEV,
  OPUS,
  SETTINGS,
  withProbes,
} from "./harness";

const ORIGIN = "https://inference.internal";

const json = (method: string, path: string, body?: unknown): Request =>
  new Request(`${ORIGIN}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });

describe("InferenceApi over the web handler", () => {
  it("serves the contract to a client derived from it, as a service binding would", async () => {
    const h = harness(withProbes({}));
    const { handler } = makeWebHandler(h.layer);
    // A service binding is a `fetch`; the handler stands in for it here.
    const binding = Layer.succeed(FetchHttpClient.Fetch, ((input, init) =>
      handler(new Request(input, init))) as typeof globalThis.fetch);
    const results = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* HttpApiClient.make(InferenceApi, { baseUrl: ORIGIN });
        const proposed = yield* client.inference.getTiers();
        const saved = yield* client.inference.putTiers({ payload: SETTINGS });
        const classified = yield* client.inference.classify({ payload: classifyRequest() });
        const decided = yield* client.inference.decide({ payload: decideRequest() });
        const probed = yield* client.inference.probe({
          payload: { operation: "classify", model: JEV },
        });
        const usage = yield* client.inference.usage({ query: {} });
        return { proposed, saved, classified, decided, probed, usage };
      }).pipe(Effect.provide(FetchHttpClient.layer.pipe(Layer.provide(binding)))),
    );
    expect(results.proposed.updated_at_ms).toBeNull();
    expect(results.saved.tiers["stavka/sergeant"]?.last_probe?.status).toBe("ok");
    expect(results.classified.status).toBe("ok");
    expect(results.decided).toMatchObject({ status: "ok", output: { orders: [] } });
    expect(results.probed).toMatchObject({ status: "ok", model: JEV });
    expect(results.usage.rows.map((row) => [row.tier, row.calls])).toEqual([
      ["stavka/commander", 1],
      ["stavka/sergeant", 1],
    ]);
  });

  it("answers a model failure with HTTP 200 and the status in the body", async () => {
    const h = harness(
      withProbes({ classify: () => Effect.fail(new BackendFailed({ message: "provider error" })) }),
    );
    const { handler } = makeWebHandler(h.layer);
    await handler(json("PUT", "/v1/tiers", SETTINGS));
    const response = await handler(json("POST", "/v1/classify", classifyRequest()));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "failed",
      request_id: "c-1",
      message: "provider error",
    });
  });

  it("answers 409 PROBE_REJECTED with the failing probes and saves nothing", async () => {
    const h = harness({
      classify: (call) => Effect.succeed(classifyOk(call)),
      decide: (call) =>
        call.model === OPUS
          ? Effect.fail(new BackendFailed({ message: "Model not found" }))
          : Effect.succeed(decideText('{"ok":true}')),
    });
    const { handler } = makeWebHandler(h.layer);
    const response = await handler(json("PUT", "/v1/tiers", SETTINGS));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "PROBE_REJECTED",
      probes: [{ status: "failed", operation: "decide", model: OPUS, message: "Model not found" }],
    });
    const after = await handler(json("GET", "/v1/tiers"));
    expect(await after.json()).toMatchObject({ updated_at_ms: null });
  });

  it.each([
    ["a payload that does not decode", json("POST", "/v1/classify", { tier: "stavka/heavy" })],
    [
      "a decide tier on classify",
      json("POST", "/v1/classify", { ...classifyRequest(), tier: "stavka/commander" }),
    ],
    ["a malformed day", json("GET", "/v1/usage?from=yesterday")],
    ["an inverted range", json("GET", "/v1/usage?from=2026-12-11&to=2026-12-10")],
    [
      "a moving alias",
      json("POST", "/v1/probe", { operation: "classify", model: "typesafe/jev-latest" }),
    ],
  ])("answers 400 BAD_REQUEST for %s", async (_name, request) => {
    const { handler } = makeWebHandler(harness(withProbes({})).layer);
    const response = await handler(request);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "BAD_REQUEST" });
  });

  it("answers 500 INTERNAL for a replay miss and for a defect", async () => {
    const miss = makeWebHandler(
      replayInferenceLayer([]).pipe(
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: ENV }))),
        Layer.orDie,
      ),
    );
    const missed = await miss.handler(json("POST", "/v1/classify", classifyRequest()));
    expect(missed.status).toBe(500);
    expect(await missed.json()).toMatchObject({ code: "INTERNAL" });

    const broken = makeWebHandler(
      harness(withProbes({ classify: () => Effect.die("backend bug") })).layer,
    );
    await broken.handler(json("PUT", "/v1/tiers", SETTINGS));
    const defect = await broken.handler(json("POST", "/v1/classify", classifyRequest()));
    expect(defect.status).toBe(500);
    expect(await defect.json()).toEqual({
      code: "INTERNAL",
      message: "the inference service failed",
    });
  });

  it("has no route outside the contract", async () => {
    const { handler } = makeWebHandler(harness(withProbes({})).layer);
    expect((await handler(json("GET", "/"))).status).toBe(404);
    expect((await handler(json("POST", "/v1/tiers", SETTINGS))).status).toBe(404);
    expect((await handler(json("GET", "/v1/messages"))).status).toBe(404);
  });
});
