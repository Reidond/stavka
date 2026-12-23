import { Clock, Effect } from "effect";

import { SkillFailed } from "./failure";
import type { Play } from "./play";
import { bearing, distance, type Place, turnTo } from "./report";
import { free, mark, type Marks, wayTo } from "./way";

/**
 * The closed loops: they look at the report several times a second and correct
 * with the mouse, so nobody has to know how far a view turns or how fast a
 * soldier runs. Everything they do goes through the keyboard and mouse.
 */

/** Mouse points to a degree of view, on foot, at the game's default sensitivity (measured). */
const POINTS_PER_DEGREE = 12.6;
/** The report lags the picture by a tick of the server and one of the reporter. */
const REPORT_MS = 160;
const EYES = 1.6;

const points = (degrees: number) => Math.round(degrees * POINTS_PER_DEGREE);
const round = (value: number) => Math.round(value * 10) / 10;

/** Look at a bearing, and up or down when asked, to within a degree. */
export const turn = (play: Play, to: number, up?: number) =>
  Effect.gen(function* () {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { looks, up: now } = yield* play.body;
      const right = turnTo(looks, to);
      const higher = up === undefined ? 0 : up - now;
      if (Math.abs(right) < 1 && Math.abs(higher) < 1) return;
      const over = Math.round(Math.max(60, Math.abs(right) * 3, Math.abs(higher) * 3));
      yield* play.act(`turn ${points(right)} ${-points(higher)} ${over}`, `wait ${REPORT_MS}`);
    }
    const { looks, up: now } = yield* play.body;
    const high = up === undefined || Math.abs(up - now) < 2;
    if (Math.abs(turnTo(looks, to)) < 2 && high) return;
    return yield* new SkillFailed({
      skill: "turn",
      message: `asked for ${round(to)}${up === undefined ? "" : ` (${round(up)} up)`}, looks at ${round(looks)} (${round(now)} up)`,
    });
  });

/** Look at a point of the world. */
export const aim = (play: Play, target: Place) =>
  Effect.gen(function* () {
    const { at } = yield* play.body;
    const flat = Math.max(distance(at, target), 0.1);
    const up = (Math.atan2(target[1] - at[1] - EYES, flat) * 180) / Math.PI;
    yield* turn(play, bearing(at, target), up);
  });

export interface WalkOptions {
  /** Close enough, in metres. */
  readonly within?: number;
  readonly sprint?: boolean;
  readonly seconds?: number;
}

/** Higher or lower than this, and steeper than a slope, is another floor: a roof, or the ground below a platform. */
const FLOOR = 1.8;

/** Go straight on a bearing for so many metres, or until something is in the way. */
const leg = (play: Play, to: number, metres: number) =>
  Effect.gen(function* () {
    yield* turn(play, to, 0);
    yield* play.act("down w");
    const { at: start } = yield* play.body;
    let from = start;
    while (distance(start, from) < metres) {
      yield* play.act("wait 800");
      const { at } = yield* play.body;
      if (distance(from, at) < 0.6) break;
      from = at;
    }
    yield* play.act("up w");
  });

/**
 * Go to a place, or after one that moves. When something is in the way it climbs
 * over it, as over a fence, and when that does not help goes round it (way.ts).
 * Above or below the place, as on the roof of its tent, it walks on and comes
 * back.
 */
export const walk = <E>(play: Play, target: Effect.Effect<Place, E>, options: WalkOptions = {}) =>
  Effect.gen(function* () {
    const within = options.within ?? 1.5;
    const start = yield* Clock.currentTimeMillis;
    let from = (yield* play.body).at;
    const limit = options.seconds ?? 60 + distance(from, yield* target) / 1.5;
    yield* turn(play, bearing(from, yield* target), 0);
    const forward = options.sprint === true ? ["down shift", "down w"] : ["down w"];
    yield* play.act(...forward);
    let since = yield* Clock.currentTimeMillis;
    let detours = 0;
    const marks: Marks = new Map();
    const climbed: Array<Place> = [];
    const stopped: Array<Place> = [];
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      const { at, looks, up } = yield* play.body;
      const goal = yield* target;
      free(marks, at);
      const left = distance(at, goal);
      const over = at[1] - goal[1];
      const otherFloor = Math.abs(over) > Math.max(FLOOR, left);
      if (left <= within && !otherFloor) {
        // The player takes another step before they stand.
        yield* play.act("up w", "up shift", "wait 400");
        return { seconds: Math.round((now - start) / 1000), left: round(left), detours };
      }
      if ((now - start) / 1000 > limit) {
        yield* play.act("up w", "up shift");
        return yield* new SkillFailed({
          skill: "walk",
          message: `still ${round(left)} m away${otherFloor ? ` and ${round(Math.abs(over))} m ${over > 0 ? "above" : "below"} it` : ""} after ${Math.round(limit)} s and ${detours} detours, at ${at.map(round).join(" ")}`,
        });
      }
      if (left <= within) {
        detours++;
        yield* play.act("up w", "up shift");
        yield* leg(play, looks + (detours % 2 === 0 ? 70 : -70), 8);
      } else if (now - since > 900) {
        const gone = distance(from, at);
        from = at;
        since = now;
        if (gone > 0.6) continue;
        detours++;
        if (climbed.every((place) => distance(place, at) > 3)) {
          climbed.push(at);
          yield* play.act("key space 150", "wait 1300");
          since = yield* Clock.currentTimeMillis;
          if (distance((yield* play.body).at, at) > 0.8) continue;
        }
        mark(marks, at, looks, stopped);
        stopped.push(at);
        yield* play.act("up w", "up shift", "hold s 200");
      } else {
        const right = turnTo(looks, bearing(at, wayTo(marks, at, goal)));
        if (Math.abs(right) <= 60) {
          yield* Math.abs(right) > 2 || Math.abs(up) > 8
            ? play.act(`turn ${points(right)} ${points(up)} 100`, "wait 100")
            : play.act("wait 100");
          continue;
        }
        // Far off course at close range a run overshoots: turn on the spot.
        yield* play.act("up w", "up shift");
      }
      const here = (yield* play.body).at;
      yield* turn(play, bearing(here, wayTo(marks, here, yield* target)), 0);
      yield* play.act(...forward);
      from = (yield* play.body).at;
      since = yield* Clock.currentTimeMillis;
    }
  });

/** A place whose height nobody named: any floor there will do. */
export const toPlace = (x: number, z: number): Effect.Effect<Place> =>
  Effect.succeed([x, Number.NaN, z]);
