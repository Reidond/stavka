/**
 * `pnpm eval -- --replay` runs this after the shared corpus check. It sends
 * every request of every case in `fixtures/replay` through the real service
 * over the replay backend and requires the recorded result back. A request
 * without a recording fails the run; no provider is reachable from here.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { canonicalJson, ReplayCase, type ReplayRequest, requestHash } from "@stavka/inference-api";
import { ConfigProvider, Effect, Layer, Schema } from "effect";

import {
  InferenceService,
  type InferenceServiceShape,
  replayInferenceLayer,
  type ServiceError,
} from "../src/service";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "replay");

/** What a replayed result must share with its recording. */
const comparable = (result: Readonly<Record<string, unknown>>): Record<string, unknown> => {
  const { request_id: _id, latency_ms: _latency, model: _model, ...rest } = result;
  return rest;
};

const same = (left: unknown, right: unknown): boolean =>
  canonicalJson(left) === canonicalJson(right);

interface Report {
  readonly file: string;
  readonly requests: number;
  readonly problems: ReadonlyArray<string>;
}

const replayOne = (
  service: InferenceServiceShape,
  entry: ReplayRequest,
  request_id: string,
): Effect.Effect<Record<string, unknown>> => {
  const call: Effect.Effect<Record<string, unknown>, ServiceError> = entry.operation === "classify"
    ? service.classify({ ...entry.request, request_id })
    : service.decide({ ...entry.request, request_id });
  return call.pipe(Effect.catch((error) => Effect.succeed({ status: `error:${error._tag}` })));
};

const evaluate = (file: string): Effect.Effect<Report, unknown> =>
  Effect.gen(function* () {
    const replay = yield* Schema.decodeUnknownEffect(ReplayCase, { onExcessProperty: "error" })(
      JSON.parse(readFileSync(join(FIXTURES, file), "utf8")),
    );
    const problems: Array<string> = [];
    const service = yield* InferenceService;
    for (const [index, entry] of replay.requests.entries()) {
      const hash = yield* requestHash(entry);
      const recording = replay.recordings[hash];
      const result = yield* replayOne(service, entry, `${replay.name}-${index}`);
      if (recording === undefined) {
        problems.push(`request ${index} (${entry.operation}) has no recording: ${hash}`);
      } else if (!same(comparable(result), comparable(recording.result))) {
        problems.push(
          `request ${index} (${entry.operation}) replayed as ${JSON.stringify(comparable(result))}`,
        );
      }
    }
    return { file, requests: replay.requests.length, problems };
  }).pipe(
    // Each case gets its own service and storage, built from its recordings.
    Effect.provide(
      Layer.unwrap(
        Effect.sync(() =>
          replayInferenceLayer([
            Schema.decodeUnknownSync(ReplayCase)(
              JSON.parse(readFileSync(join(FIXTURES, file), "utf8")),
            ),
          ]).pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })))),
        ),
      ),
    ),
  );

const main = Effect.gen(function* () {
  const files = readdirSync(FIXTURES)
    .filter((name) => name.endsWith(".json"))
    .sort();
  if (files.length === 0) return yield* Effect.fail(new Error(`no replay cases in ${FIXTURES}`));
  const reports = yield* Effect.forEach(files, evaluate);
  for (const report of reports) {
    const verdict = report.problems.length === 0 ? "ok" : "FAILED";
    console.log(`inference replay: ${report.file} (${report.requests} requests) ${verdict}`);
    for (const problem of report.problems) console.log(`  ${problem}`);
  }
  const failed = reports.filter((report) => report.problems.length > 0).length;
  console.log(`inference replay: ${reports.length} cases, ${failed} failed`);
  if (failed > 0) return yield* Effect.fail(new Error("replay evaluation failed"));
});

Effect.runPromise(main).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
