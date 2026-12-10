import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NodeServices } from "@effect/platform-node";
import { requestHash, type ReplayRequest } from "@stavka/inference-api";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { runReplay } from "../src/replay";

const run = (directory: string) =>
  Effect.runPromise(
    runReplay(directory).pipe(
      Effect.match({ onFailure: (error) => error, onSuccess: (report) => report }),
      Effect.provide(NodeServices.layer),
    ),
  );

const entry: ReplayRequest = {
  operation: "decide",
  request: {
    request_id: "r-1",
    tier: "stavka/commander",
    instructions: "Decide the next orders.",
    input: { objectives: [] },
    output_schema: { type: "object" },
    deadline_ms: 60_000,
  },
};

const recording = {
  operation: "decide",
  result: {
    status: "ok",
    request_id: "r-1",
    model: "anthropic/example-model",
    latency_ms: 8200,
    usage: { input_tokens: 3100, output_tokens: 420 },
    output: { orders: [] },
  },
};

const corpus = (files: Record<string, unknown>): string => {
  const directory = mkdtempSync(join(tmpdir(), "stavka-replay-"));
  mkdirSync(join(directory, "session"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(
      join(directory, name),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  return directory;
};

describe("replay evaluation", () => {
  it("passes with no cases, whether the directory is empty or absent", async () => {
    expect(await run(corpus({}))).toEqual({ cases: 0, requests: 0 });
    expect(await run(join(tmpdir(), "stavka-replay-absent"))).toEqual({ cases: 0, requests: 0 });
  });

  it("passes when every request has a recording, in nested directories too", async () => {
    const hash = await Effect.runPromise(requestHash(entry));
    const replayCase = {
      version: 1,
      name: "hit",
      requests: [entry],
      recordings: { [hash]: recording },
    };
    const directory = corpus({
      "a.json": replayCase,
      "session/b.json": replayCase,
      "README.md": "#",
    });
    expect(await run(directory)).toEqual({ cases: 2, requests: 2 });
  });

  it("fails on a replay miss", async () => {
    const other = "0".repeat(64);
    const directory = corpus({
      "miss.json": {
        version: 1,
        name: "miss",
        requests: [entry],
        recordings: { [other]: recording },
      },
    });
    const result = await run(directory);
    expect(result).toMatchObject({ _tag: "ReplayMiss", index: 0 });
  });

  it("fails when the recording is for another operation", async () => {
    const hash = await Effect.runPromise(requestHash(entry));
    const classify = {
      operation: "classify",
      result: { status: "timeout", request_id: "r-1", message: "" },
    };
    const directory = corpus({
      "wrong.json": {
        version: 1,
        name: "wrong",
        requests: [entry],
        recordings: { [hash]: classify },
      },
    });
    expect(await run(directory)).toMatchObject({ _tag: "ReplayMiss" });
  });

  it("fails on a file that is not a replay case", async () => {
    expect(await run(corpus({ "bad.json": "{" }))).toMatchObject({ _tag: "ReplayCaseInvalid" });
    expect(await run(corpus({ "bad.json": { version: 2 } }))).toMatchObject({
      _tag: "ReplayCaseInvalid",
    });
  });
});
