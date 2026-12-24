// `host/reforger/entrypoint.sh` as a Tear host: the image's own script starts
// the server on a scratch profile, under a clock the trial sets, with a
// stand-in for the game that writes down how it was started. Beside it the
// Commander's rule for the epochs of a session (`packages/protocol/README.md`,
// "The session a game names"), by a clock that is right.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { host } from "@anomaly/tear/mbt";

import { movableClock } from "../../support/clock.ts";

const SCRIPT = fileURLToPath(new URL("../../../host/reforger/entrypoint.sh", import.meta.url));

export const DAY = 24 * 3600;
const MATCH_SECONDS = 20 * 60;
const CRASH_SECONDS = 10;

export type Call =
  /** The server starts and plays this many matches in one process; with none it crashes at once. */
  | { readonly as: "start"; readonly matches: number }
  /** The host's clock is set this many seconds ahead of the time. */
  | { readonly as: "clock"; readonly ahead: number };

/** What came of a start: the process's epoch, and the epochs of its matches the Commander refused. */
export interface Started {
  readonly epoch: number;
  readonly refused: ReadonlyArray<string>;
}

export interface Trial {
  readonly root: string;
  /** Seconds the trial has moved the time on. */
  passed: number;
  /** Seconds the host's clock is ahead of the time. */
  ahead: number;
  /** The epoch the Commander's session is at. */
  session: number;
}

const GAME = '#!/bin/sh\nprintf "%s\\n" "$@" > "$GAME_VOLUME/started"\n';

const PROFILE = {
  api_key: "placeholder",
  access_client_id: "placeholder",
  access_client_secret: "placeholder",
};

export const server = () => {
  const clock = movableClock();
  const built = mkdtempSync(join(tmpdir(), "tear-volume-"));
  process.once("exit", () => rmSync(built, { recursive: true, force: true }));
  const volume = join(built, "game-volume.so");
  const source = fileURLToPath(new URL("./game-volume.c", import.meta.url));
  execFileSync("cc", ["-shared", "-fPIC", "-O1", "-o", volume, source]);
  let moved = 0;

  /** The time, and the host's clock with it. */
  const time = (trial: Trial): number => {
    clock.forward(trial.passed + trial.ahead - moved);
    moved = trial.passed + trial.ahead;
    return Math.floor(Date.now() / 1000) + trial.passed;
  };

  const start = async (trial: Trial, matches: number): Promise<Started> => {
    time(trial);
    await promisify(execFile)(SCRIPT, ["server", "-profile", join(trial.root, "profile")], {
      env: {
        ...clock.env,
        PATH: process.env["PATH"],
        LD_PRELOAD: `${clock.env["LD_PRELOAD"]} ${volume}`,
        GAME_VOLUME: trial.root,
      },
    });
    const given = readFileSync(join(trial.root, "started"), "utf8").split("\n");
    const epoch = Number(given[given.indexOf("-stavkaEpoch") + 1]);
    const refused: Array<string> = [];
    // Each further match of a process is the next epoch (`mods/Stavka/README.md`).
    for (let match = 0; match < matches; match++) {
      const named = epoch + match;
      const now = time(trial);
      if (named > now + DAY) refused.push(`${named}: ${named - now - DAY} s too far ahead`);
      else if (named <= trial.session) refused.push(`${named}: the session is at ${trial.session}`);
      else trial.session = named;
      trial.passed += MATCH_SECONDS;
    }
    if (matches === 0) trial.passed += CRASH_SECONDS;
    return { epoch, refused };
  };

  return host<Trial, Call, Started | null, { readonly ahead: number }>({
    open() {
      const root = mkdtempSync(join(tmpdir(), "tear-server-"));
      writeFileSync(join(root, "ArmaReforgerServer"), GAME, { mode: 0o755 });
      mkdirSync(join(root, "profile/profile"), { recursive: true });
      writeFileSync(join(root, "profile/profile/stavka.json"), JSON.stringify(PROFILE));
      return Promise.resolve({ root, passed: 0, ahead: 0, session: 0 });
    },
    act(trial, call) {
      if (call.as === "start") return start(trial, call.matches);
      trial.ahead = call.ahead;
      return Promise.resolve(null);
    },
    settle: () => Promise.resolve(),
    observe: ({ ahead }) => Promise.resolve({ ahead }),
    close(trial) {
      rmSync(trial.root, { recursive: true, force: true });
      return Promise.resolve();
    },
  });
};
