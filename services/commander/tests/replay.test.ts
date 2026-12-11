import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { fixtures, replayCase } from "../eval/replay";
import { layerBinding, Inference } from "../src/inference/inference";

const files = readdirSync(fixtures)
  .filter((name) => name.endsWith(".json"))
  .sort();

describe("recorded sessions", () => {
  it("has the five recorded cases", () => {
    expect(files).toEqual([
      "degraded-and-back.json",
      "general-takes-over.json",
      "player-takes-a-squad.json",
      "sergeants-react.json",
      "under-fire.json",
    ]);
  });

  it.each(files)("%s replays exactly, with no misses", async (name) => {
    const file = resolve(fixtures, name);
    const report = await Effect.runPromise(replayCase(file, readFileSync(file, "utf8")));
    expect(report.requests).toBeGreaterThan(0);
  });

  it("fails on a request without a recording instead of calling anything", async () => {
    const file = resolve(fixtures, "general-takes-over.json");
    const recorded = JSON.parse(readFileSync(file, "utf8")) as {
      inference: { recordings: Record<string, unknown> };
    };
    const [first] = Object.keys(recorded.inference.recordings);
    delete recorded.inference.recordings[first!];
    const failure = await Effect.runPromise(
      Effect.flip(replayCase(file, JSON.stringify(recorded))),
    );
    expect(failure.reason).toContain("replay miss");
  });

  it("fails when the Commander no longer does what was recorded", async () => {
    const file = resolve(fixtures, "general-takes-over.json");
    const recorded = JSON.parse(readFileSync(file, "utf8")) as {
      expect: { ticks: Array<unknown> };
    };
    recorded.expect.ticks.pop();
    const failure = await Effect.runPromise(
      Effect.flip(replayCase(file, JSON.stringify(recorded))),
    );
    expect(failure.reason).toContain("did not do what the recording expects");
  });

  it("fails on a file that is not a session case", async () => {
    const failure = await Effect.runPromise(Effect.flip(replayCase("x.json", "{}")));
    expect(failure.reason).toContain("not a session case");
  });
});

describe("the INFERENCE binding layer", () => {
  const recorded = JSON.parse(readFileSync(resolve(fixtures, "sergeants-react.json"), "utf8")) as {
    inference: { requests: Array<{ operation: string; request: { request_id: string } }> };
  };
  const request = recorded.inference.requests.find(
    (entry) => entry.operation === "classify",
  )!.request;
  const classify = (fetch: (input: Request) => Promise<Response>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const inference = yield* Inference;
        return yield* inference.classify(request as never);
      }).pipe(
        Effect.provide(layerBinding({ fetch: (input, init) => fetch(new Request(input, init)) })),
      ),
    );

  it("posts to the contract's path through the binding and decodes the result", async () => {
    const seen: Array<string> = [];
    const result = await classify(async (input) => {
      seen.push(`${input.method} ${new URL(input.url).pathname}`);
      return Response.json({
        status: "timeout",
        request_id: request.request_id,
        message: "deadline passed",
      });
    });
    expect(seen).toEqual(["POST /v1/classify"]);
    expect(result).toMatchObject({ status: "timeout", request_id: request.request_id });
  });

  it("reports a transport failure or a bad reply as a failed result, never a throw", async () => {
    const thrown = await classify(() => Promise.reject(new Error("binding unavailable")));
    expect(thrown).toMatchObject({ status: "failed", request_id: request.request_id });
    const garbage = await classify(async () => new Response("<html>", { status: 502 }));
    expect(garbage).toMatchObject({ status: "failed", request_id: request.request_id });
  });
});
