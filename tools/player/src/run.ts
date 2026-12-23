import { Effect, Stream } from "effect";
import { ChildProcess } from "effect/process";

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
    // What the command left running is meant to stay, as the server `up` starts:
    // the scope would end its process group, also after a command that ended well.
    yield* handle.unref;
    return output.trim();
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new NotReady({ message: `${command}: ${error.message}` })),
    ),
  );
