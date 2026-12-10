#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Data, Effect, Schema } from "effect";
import { ChildProcess } from "effect/unstable/process";

import { runReplay } from "./replay";
import {
  parseEvalArguments,
  tailwindLintTask,
  type TaskCommand,
  verificationTask,
  workspaceReplayTask,
} from "./task-plan";

const TaskName = Schema.Literals(["verify", "eval", "lint-tailwind"]);

class TaskCommandFailed extends Data.TaggedError("TaskCommandFailed")<{
  readonly label: string;
  readonly exitCode: number;
}> {}

class TaskUsageError extends Data.TaggedError("TaskUsageError")<{
  readonly message: string;
}> {}

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageRoot, "../..");
const defaultFixtures = resolve(packageRoot, "fixtures/replay");

const runCommand = (command: TaskCommand) =>
  Effect.gen(function* () {
    yield* Console.log(`\n> ${command.label}`);
    const handle = yield* ChildProcess.make(command.executable, command.arguments, {
      cwd: repositoryRoot,
      detached: false,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = Number(yield* handle.exitCode);
    if (exitCode !== 0) {
      return yield* new TaskCommandFailed({ label: command.label, exitCode });
    }
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", () =>
      Effect.fail(new TaskCommandFailed({ label: command.label, exitCode: 1 })),
    ),
  );

const runAll = (commands: ReadonlyArray<TaskCommand>) =>
  Effect.forEach(commands, runCommand, { discard: true });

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
  }
}).pipe(
  Effect.tapError((error) => Console.error(`\n${error._tag}: ${JSON.stringify(error)}`)),
  Effect.provide(NodeServices.layer),
);

NodeRuntime.runMain(program, { disableErrorReporting: true });
