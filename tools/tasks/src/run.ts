import { Console, Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/unstable/process";

/** One child process of a task: what to run, with which arguments, and where. */
export interface ProcessCommand {
  readonly label: string;
  readonly executable: string;
  readonly arguments: ReadonlyArray<string>;
}

export class TaskCommandFailed extends Data.TaggedError("TaskCommandFailed")<{
  readonly label: string;
  readonly exitCode: number;
}> {}

/**
 * Run one command as a scoped child process with inherited stdio. A non-zero
 * exit, or a process that cannot be started, is a typed failure; interrupting
 * the task ends the child with the scope.
 */
export const runCommand = (cwd: string) => (command: ProcessCommand) =>
  Effect.gen(function* () {
    // Labels go to stderr so a task's stdout stays what its command printed.
    yield* Console.error(`\n> ${command.label}`);
    const handle = yield* ChildProcess.make(command.executable, command.arguments, {
      cwd,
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

/** Run commands one after another, stopping at the first failure. */
export const runSequentially = (cwd: string, commands: ReadonlyArray<ProcessCommand>) =>
  Effect.forEach(commands, runCommand(cwd), { discard: true });

/** Run one command and return what it printed, trimmed. Its stderr is inherited. */
export const captureOutput = (cwd: string, command: ProcessCommand) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(command.executable, command.arguments, {
      cwd,
      detached: false,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    const output = yield* Stream.mkString(Stream.decodeText(handle.stdout));
    const exitCode = Number(yield* handle.exitCode);
    if (exitCode !== 0) {
      return yield* new TaskCommandFailed({ label: command.label, exitCode });
    }
    return output.trim();
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", () =>
      Effect.fail(new TaskCommandFailed({ label: command.label, exitCode: 1 })),
    ),
  );
