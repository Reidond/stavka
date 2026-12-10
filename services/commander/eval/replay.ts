import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { canonicalJson, requestHash } from "@stavka/inference-api";
import { Console, Data, Effect, FileSystem, Schema } from "effect";

import { layerReplay, newReplayJournal } from "../src/inference/inference";
import { observe, SessionCase } from "./session-case";

/**
 * `pnpm eval -- --replay` for the Commander: every recorded session is run
 * again with inference answered from its recordings. A request without a
 * recording, a recorded request that is no longer made, or any difference in
 * what the Commander did fails the run. Nothing here can reach a provider.
 */
export class ReplayFailed extends Data.TaggedError("ReplayFailed")<{
  readonly file: string;
  readonly reason: string;
}> {}

const decodeCase = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionCase));

export const replayCase = (file: string, text: string) =>
  Effect.gen(function* () {
    const fail = (reason: string) => new ReplayFailed({ file, reason });
    const sessionCase = yield* decodeCase(text).pipe(
      Effect.mapError((error) => fail(`not a session case: ${String(error.message)}`)),
    );
    const journal = newReplayJournal();
    const observed = yield* Effect.tryPromise({
      try: () =>
        observe(
          sessionCase.start_ms,
          sessionCase.steps,
          layerReplay(sessionCase.inference, journal),
        ),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) => {
        const miss = journal.misses[0];
        return Effect.fail(
          fail(
            miss === undefined
              ? `the session failed: ${String(cause)}`
              : `replay miss: no recording for ${miss.operation} request ${miss.hash}`,
          ),
        );
      }),
    );
    const miss = journal.misses[0];
    if (miss !== undefined) {
      return yield* fail(`replay miss: no recording for ${miss.operation} request ${miss.hash}`);
    }
    const expected = yield* Effect.forEach(sessionCase.inference.requests, requestHash);
    const made = journal.requests.map((request) => request.hash);
    if (canonicalJson(expected) !== canonicalJson(made)) {
      return yield* fail(
        `the session made ${made.length} inference request(s) where ${expected.length} were recorded, or made them in another order`,
      );
    }
    if (canonicalJson(observed) !== canonicalJson(sessionCase.expect)) {
      return yield* fail("the Commander did not do what the recording expects");
    }
    return { name: sessionCase.name, requests: made.length };
  });

export const fixtures = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../tests/fixtures/replay",
);

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files = (yield* fs.readDirectory(fixtures)).filter((name) => name.endsWith(".json")).sort();
  if (files.length === 0) {
    return yield* new ReplayFailed({ file: fixtures, reason: "no session cases found" });
  }
  for (const name of files) {
    const file = resolve(fixtures, name);
    const report = yield* replayCase(file, yield* fs.readFileString(file));
    yield* Console.log(
      `commander replay: ${report.name}: ${report.requests} inference request(s), 0 misses, 0 provider calls`,
    );
  }
}).pipe(
  Effect.tapError((error) => Console.error(`commander replay failed: ${JSON.stringify(error)}`)),
  Effect.provide(NodeServices.layer),
);

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  NodeRuntime.runMain(program, { disableErrorReporting: true });
}
