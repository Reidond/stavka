import { type ReplayCase, requestHash } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";

import { InferenceService, replayInferenceLayer } from "../src/service";
import { classifyRequest, decideRequest, ENV, JEV, SONNET } from "./harness";

const hashOf = (entry: Parameters<typeof requestHash>[0]) => Effect.runPromise(requestHash(entry));

const run = <A, E>(
  cases: ReadonlyArray<ReplayCase>,
  effect: Effect.Effect<A, E, InferenceService>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        replayInferenceLayer(cases).pipe(
          Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: ENV }))),
          Layer.orDie,
        ),
      ),
    ),
  );

describe("replay backend", () => {
  it("answers a recorded classify and decide by request hash, whatever the request_id", async () => {
    const classify = classifyRequest({ request_id: "recorded-c" });
    const decide = decideRequest({ request_id: "recorded-d" });
    const cases: ReadonlyArray<ReplayCase> = [
      {
        version: 1,
        name: "slice",
        requests: [
          { operation: "classify", request: classify },
          { operation: "decide", request: decide },
        ],
        recordings: {
          [await hashOf({ operation: "classify", request: classify })]: {
            operation: "classify",
            result: {
              status: "ok",
              request_id: "recorded-c",
              model: JEV,
              latency_ms: 120,
              usage: { input_tokens: 400, output_tokens: 0 },
              answers: {
                threat: { type: "noul", probability: 0.2 },
                reaction: {
                  type: "choice",
                  label: "hold",
                  confidence: 0.9,
                  probabilities: { press: 0.05, hold: 0.9, fall_back: 0.05 },
                },
                urgency: {
                  type: "score",
                  score: 0,
                  confidence: 0.8,
                  probabilities: [0.8, 0.1, 0.1],
                },
              },
            },
          },
          [await hashOf({ operation: "decide", request: decide })]: {
            operation: "decide",
            result: {
              status: "ok",
              request_id: "recorded-d",
              model: SONNET,
              latency_ms: 9000,
              usage: { input_tokens: 900, output_tokens: 80 },
              output: { orders: ["hold alpha"] },
            },
          },
        },
      },
    ];
    const [classified, decided] = await run(
      cases,
      Effect.gen(function* () {
        const service = yield* InferenceService;
        return [
          yield* service.classify({ ...classify, request_id: "replayed-c", deadline_ms: 50 }),
          yield* service.decide({ ...decide, request_id: "replayed-d" }),
        ] as const;
      }),
    );
    expect(classified).toMatchObject({
      status: "ok",
      request_id: "replayed-c",
      usage: { input_tokens: 400, output_tokens: 0 },
      answers: { reaction: { label: "hold" } },
    });
    expect(decided).toMatchObject({
      status: "ok",
      request_id: "replayed-d",
      output: { orders: ["hold alpha"] },
    });
  });

  it("replays a recorded non-ok result as the same status", async () => {
    const decide = decideRequest();
    const cases: ReadonlyArray<ReplayCase> = [
      {
        version: 1,
        name: "limited",
        requests: [{ operation: "decide", request: decide }],
        recordings: {
          [await hashOf({ operation: "decide", request: decide })]: {
            operation: "decide",
            result: {
              status: "limited",
              request_id: "d-1",
              reason: "rate_limit",
              reset_at_ms: 5000,
              message: "slow down",
            },
          },
        },
      },
    ];
    const result = await run(
      cases,
      InferenceService.use((service) => service.decide(decide)),
    );
    expect(result).toEqual({
      status: "limited",
      request_id: "d-1",
      reason: "rate_limit",
      reset_at_ms: 5000,
      message: "slow down",
    });
  });

  it("fails on a request with no recording instead of answering", async () => {
    const error = await run(
      [],
      InferenceService.use((service) => Effect.flip(service.classify(classifyRequest()))),
    );
    expect(error).toMatchObject({ _tag: "ReplayMiss", operation: "classify" });
    expect((error as { hash: string }).hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
