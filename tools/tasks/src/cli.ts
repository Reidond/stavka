#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Config, Console, Data, Effect, FileSystem } from "effect";

import { bundleWorkers, deployProduction } from "./deploy";
import { asksForHelp, isTask, misfit, overview, taskHelp } from "./help";
import { modCheck, modDeploy, modDoctor, modLogs } from "./mod";
import { modPack } from "./mod-pack";
import { operatorParity } from "./parity";
import { runReplay } from "./replay";
import { runSequentially } from "./run";
import { sessionReplay } from "./session-replay";
import {
  parseEvalArguments,
  tailwindLintTask,
  type TaskCommand,
  tearPart,
  tearTask,
  verificationTask,
  workspaceReplayTask,
} from "./task-plan";

class TaskUsageError extends Data.TaggedError("TaskUsageError")<{
  readonly message: string;
}> {}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");

const runAll = (commands: ReadonlyArray<TaskCommand>) => runSequentially(repositoryRoot, commands);

/**
 * The model files to run: every one, or those of this runner when CI sets
 * `TEAR_PART=<index>/<total>`.
 */
const modelFiles = Effect.gen(function* () {
  const part = yield* Config.String("TEAR_PART").pipe(Config.withDefault("0/1"));
  const [index = NaN, total = NaN] = part.split("/").map(Number);
  const files = (yield* (yield* FileSystem.FileSystem).readDirectory(
    resolve(repositoryRoot, "tear"),
    { recursive: true },
  ))
    .filter((file) => !file.startsWith("node_modules") && /\.(tear|system)\.tsx?$/.test(file))
    .sort();
  const own = tearPart(files, index, total);
  if (own.length === 0) {
    return yield* new TaskUsageError({ message: `TEAR_PART=${part} names no model file` });
  }
  yield* Console.error(`TEAR_PART=${part}: ${own.length} of ${files.length} model files`);
  return own;
});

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
    if (options.fixtures !== undefined) {
      // pnpm runs this in the package's directory and keeps the caller's in INIT_CWD.
      const caller = yield* Config.String("INIT_CWD").pipe(Config.withDefault(process.cwd()));
      const directory = resolve(caller, options.fixtures);
      const report = yield* runReplay(directory);
      yield* Console.log(
        `replay: ${report.cases} case(s), ${report.requests} request(s), 0 misses, 0 provider calls (${directory})`,
      );
    }
    yield* runAll(workspaceReplayTask);
  });

const program = Effect.gen(function* () {
  const [task, ...args] = process.argv.slice(2);
  // Before anything else, so that whoever asks what a task does never starts it.
  if (!isTask(task)) {
    if (task === undefined || asksForHelp([task])) return yield* Console.log(overview());
    return yield* new TaskUsageError({ message: `unknown task: ${task}\n${overview()}` });
  }
  if (asksForHelp(args)) return yield* Console.log(taskHelp(task));
  // The replay refuses for itself: with its one JSON document, and without
  // repeating the word, which may be a credential.
  const wrong = task === "session-replay" ? null : misfit(task, args);
  if (wrong !== null) {
    return yield* new TaskUsageError({ message: `${task}: ${wrong}\n\n${taskHelp(task)}` });
  }
  switch (task) {
    case "verify":
      return yield* runAll(verificationTask(yield* modelFiles));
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
    case "mod-pack":
      return yield* modPack(repositoryRoot, args);
    case "session-replay":
      return yield* sessionReplay(repositoryRoot, args);
    case "test-tear":
      return yield* runAll(tearTask(yield* modelFiles));
  }
}).pipe(
  Effect.tapError((error) => Console.error(`\n${error._tag}: ${JSON.stringify(error)}`)),
  // A fault in a task itself: the runtime's own report is off, so nothing else would name it.
  Effect.tapDefect((defect) =>
    Console.error("\nunexpected fault:", defect instanceof Error ? defect.stack : defect),
  ),
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
