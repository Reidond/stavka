import { Clock, Effect } from "effect";

import { SkillFailed } from "./failure";
import type { Play } from "./play";
import { bearing, distance, type Place, turnTo } from "./report";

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

/** How far off the goal a way around is tried, one after the other, each longer than the last. */
const ASIDE = [70, -70, 110, -110, 150, -150];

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
 * Go to a place, or after one that moves, in a straight line. When something is
 * in the way it climbs over it, as over a fence, and when that does not help
 * backs off and goes round it, a little further each time.
 */
export const walk = <E>(play: Play, target: Effect.Effect<Place, E>, options: WalkOptions = {}) =>
  Effect.gen(function* () {
    const within = options.within ?? 1.5;
    const start = yield* Clock.currentTimeMillis;
    const began = (yield* play.body).at;
    let from = began;
    const limit = options.seconds ?? 60 + distance(from, yield* target) / 1.5;
    yield* turn(play, bearing(from, yield* target), 0);
    const forward = options.sprint === true ? ["down shift", "down w"] : ["down w"];
    yield* play.act(...forward);
    let since = yield* Clock.currentTimeMillis;
    let detours = 0;
    let tries = 0;
    let stuckAt = Number.POSITIVE_INFINITY;
    while (true) {
      const now = yield* Clock.currentTimeMillis;
      const { at, looks, up } = yield* play.body;
      const goal = yield* target;
      const left = distance(at, goal);
      if (left <= within) {
        // The player takes another step before they stand.
        yield* play.act("up w", "up shift", "wait 400");
        return { seconds: Math.round((now - start) / 1000), left: round(left), detours };
      }
      if ((now - start) / 1000 > limit) {
        yield* play.act("up w", "up shift");
        return yield* new SkillFailed({
          skill: "walk",
          message: `still ${round(left)} m away after ${Math.round(limit)} s and ${detours} detours, at ${at.map(round).join(" ")}`,
        });
      }
      if (now - since > 1200) {
        if (distance(from, at) < 0.6) {
          // Something new is in the way: begin again with a climb over it.
          if (left < stuckAt - 10) tries = 0;
          stuckAt = left;
          detours++;
          if (tries++ % 2 === 0) yield* play.act("key space 150", "wait 1300");
          else {
            yield* play.act("up w", "up shift", "hold s 400");
            // Where the walk began is free ground; where it stopped may be the inside of a tent.
            const back = distance(at, began);
            if (back > 2 && back < 20) yield* leg(play, bearing(at, began), back - 1);
            const [off = 0] = ASIDE.slice((tries / 2 - 1) % ASIDE.length);
            const here = (yield* play.body).at;
            yield* leg(play, bearing(here, goal) + off, Math.min(6 + tries, 24));
            yield* turn(play, bearing((yield* play.body).at, goal), 0);
            yield* play.act(...forward);
          }
        }
        from = (yield* play.body).at;
        since = yield* Clock.currentTimeMillis;
        continue;
      }
      const right = turnTo(looks, bearing(at, goal));
      // Far off course at close range a run overshoots: turn on the spot.
      if (Math.abs(right) > 60) {
        yield* play.act("up w", "up shift");
        yield* turn(play, bearing(at, goal), 0);
        yield* play.act(...forward);
      } else if (Math.abs(right) > 2 || Math.abs(up) > 8) {
        yield* play.act(`turn ${points(right)} ${points(up)} 100`, "wait 100");
      } else {
        yield* play.act("wait 100");
      }
    }
  });

export const toPlace = (x: number, z: number): Effect.Effect<Place> => Effect.succeed([x, 0, z]);
