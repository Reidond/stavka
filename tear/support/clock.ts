// The clock of a stack, moved from outside. The services have limits of ten
// seconds to a day that no variable shortens; a test that waited for them would
// take as long. The Workers run in a process that asks the C library for the
// time, so `clock.c`, preloaded there, gives them a later one. It needs Linux
// and a C compiler, as every CI runner has.
import { execFileSync } from "node:child_process";
import { mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface Clock {
  /** What the stack's processes are started with. */
  readonly env: Readonly<Record<string, string>>;
  /** The time in the stack, as `Date.now()` there. */
  readonly now: () => number;
  /** Moves the stack's time forward, by whole seconds. */
  readonly forward: (seconds: number) => void;
  /** By how many milliseconds it was moved since it was `atMs` there. */
  readonly movedSince: (atMs: number) => number;
}

const written = (seconds: number): Buffer => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(seconds));
  return bytes;
};

export const movableClock = (): Clock => {
  const directory = mkdtempSync(join(tmpdir(), "tear-clock-"));
  process.once("exit", () => rmSync(directory, { recursive: true, force: true }));
  const library = join(directory, "clock.so");
  const source = fileURLToPath(new URL("./clock.c", import.meta.url));
  execFileSync("cc", ["-shared", "-fPIC", "-O1", "-o", library, source]);
  const path = join(directory, "ahead");
  writeFileSync(path, written(0));
  // Written in place: the stack has the file mapped.
  const file = openSync(path, "r+");
  let ahead = 0;
  const moves: Array<{ readonly atMs: number; readonly byMs: number }> = [];
  return {
    env: { LD_PRELOAD: library, CLOCK_AHEAD: path },
    now: () => Date.now() + ahead * 1000,
    movedSince: (atMs) =>
      moves.reduce((sum, move) => (move.atMs >= atMs ? sum + move.byMs : sum), 0),
    forward: (seconds) => {
      moves.push({ atMs: Date.now() + ahead * 1000, byMs: seconds * 1000 });
      ahead += seconds;
      writeSync(file, written(ahead), 0, 8, 0);
    },
  };
};
