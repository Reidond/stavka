#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, Schema } from "effect";

import { bundleWorkers, deployProduction } from "./deploy";
import { modCheck, modDeploy, modDoctor, modLogs } from "./mod";
import { operatorParity } from "./parity";
import { runReplay } from "./replay";
import { runSequentially } from "./run";
import { sessionReplay } from "./session-replay";
import {
  parseEvalArguments,
  tailwindLintTask,
  type TaskCommand,
  tearTask,
  verificationTask,
  workspaceReplayTask,
} from "./task-plan";

const TaskName = Schema.Literals([
  "verify",
  "eval",
  "lint-tailwind",
  "parity",
  "deploy-production",
  "bundle-workers",
  "mod-check",
  "mod-deploy",
  "mod-logs",
  "mod-doctor",
  "session-replay",
  "test-tear",
]);

class TaskUsageError extends Data.TaggedError("TaskUsageError")<{
  readonly message: string;
}> {}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const defaultFixtures = resolve(packageRoot, "fixtures/replay");

const runAll = (commands: ReadonlyArray<TaskCommand>) => runSequentially(repositoryRoot, commands);

const evaluate = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const options = parseEvalArguments(args);
    if (typeof options === "string") return yield* new TaskUsageError({ message: options });
    if (!options.replay) {
      return yield* new TaskUsageError({
        message:
          "only `pnpm eval -- --replay` exists. Live and record modes call providers and are explicit operator actions that are not built yet.",
      });
    }
    const directory =
      options.fixtures === undefined ? defaultFixtures : resolve(process.cwd(), options.fixtures);
    const report = yield* runReplay(directory);
    yield* Console.log(
      `replay: ${report.cases} case(s), ${report.requests} request(s), 0 misses, 0 provider calls (${directory})`,
    );
    yield* runAll(workspaceReplayTask);
  });

const program = Effect.gen(function* () {
  const task = yield* Schema.decodeUnknownEffect(TaskName)(process.argv[2]).pipe(
    Effect.mapError(
      () => new TaskUsageError({ message: `unknown task: ${String(process.argv[2])}` }),
    ),
  );
  const args = process.argv.slice(3);
  switch (task) {
    case "verify":
      return yield* runAll(verificationTask);
    case "eval":
      return yield* evaluate(args);
    case "lint-tailwind":
      if (tailwindLintTask.length === 0) {
        return yield* Console.log("lint:tailwind: no application with Tailwind classes yet.");
      }
      return yield* runAll(tailwindLintTask);
    case "parity":
      return yield* operatorParity(repositoryRoot);
    case "deploy-production":
      return yield* deployProduction(repositoryRoot, args);
    case "bundle-workers":
      return yield* bundleWorkers(repositoryRoot);
    case "mod-check":
      return yield* modCheck(repositoryRoot, args);
    case "mod-deploy":
      return yield* modDeploy(repositoryRoot, args);
    case "mod-logs":
      return yield* modLogs(repositoryRoot, args);
    case "mod-doctor":
      return yield* modDoctor(repositoryRoot);
    case "session-replay":
      return yield* sessionReplay(repositoryRoot, args);
    case "test-tear":
      return yield* runAll(tearTask);
  }
}).pipe(
  Effect.tapError((error) => Console.error(`\n${error._tag}: ${JSON.stringify(error)}`)),
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
