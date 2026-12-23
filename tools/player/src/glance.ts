import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { Effect } from "effect";

import { NotReady } from "./failure";
import { type Area, CLIENT, type Glance, playDirectory, type Session } from "./play";
import { captureOutput } from "./run";

/**
 * Small questions about the picture, each with a closed set of answers. Most
 * are answered here from the colours of a known part of the display; a
 * `Question` is one for the quick eye (eye.ts).
 */

export interface Question<Answer extends string> {
  /** The part of the display it is about, and all the eye is shown: the Steam account's name is in none. */
  readonly area: Area;
  readonly asks: string;
  /** Each answer and what it means. */
  readonly answers: Readonly<Record<Answer, string>>;
}

/** What a click does while the commanding wheel is open and the mouse was moved up. */
export const wheelTop: Question<"recruit" | "remove" | "follow" | "another" | "no_menu"> = {
  area: { x: 640, y: 240, width: 640, height: 640 },
  asks: "What does the topmost item of the round command menu say?",
  answers: {
    recruit: "Recruit",
    remove: "Remove from group",
    follow: "Follow me",
    another: "something else",
    no_menu: "no round menu is open",
  },
};

interface Pixels {
  readonly width: number;
  readonly height: number;
  /** Red, green and blue of a point of the area, 0 to 255. */
  readonly at: (x: number, y: number) => readonly [number, number, number];
}

const pixels = (session: Session, area: Area) =>
  Effect.gen(function* () {
    const file = "glance.ppm";
    mkdirSync(playDirectory(session.run), { recursive: true, mode: 0o700 });
    const inside = `/evidence/play/${session.run}/${file}`;
    const where = `${area.x},${area.y} ${area.width}x${area.height}`;
    const command = "grim -s 1 -t ppm -g".split(" ");
    yield* captureOutput("podman", ["exec", CLIENT, ...command, where, inside]);
    const path = join(playDirectory(session.run), file);
    const data = yield* Effect.try({
      try: () => readFileSync(path),
      catch: () => new NotReady({ message: `no picture in ${path}` }),
    });
    rmSync(path, { force: true });
    const [, size = ""] = data.subarray(0, 32).toString("latin1").split("\n");
    const [width = 0, height = 0] = size.split(" ").map(Number);
    const start = data.length - width * height * 3;
    const picture: Pixels = {
      width,
      height,
      at: (x, y) => {
        const i = start + (y * width + x) * 3;
        return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
      },
    };
    return picture;
  });

/** The columns of the area with a point of that colour. */
const columns = (picture: Pixels, is: (colour: readonly [number, number, number]) => boolean) => {
  const found: Array<number> = [];
  for (let x = 0; x < picture.width; x++) {
    for (let y = 0; y < picture.height; y++) {
      if (is(picture.at(x, y))) {
        found.push(x);
        break;
      }
    }
  }
  return found;
};

/** The orange the game writes the commander's name in and lights a tab with. */
const isOrange = ([red, green, blue]: readonly [number, number, number]) =>
  red > 190 && green > 120 && green < 190 && blue < 110;

/**
 * Who does the open map's header name after "Commander:"? The name is orange:
 * "AI" is some 20 points wide, "AI (Stavka)" over 60, and nothing is there
 * when the map is closed. A player's name is as wide as it is, so ask only
 * while no player has the role.
 */
export const mapHeader = (session: Session): Glance<"AI" | "AI (Stavka)" | "not shown"> =>
  pixels(session, { x: 1700, y: 105, width: 200, height: 34 }).pipe(
    Effect.map((picture) => {
      const orange = columns(picture, isOrange);
      const first = orange[0];
      const last = orange.at(-1);
      if (first === undefined || last === undefined) return "not shown";
      return last - first > 45 ? "AI (Stavka)" : "AI";
    }),
  );

export interface TaskPanel {
  readonly tab: "Available" | "All";
  /** Where to click for the "All" tab: the panel is not always in the same place. */
  readonly all: { readonly x: number; readonly y: number };
  readonly rows: number;
}

/** Is the objectives list open, on which tab, and how many tasks does it show? */
export const taskPanel = (session: Session): Glance<TaskPanel | "closed"> =>
  Effect.gen(function* () {
    const corner = { x: 20, y: 50 };
    const picture = yield* pixels(session, { ...corner, width: 420, height: 560 });
    // A long orange line runs under the tabs; the lit tab is an orange box on
    // it. The map's own crosshair is such a line too, and runs on to the right.
    const line = Array.from({ length: picture.height }, (_, y) => {
      let from = 0;
      let best = { y, from: 0, length: 0 };
      for (let x = 0; x <= picture.width; x++) {
        if (x < picture.width && isOrange(picture.at(x, y))) continue;
        if (x - from > best.length) best = { y, from, length: x - from };
        from = x + 1;
      }
      return best;
    }).find(({ from, length }) => length > 250 && from + length < picture.width - 20);
    if (line === undefined) return "closed";
    const middle = line.y - 14;
    let lit = 0;
    for (let x = 0; x < 60; x++) if (isOrange(picture.at(line.from + x, middle - 8))) lit++;
    let rows = 0;
    let gap = 99;
    for (let y = line.y + 14; y < Math.min(line.y + 220, picture.height); y++) {
      let light = 0;
      for (let x = line.from + 24; x < line.from + 290; x++) {
        const [red, green, blue] = picture.at(x, y);
        if (red > 85 && green > 85 && blue > 85) light++;
      }
      // A row's text is some 15 points high; rows are 38 apart.
      if (light <= 12) gap++;
      else {
        if (gap > 8) rows++;
        gap = 0;
      }
    }
    return {
      tab: lit > 30 ? "Available" : "All",
      all: { x: corner.x + line.from + 82, y: corner.y + middle },
      rows,
    };
  });
