import { distance, type Place } from "./report";

/**
 * A way round what the player has walked into. The tool knows no map: ground is
 * free until the player stops on it. Then the place in front costs a lot to
 * cross, and so does the line on both sides of it, since most things in the way
 * are walls and fences; where the player has walked is free again. Between here
 * and there the cheapest way is taken, so one that does not work out gets dearer
 * until another is tried.
 */
export type Marks = Map<number, number>;

/** Metres. A body is a little narrower than two cells. */
const CELL = 0.5;
/** How far ahead a way is looked for, in cells. */
const REACH = 80;
/** What a marked cell costs to cross; a free one costs 2, a step across its corner 3. */
const MARK = 80;

type Cell = readonly [number, number];
const cellOf = (x: number, z: number): Cell => [Math.round(x / CELL), Math.round(z / CELL)];
const key = ([x, z]: Cell) => x * 65_536 + z;
const placeOf = ([x, z]: Cell): Place => [x * CELL, Number.NaN, z * CELL];

/** The player looked this way and got no further. */
export const mark = (marks: Marks, at: Place, looks: number, before: ReadonlyArray<Place>) => {
  const angle = (looks * Math.PI) / 180;
  const x = at[0] + 0.8 * Math.sin(angle);
  const z = at[2] + 0.8 * Math.cos(angle);
  const cells = new Set<number>();
  // The wall goes on through where it was met last, or else across the way.
  const near = before.filter((place) => distance(place, at) < 6);
  const last = near.findLast((place) => distance(place, at) > 0.7);
  const along =
    last === undefined ? angle + Math.PI / 2 : Math.atan2(at[0] - last[0], at[2] - last[2]);
  const half = Math.min(2 + 2 * near.length, 8);
  for (let metres = -half; metres <= half; metres += CELL / 2) {
    cells.add(key(cellOf(x + metres * Math.sin(along), z + metres * Math.cos(along))));
  }
  for (let east = -0.5; east <= 0.5; east += CELL / 2) {
    for (let north = -0.5; north <= 0.5; north += CELL / 2) {
      if (Math.hypot(east, north) <= 0.5) cells.add(key(cellOf(x + east, z + north)));
    }
  }
  for (const cell of cells) marks.set(cell, (marks.get(cell) ?? 0) + MARK);
  free(marks, at);
};

/** The player stands here, so nothing else does. */
export const free = (marks: Marks, at: Place) => {
  for (const east of [-0.25, 0, 0.25]) {
    for (const north of [-0.25, 0, 0.25]) marks.delete(key(cellOf(at[0] + east, at[2] + north)));
  }
};

/** Whether nothing known is on the straight line. */
const clear = (marks: Marks, from: Place, to: Place) => {
  const long = distance(from, to);
  for (let metres = 0.3; metres < long; metres += CELL / 2) {
    const part = metres / long;
    const cell = cellOf(from[0] + part * (to[0] - from[0]), from[2] + part * (to[2] - from[2]));
    if (marks.has(key(cell))) return false;
  }
  return true;
};

const STEPS = [-1, 0, 1].flatMap((x) =>
  [-1, 0, 1].flatMap((z) =>
    x === 0 && z === 0 ? [] : [{ x, z, cost: x === 0 || z === 0 ? 2 : 3 }],
  ),
);

/** The cells from `from` to `to`, cheapest first tried: Dijkstra from the goal, in buckets of whole costs. */
const cheapest = (marks: Marks, from: Cell, to: Cell): ReadonlyArray<Cell> => {
  const costs = new Map<number, number>([[key(to), 0]]);
  const next = new Map<number, Cell>();
  const buckets: Array<Array<Cell>> = [[to]];
  for (let cost = 0; cost < buckets.length; cost++) {
    for (const cell of buckets[cost] ?? []) {
      if (costs.get(key(cell)) !== cost) continue;
      if (key(cell) === key(from)) {
        const way: Array<Cell> = [];
        for (let on = next.get(key(cell)); on !== undefined; on = next.get(key(on))) way.push(on);
        return way;
      }
      for (const step of STEPS) {
        const beside: Cell = [cell[0] + step.x, cell[1] + step.z];
        if (Math.abs(beside[0] - from[0]) > REACH || Math.abs(beside[1] - from[1]) > REACH)
          continue;
        const sum = cost + step.cost + (marks.get(key(beside)) ?? 0);
        if (sum >= (costs.get(key(beside)) ?? Number.POSITIVE_INFINITY)) continue;
        costs.set(key(beside), sum);
        next.set(key(beside), cell);
        (buckets[sum] ??= []).push(beside);
      }
    }
  }
  return [];
};

/** The point to walk at now, to get from here to there. */
export const wayTo = (marks: Marks, at: Place, goal: Place): Place => {
  if (marks.size === 0) return goal;
  const far = (REACH - 4) * CELL;
  const part = Math.min(1, far / Math.max(distance(at, goal), 0.1));
  const end: Place = [at[0] + part * (goal[0] - at[0]), goal[1], at[2] + part * (goal[2] - at[2])];
  if (clear(marks, at, end)) return goal;
  const way = cheapest(marks, cellOf(at[0], at[2]), cellOf(end[0], end[2])).map(placeOf);
  // The furthest point of the way with nothing before it, and a step of it at least.
  const seen = way.slice(0, 24).findLast((place) => clear(marks, at, place));
  return seen !== undefined && distance(at, seen) > 1 ? seen : (way[2] ?? way.at(-1) ?? goal);
};
