import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import type { ReplayCase } from "@stavka/inference-api";
import { Console, Effect, FileSystem } from "effect";

import { layerScripted, newReplayJournal } from "../src/inference/inference";
import {
  type CaptureCases,
  captureFixtures,
  captureScenarios,
  runCaptureScenario,
} from "./captures";
import { scenarios } from "./scenarios";
import { observe, type SessionCase } from "./session-case";

/**
 * Writes the scripted scenarios as session cases: the steps, every inference
 * exchange under its request hash, and what the Commander did. No provider is
 * involved; the "model" is the script in `scenarios.ts`.
 */
const directory = resolve(dirname(fileURLToPath(import.meta.url)), "../tests/fixtures/replay");

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { recursive: true });
  for (const scenario of scenarios) {
    const journal = newReplayJournal();
    const recordings: Record<string, ReplayCase["recordings"][string]> = {};
    const expect = yield* Effect.promise(() =>
      observe(
        scenario.startMs,
        scenario.steps,
        layerScripted(scenario.script(), journal, recordings),
      ),
    );
    const sessionCase: SessionCase = {
      version: 1,
      name: scenario.name,
      description: scenario.description,
      source: "scripted",
      start_ms: scenario.startMs,
      steps: scenario.steps,
      inference: {
        version: 1,
        name: scenario.name,
        requests: journal.requests.map(({ entry }) => entry),
        recordings,
      },
      expect,
    };
    const file = resolve(directory, `${scenario.name}.json`);
    yield* fs.writeFileString(file, `${JSON.stringify(sessionCase, null, 2)}\n`);
    yield* Console.log(
      `${scenario.name}: ${journal.requests.length} inference request(s) -> ${file}`,
    );
  }

  // The engine captures: only what the Commander did is written, never the bodies.
  const cases: Array<CaptureCases["cases"][number]> = [];
  for (const scenario of captureScenarios) {
    const run = yield* Effect.promise(() => runCaptureScenario(scenario));
    if (run.violations.length > 0) {
      return yield* Effect.die(
        new Error(`${scenario.name}: ${run.violations.length} violation(s): ${run.violations[0]}`),
      );
    }
    cases.push({ ...scenario, expect: run.observed });
    yield* Console.log(`${scenario.name}: ${run.sent.size} command(s) -> ${captureFixtures}`);
  }
  yield* fs.makeDirectory(dirname(captureFixtures), { recursive: true });
  const recorded: CaptureCases = { version: 1, source: "engine-capture", cases };
  yield* fs.writeFileString(captureFixtures, `${JSON.stringify(recorded, null, 2)}\n`);
}).pipe(Effect.provide(NodeServices.layer));

NodeRuntime.runMain(program);
