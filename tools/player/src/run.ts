import { Effect, Stream } from "effect";
import { ChildProcess } from "effect/unstable/process";

import { NotReady } from "./failure";

/** Run one command and return what it printed. */
export const captureOutput = (
  command: string,
  args: ReadonlyArray<string>,
  environment: Readonly<Record<string, string>> = {},
) =>
  Effect.gen(function* () {
    const handle = yield* ChildProcess.make(command, args, {
      env: environment,
      extendEnv: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
    });
    const output = yield* Stream.mkString(Stream.decodeText(handle.stdout));
    const code = Number(yield* handle.exitCode);
    if (code !== 0) {
      return yield* new NotReady({ message: `${command} ${args[0] ?? ""} ended with ${code}` });
    }
    return output.trim();
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new NotReady({ message: `${command}: ${error.message}` })),
    ),
  );
