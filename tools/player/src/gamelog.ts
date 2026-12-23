import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Effect } from "effect";

import { type Play, serverRoot } from "./play";
import { expect } from "./skills";

type Whose = "server" | "client";

/** The game's own log, of the test server or of the client. */
export interface GameLog {
  readonly whose: Whose;
  readonly text: Effect.Effect<string>;
}

/** Where the game under Proton keeps a directory of logs for each start. */
const CLIENT_LOGS =
  "stavka/client/home/.local/share/Steam/steamapps/compatdata/1874880/pfx/drive_c/users/steamuser/Documents/My Games/ArmaReforger/logs";

/** The log of the latest start. The server's standard output comes late, in blocks; this file does not. */
const read = (run: string, whose: Whose) => {
  const logs =
    whose === "server" ? join(serverRoot(run), "profile/logs") : join(homedir(), CLIENT_LOGS);
  const latest = existsSync(logs) ? readdirSync(logs).toSorted().at(-1) : undefined;
  return latest === undefined ? "" : readFileSync(join(logs, latest, "console.log"), "utf8");
};

/** The log from now on: only what happens after a step may count for it. */
export const logFrom = (play: Play, whose: Whose = "server") =>
  Effect.sync((): GameLog => {
    const start = read(play.session.run, whose).length;
    return { whose, text: Effect.sync(() => read(play.session.run, whose).slice(start)) };
  });

/** Wait for a line in the log. */
export const says = (play: Play, log: GameLog, what: string, line: RegExp, seconds = 10) =>
  expect(
    play,
    what,
    log.text.pipe(Effect.map((text) => text.split("\n").find((one) => line.test(one)))),
    (found) => found !== undefined,
    (found) =>
      found === undefined
        ? `the ${log.whose}'s log has no line like ${String(line)}`
        : `${log.whose}: ${found.replace(/^\S+\s+SCRIPT\s*(\(\w\))?\s*:\s*/, "").slice(0, 200)}`,
    seconds,
  );
