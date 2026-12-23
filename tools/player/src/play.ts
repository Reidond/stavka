import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Clock, Console, Effect, Schema, type Scope } from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";

import { EYE_LOOKS, openEye } from "./eye";
import { EyeFailed, NotReady, SkillFailed } from "./failure";
import type { Question } from "./glance";
import { type DoneStep, type Hand, type HandFailedOrNotReady, openHand } from "./hand";
import { type Place, type Player, readPlayer, readTrack, readWorld, type World } from "./report";
import { captureOutput } from "./run";

export const CLIENT = "stavka-game-client";
/** The game host's own directories; the client container sees `evidence` as `/evidence`. */
const stavka = join(homedir(), "stavka");
export const EVIDENCE = join(stavka, "client/evidence");
export const HAND_SOCKET = join(stavka, "client/run/hand.sock");
export const SESSION_FILE = join(stavka, "client/run/player.json");

/** One stay on one test server, from `up` to `down`. */
export const Session = Schema.Struct({
  run: Schema.String,
  /** The recording's stream id, under `evidence/capture`. */
  recording: Schema.String,
  /** The process that waits for a test slot and then runs the server in it (session.ts). */
  launcher: Schema.Struct({ pid: Schema.Int, began: Schema.String }),
});
export type Session = typeof Session.Type;

export const serverRoot = (run: string) => join(stavka, "test", run);
export const serverContainer = (run: string) => `stavka-player-${run}`;
export const reportFile = (run: string) =>
  join(serverRoot(run), "profile/profile/stavka-report.jsonl");
export const playDirectory = (run: string) => join(EVIDENCE, "play", run);
export const logFile = (run: string) => join(playDirectory(run), "log.jsonl");

export const currentSession = Effect.try({
  try: () => readFileSync(process.env.STAVKA_PLAYER_SESSION ?? SESSION_FILE, "utf8"),
  catch: () => new NotReady({ message: "no session is open; `pnpm player up` starts one" }),
}).pipe(
  Effect.flatMap((text) =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(Session))(text).pipe(
      Effect.mapError((error) => new NotReady({ message: `${SESSION_FILE}: ${error.message}` })),
    ),
  ),
);

/** A line of the session's log: what was done, seen or checked, and when. */
export const note = (run: string, entry: Record<string, unknown>) =>
  Clock.currentTimeNanos.pipe(
    Effect.map((now) => {
      mkdirSync(playDirectory(run), { recursive: true, mode: 0o700 });
      appendFileSync(
        logFile(run),
        `${JSON.stringify({ utc_ms: Number(now / 1_000_000n), ...entry })}\n`,
      );
    }),
  );

export interface Area {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The player's body in the world. */
export interface Body {
  readonly at: Place;
  readonly looks: number;
  readonly up: number;
  readonly player: Player;
}

export interface Play {
  readonly session: Session;
  /** Keyboard and mouse; refused while the test server has no player, except to let go of keys. */
  readonly act: (
    ...steps: ReadonlyArray<string>
  ) => Effect.Effect<ReadonlyArray<DoneStep>, HandFailedOrNotReady>;
  readonly player: Effect.Effect<Player, NotReady>;
  readonly world: Effect.Effect<World, NotReady>;
  /** Where a squad has been since the match began. */
  readonly track: (squad: string) => Effect.Effect<Array<Place>, NotReady>;
  /** Fails with what is wrong instead when the player is dead or not deployed. */
  readonly body: Effect.Effect<Body, NotReady | SkillFailed>;
  /** A picture of the display as a file; its path. */
  readonly see: (
    name: string,
    options?: { readonly width?: number; readonly area?: Area },
  ) => Effect.Effect<string, NotReady>;
  /** Answer a small question about the picture (glance.ts). */
  readonly ask: <A>(question: (session: Session) => Glance<A>) => Effect.Effect<A, NotReady>;
  /** Ask the quick eye; `undefined` when there is none: a skill then goes on without it. */
  readonly look: <Answer extends string>(
    name: string,
    question: Question<Answer>,
  ) => Effect.Effect<Answer | undefined, NotReady>;
  readonly note: (entry: Record<string, unknown>) => Effect.Effect<void>;
}

/** A look at the picture that ends in one of a closed set of answers. */
export type Glance<A> = Effect.Effect<A, NotReady, ChildProcessSpawner.ChildProcessSpawner>;

export const DISPLAY = { width: 1920, height: 1080 } as const;
/** Small enough for a model to read cheaply, large enough for the game's text. */
export const PICTURE_WIDTH = 1280;

const take = (run: string, name: string, width: number, area: Area) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const file = `${new Date(now).toISOString().slice(11, 23).replaceAll(":", "")}-${name}.jpg`;
    mkdirSync(join(playDirectory(run), "stills"), { recursive: true, mode: 0o700 });
    const scale = (Math.min(width, area.width) / area.width).toFixed(4);
    const inside = `/evidence/play/${run}/stills/${file}`;
    const where = `${area.x},${area.y} ${area.width}x${area.height}`;
    const picture = `grim -s ${scale} -t jpeg -q 80 -g`.split(" ");
    yield* captureOutput("podman", ["exec", CLIENT, ...picture, where, inside]);
    yield* note(run, { what: "see", name, file });
    return join(playDirectory(run), "stills", file);
  });

export const see = (
  session: Session,
  name: string,
  options: { readonly width?: number; readonly area?: Area } = {},
) =>
  take(
    session.run,
    name,
    options.width ?? PICTURE_WIDTH,
    options.area ?? { x: 0, y: 0, ...DISPLAY },
  );

/** Steps that press, click and move nothing. */
const letsGo = (steps: ReadonlyArray<string>) => steps.every((step) => /^(up|wait) /.test(step));

/** How often this session has asked the quick eye, in all its commands. */
export const looks = (run: string) =>
  existsSync(logFile(run))
    ? readFileSync(logFile(run), "utf8").split('"what":"look"').length - 1
    : 0;

/** The hand, the report and the camera of the open session. */
export const openPlay: Effect.Effect<
  Play,
  NotReady,
  Scope.Scope | ChildProcessSpawner.ChildProcessSpawner
> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const session = yield* currentSession;
  const hand: Hand = yield* openHand(process.env.STAVKA_HAND_SOCKET ?? HAND_SOCKET);
  const report = reportFile(session.run);
  const player = readPlayer(report);
  const eye = yield* Effect.cached(openEye());
  return {
    session,
    act: (...steps) =>
      // Off the test server the game shows its main menu, where a click could
      // start or join something else.
      (letsGo(steps) ? Effect.void : player).pipe(
        Effect.andThen(hand.act(steps)),
        Effect.tap((done) => note(session.run, { what: "act", steps: done })),
        Effect.tapError((error) =>
          note(session.run, { what: "act", failed: error.message, asked: steps }),
        ),
      ),
    player,
    world: readWorld(report),
    track: (squad) => readTrack(report, squad),
    body: player.pipe(
      Effect.flatMap((now) =>
        now.alive && now.at !== undefined && now.looks !== undefined && now.up !== undefined
          ? Effect.succeed({ at: now.at, looks: now.looks, up: now.up, player: now })
          : Effect.fail(
              new SkillFailed({
                skill: "body",
                message: now.deployed ? "the player is dead" : "the player is not deployed",
              }),
            ),
      ),
    ),
    see: (name, options) =>
      see(session, name, options).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    ask: (question) =>
      question(session).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      ),
    look: (name, question) =>
      Effect.gen(function* () {
        const picture = yield* see(session, name, { area: question.area });
        return yield* Effect.gen(function* () {
          if (looks(session.run) >= EYE_LOOKS) {
            return yield* new EyeFailed({ message: `a session has ${EYE_LOOKS} looks` });
          }
          const { answer, confidence, ms } = yield* (yield* eye).look(picture, question).pipe(
            // Asked is asked: a look without an answer counts and may cost as much.
            Effect.tapError(({ message }) =>
              note(session.run, { what: "look", name, failed: message }),
            ),
          );
          yield* note(session.run, { what: "look", name, answer, confidence, ms });
          return answer;
        }).pipe(
          Effect.catchTag("EyeFailed", ({ message }) =>
            note(session.run, { what: "no eye", name, message }).pipe(
              Effect.andThen(Console.error(`player: going on without the eye: ${message}`)),
              Effect.as(undefined),
            ),
          ),
        );
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)),
    note: (entry) => note(session.run, entry),
  };
});
