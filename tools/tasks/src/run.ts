import { Console, Data, Effect, Stream } from "effect";
import { ChildProcess } from "effect/unstable/process";

/** One child process of a task: what to run, with which arguments, and where. */
export interface ProcessCommand {
  readonly label: string;
  readonly executable: string;
  readonly arguments: ReadonlyArray<string>;
  /** Set for the command on top of the task's own environment. */
  readonly environment?: Readonly<Record<string, string>>;
}

export class TaskCommandFailed extends Data.TaggedError("TaskCommandFailed")<{
  readonly label: string;
  readonly exitCode: number;
  /** Why there is no exit code of the command's own: it did not start, or a signal ended it. */
  readonly reason?: string;
}> {}

/** The command was not started or did not exit by itself; without the reason nothing says so. */
const notRun = (label: string) => (error: { readonly message: string }) =>
  Effect.fail(new TaskCommandFailed({ label, exitCode: 1, reason: error.message }));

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
      env: command.environment,
      extendEnv: true,
      detached: false,
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
    });
    const exitCode = Number(yield* handle.exitCode);
    if (exitCode !== 0) {
      return yield* new TaskCommandFailed({ label: command.label, exitCode });
    }
  }).pipe(Effect.scoped, Effect.catchTag("PlatformError", notRun(command.label)));

/** Run commands one after another, stopping at the first failure. */
export const runSequentially = (cwd: string, commands: ReadonlyArray<ProcessCommand>) =>
  Effect.forEach(commands, runCommand(cwd), { discard: true });

/** How a command ended and what it printed, for one whose failure is an answer too. */
export interface Answer {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Run one command and return how it ended. It asks nothing and prints nothing itself. */
export const captureAnswer = (cwd: string, command: ProcessCommand) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(command.executable, command.arguments, {
      cwd,
      detached: false,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = yield* Effect.all(
      [
        Stream.mkString(Stream.decodeText(handle.stdout)),
        Stream.mkString(Stream.decodeText(handle.stderr)),
      ],
      { concurrency: 2 },
    );
    return { exitCode: Number(yield* handle.exitCode), stdout, stderr } satisfies Answer;
  }).pipe(Effect.scoped, Effect.catchTag("PlatformError", notRun(command.label)));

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
  }).pipe(Effect.scoped, Effect.catchTag("PlatformError", notRun(command.label)));
