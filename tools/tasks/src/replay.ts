import { ReplayCase, requestHash } from "@stavka/inference-api";
import { Data, Effect, FileSystem, Path, Schema } from "effect";

export class ReplayMiss extends Data.TaggedError("ReplayMiss")<{
  readonly file: string;
  readonly index: number;
  readonly hash: string;
}> {}

export class ReplayCaseInvalid extends Data.TaggedError("ReplayCaseInvalid")<{
  readonly file: string;
  readonly reason: string;
}> {}

export class ReplayFixturesUnreadable extends Data.TaggedError("ReplayFixturesUnreadable")<{
  readonly directory: string;
  readonly reason: string;
}> {}

export type ReplayError = ReplayMiss | ReplayCaseInvalid | ReplayFixturesUnreadable;

export interface ReplayReport {
  readonly cases: number;
  readonly requests: number;
}

const decodeCase = Schema.decodeUnknownEffect(Schema.fromJsonString(ReplayCase), {
  onExcessProperty: "error",
});

const replayFile = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const text = yield* fs
      .readFileString(file)
      .pipe(
        Effect.mapError((error) => new ReplayCaseInvalid({ file, reason: String(error.message) })),
      );
    const replayCase = yield* decodeCase(text).pipe(
      Effect.mapError((error) => new ReplayCaseInvalid({ file, reason: String(error.message) })),
    );
    for (const [index, entry] of replayCase.requests.entries()) {
      const hash = yield* requestHash(entry);
      const recording = replayCase.recordings[hash];
      // A recording for the other operation is as much a miss as none at all.
      if (recording === undefined || recording.operation !== entry.operation) {
        return yield* new ReplayMiss({ file, index, hash });
      }
    }
    return replayCase.requests.length;
  });

/**
 * Check every `*.json` replay case under `directory` (recursively): each
 * recorded request must hash to a recorded result. Nothing here can reach a
 * provider. A directory that is missing or has no case fails: nothing was
 * replayed then.
 */
export const runReplay = (
  directory: string,
): Effect.Effect<ReplayReport, ReplayError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const unreadable = (error: { readonly message: string }) =>
      new ReplayFixturesUnreadable({ directory, reason: String(error.message) });
    const entries = yield* fs
      .readDirectory(directory, { recursive: true })
      .pipe(Effect.mapError(unreadable));
    const files = entries.filter((entry) => entry.endsWith(".json")).sort();
    if (files.length === 0) return yield* unreadable({ message: "it has no replay case (*.json)" });
    let requests = 0;
    for (const file of files) requests += yield* replayFile(path.join(directory, file));
    return { cases: files.length, requests };
  });
