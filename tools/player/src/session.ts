import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Clock, Console, Effect } from "effect";

import { EYE_USD } from "./eye";
import { NotReady, Usage } from "./failure";
import {
  CLIENT,
  currentSession,
  EVIDENCE,
  logFile,
  looks,
  note,
  playDirectory,
  reportFile,
  serverContainer,
  serverRoot,
  type Session,
  SESSION_FILE,
} from "./play";
import { readPlayer, readWorld } from "./report";
import { captureOutput } from "./run";
import { until } from "./skills";

/**
 * Opening and closing a session: a throwaway server of our own, the real
 * client in its network, and one recording of the whole stay. There is no way
 * here to name another server: the client only ever joins the one this starts.
 */
const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const bin = (name: string) => join(repository, "host/bin", name);
const ADDONS = "6A4B4D6187F605E0,FC679038AE413B23";

const gameClient = (session: Session, ...args: ReadonlyArray<string>) =>
  captureOutput(bin("game-client"), args, {
    STAVKA_HOST: "local",
    STAVKA_CLIENT_SERVER: serverContainer(session.run),
    STAVKA_CLIENT_ADDONS: `stavka/test/${session.run}/addons`,
    STAVKA_CLIENT_ADDON_IDS: ADDONS,
    // Half an hour on foot is some 3 GB with this, and the map's small text can be read; at 37 no more.
    CAPTURE_QP: process.env.CAPTURE_QP ?? "34",
  });

const running = (container: string) =>
  captureOutput("podman", ["ps", "--format", "{{.Names}}"]).pipe(
    Effect.map((names) => names.split("\n").includes(container)),
  );

/** When a process began, in the kernel's ticks since the machine did; `undefined` once it has ended. */
const beganAt = (pid: number) =>
  Effect.try({
    try: () => readFileSync(`/proc/${pid}/stat`, "utf8"),
    catch: () => new NotReady({ message: `process ${pid} has ended` }),
  }).pipe(
    // The name in brackets may hold anything; the state and the times come after it.
    Effect.map((stat) => stat.slice(stat.lastIndexOf(")") + 2).split(" ")),
    Effect.map(([state, ...rest]) => (state === "Z" ? undefined : rest[18])),
    Effect.catchTag("NotReady", () => Effect.succeed(undefined)),
  );

/**
 * Whether the process `up` left behind still waits for a slot or runs the
 * server. Its number may be another process's by now, but not with its beginning.
 */
const launched = ({ launcher }: Session) =>
  beganAt(launcher.pid).pipe(
    Effect.map((began) => began !== undefined && began === launcher.began),
  );

/** End it, and the server's container, whose name carries the run too. True when both are gone. */
const ends = (session: Session) =>
  Effect.gen(function* () {
    const container = serverContainer(session.run);
    yield* captureOutput("podman", ["rm", "-f", "-t", "5", "--ignore", container]);
    return !(yield* launched(session));
  }).pipe(Effect.catchTag("NotReady", () => Effect.succeed(false)));

/** Whether a read of the report works yet. */
const works = <A>(read: Effect.Effect<A, NotReady>) =>
  read.pipe(
    Effect.as(true),
    Effect.catchTag("NotReady", () => Effect.succeed(false)),
  );

const SLOT_SECONDS = 3600;
const GAME_SECONDS = 240;
const GAME_STARTS = 3;

export const up = (name: string | undefined, parameters: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (existsSync(SESSION_FILE)) {
      const open = yield* currentSession;
      return yield* new Usage({
        message: `the session '${open.run}' is open; \`pnpm player down\` first`,
      });
    }
    if (yield* running(CLIENT)) {
      return yield* new NotReady({ message: `${CLIENT} runs already, and not for this tool` });
    }
    const now = new Date(yield* Clock.currentTimeMillis).toISOString();
    const run = name ?? `play-${now.slice(0, 19).replaceAll(/[-:]/g, "").toLowerCase()}`;
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(run)) {
      return yield* new Usage({ message: "a run is lower-case letters, digits and dashes" });
    }
    if (existsSync(serverRoot(run)) || existsSync(playDirectory(run))) {
      return yield* new Usage({ message: `there was a run '${run}' already; take another name` });
    }
    yield* note(run, { what: "up", parameters });
    // The server outlives this command: a session and process group of its own,
    // whose number `down` ends it by, and its output in a file.
    const slotLog = join(playDirectory(run), "slot.log");
    const detached = 'log="$1"; shift; setsid "$@" >"$log" 2>&1 < /dev/null & echo $!';
    const server = [bin("test-slot"), "--wait", String(SLOT_SECONDS), bin("player-server"), run];
    const pid = Number(
      yield* captureOutput("bash", [
        "-c",
        detached,
        "player-up",
        slotLog,
        ...server,
        ...parameters,
      ]),
    );
    const launcher = { pid, began: (yield* beganAt(pid)) ?? "" };
    const session: Session = { run, recording: run, launcher };
    writeFileSync(SESSION_FILE, JSON.stringify(session), { mode: 0o600 });
    yield* Console.error(`player: starting the server of '${run}' in a test slot`);
    const report = reportFile(run);
    const writes = works(readWorld(report));
    const over = Effect.all([writes, launched(session)]).pipe(Effect.map(([ok, on]) => ok || !on));
    yield* until(over, (is) => is, SLOT_SECONDS + 60);
    if (!(yield* writes)) {
      return yield* new NotReady({ message: `no server: ${readFileSync(slotLog, "utf8").trim()}` });
    }
    yield* gameClient(session, "start");
    // The game crashes at a start now and then, and on a busy host it takes
    // minutes: only one that has gone is started again.
    const joined = works(readPlayer(report));
    const there = gameClient(session, "windows").pipe(
      Effect.map((windows) => windows.split("\n").some((line) => line.startsWith("game: "))),
    );
    for (let start = 1; !(yield* joined); start++) {
      if (start > GAME_STARTS) {
        return yield* new NotReady({
          message:
            "the game did not join the server; look with `host/bin/game-client shot`, and `windows` for Steam's own",
        });
      }
      yield* Console.error("player: starting the game");
      yield* gameClient(session, "play");
      if ((yield* until(joined, (ok) => ok, 60)).ok) break;
      const over = Effect.all([joined, there]).pipe(Effect.map(([ok, up]) => ok || !up));
      yield* until(over, (ended) => ended, GAME_SECONDS);
    }
    yield* Effect.sleep(3000);
    yield* gameClient(session, "capture", "start", session.recording, "player");
    yield* note(run, { what: "joined" });
    yield* Console.log(`joined '${run}'; recording. Next: pnpm player join US assault`);
  });

interface Entry {
  readonly utc_ms: number;
  readonly what: string;
  readonly [key: string]: unknown;
}

const entries = (run: string): ReadonlyArray<Entry> =>
  existsSync(logFile(run))
    ? readFileSync(logFile(run), "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line): Entry => JSON.parse(line))
    : [];

const clock = (seconds: number) =>
  `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;

const describe = (entry: Entry) => {
  switch (entry.what) {
    case "act":
      return Array.isArray(entry.steps)
        ? `act ${entry.steps.map((step: { readonly step: string }) => step.step).join("; ")}`
        : `act refused or failed: ${String(entry.failed)}`;
    case "check":
      return `check ${String(entry.skill)}: ${entry.ok === true ? "ok" : "FAILED"}${entry.saw === undefined ? "" : `, ${String(entry.saw)}`}`;
    case "see":
      return `see ${String(entry.file)}`;
    default: {
      const { utc_ms: _, what, ...rest } = entry;
      return `${what} ${JSON.stringify(rest)}`;
    }
  }
};

const SHEET_COLUMNS = 5;
const SHEET_STILLS = 25;

/** The moments worth a still: the checks and looks, thinned out evenly. */
const moments = (all: ReadonlyArray<Entry>, start: number, seconds: number) => {
  const wanted = all
    .filter(({ what }) => what === "check" || what === "see" || what === "scenario")
    .map((entry) => ({
      at: (entry.utc_ms - start) / 1000,
      name: String(entry.skill ?? entry.name),
    }))
    .filter(({ at }) => at > 0 && at < seconds);
  const step = Math.max(1, wanted.length / SHEET_STILLS);
  return Array.from(
    { length: Math.min(SHEET_STILLS, wanted.length) },
    (_, index) => wanted[Math.floor(index * step)],
  ).filter((moment) => moment !== undefined);
};

/**
 * What a session leaves beside the recording: every action, look and check at
 * its time in the video, and a sheet of stills with their times.
 */
const review = (session: Session) =>
  Effect.gen(function* () {
    const { run, recording } = session;
    const capture = JSON.parse(
      readFileSync(join(EVIDENCE, "capture", recording, "capture.json"), "utf8"),
    ) as { readonly pts0_host_utc_ns: number | null; readonly seconds: number };
    if (capture.pts0_host_utc_ns === null) {
      return yield* Console.error("player: the recording ended by itself; no times for its log");
    }
    const start = capture.pts0_host_utc_ns / 1e6;
    const all = entries(run);
    writeFileSync(
      join(playDirectory(run), "timeline.txt"),
      `${all.map((entry) => `${clock(Math.max(0, (entry.utc_ms - start) / 1000))}  ${describe(entry)}`).join("\n")}\n`,
    );
    const stills = moments(all, start, capture.seconds);
    if (stills.length === 0) return;
    const inside = `/evidence/play/${run}`;
    const script = [
      "set -e; d=$(mktemp -d)",
      ...stills.map(
        ({ at, name }, index) =>
          `ffmpeg -v error -ss ${at.toFixed(2)} -i /evidence/capture/${recording}/video.mp4 -frames:v 1 -vf "scale=480:-2,drawtext=text='${clock(at).replace(":", "\\:")} ${name.replaceAll(/[^A-Za-z0-9 -]/g, "")}':x=6:y=h-24:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6" $d/${String(index).padStart(2, "0")}.png`,
      ),
      `ffmpeg -v error -y -i $d/%02d.png -vf tile=${SHEET_COLUMNS}x${Math.ceil(stills.length / SHEET_COLUMNS)} -frames:v 1 ${inside}/sheet.jpg`,
      "rm -r $d",
    ].join("\n");
    yield* captureOutput("podman", ["exec", CLIENT, "bash", "-c", script]);
  });

export const down = Effect.gen(function* () {
  const session = yield* currentSession;
  let trouble: string | undefined;
  if (yield* running(CLIENT)) {
    // Whatever is wrong with the recording, the game and the server are stopped.
    trouble = yield* Effect.gen(function* () {
      if ((yield* gameClient(session, "capture", "status", session.recording)) !== "recording") {
        return undefined;
      }
      yield* gameClient(session, "capture", "stop", session.recording);
      yield* review(session);
      return undefined;
    }).pipe(Effect.catchTag("NotReady", ({ message }) => Effect.succeed(message)));
    yield* gameClient(session, "stop");
  }
  // The server runs, starts this moment or still waits for its slot.
  if (yield* launched(session)) {
    yield* captureOutput("kill", ["-TERM", "--", `-${session.launcher.pid}`]).pipe(Effect.ignore);
  }
  if (!(yield* until(ends(session), (gone) => gone, 30)).ok) {
    return yield* new NotReady({
      message: `process ${session.launcher.pid} still runs the server of '${session.run}'; \`pnpm player down\` again`,
    });
  }
  rmSync(SESSION_FILE, { force: true });
  yield* Console.log(
    Object.entries({
      video: join(EVIDENCE, "capture", session.recording, "video.mp4"),
      stills: join(playDirectory(session.run), "sheet.jpg"),
      timeline: join(playDirectory(session.run), "timeline.txt"),
      server: serverRoot(session.run),
    })
      .filter(([, path]) => existsSync(path))
      .map(([what, path]) => `${what.padEnd(9)} ${path}`)
      .join("\n"),
  );
  const count = looks(session.run);
  yield* Console.log(`eye       ${count} looks, ${(count * EYE_USD).toFixed(5)} US dollars`);
  if (trouble !== undefined) {
    return yield* new NotReady({
      message: `all is stopped, but not the recording's part: ${trouble}`,
    });
  }
});
