// A map briefing as the addon uploads it (`packages/protocol/README.md` and
// `mods/Stavka`, `StavkaTerrain`): 8 by 8 cells of 512 m, dry but for one.
import { FACTION } from "../support/stack.ts";

const CELLS = 8;
const METERS = 512;

/** `[x, z]` of a point in the one cell of water, among the bases of `support/wire.ts`. */
export const SEA = [1900, 3500] as const;

/** A point in another cell, which is dry unless a map says otherwise. */
export const POND = [1300, 3500] as const;

type Point = readonly [number, number];

const terrainWith = (water: Point): Cell[] =>
  Array.from({ length: CELLS * CELLS }, (_, index) => {
    const grid = [index % CELLS, Math.floor(index / CELLS)] as const;
    const wet = grid.every((cell, axis) => cell === Math.floor((water[axis] ?? 0) / METERS));
    return {
      grid,
      type: wet ? "water" : "field",
      cover: "none",
      elevation: wet ? -4 : 12,
      slope_degrees: 0,
      traversable: !wet,
    };
  });

/** One cell of a briefing's `terrain_grid`. */
export interface Cell {
  readonly grid: Point;
  readonly type: string;
  readonly cover: string;
  readonly elevation: number;
  readonly slope_degrees: number;
  readonly traversable: boolean;
}

/**
 * The addon's content hash: two 32-bit mixes over the briefing written as one JSON list.
 * `size` is the cells along x, those along z and the metres of one.
 */
export const contentHash = (
  name: string,
  size: readonly [number, number, number],
  terrain: ReadonlyArray<Cell>,
): string => {
  const canonical = JSON.stringify([
    "stavka-map-briefing-v1",
    name,
    ...size,
    "arma_extracted",
    1,
    terrain.map((cell) => [
      ...cell.grid,
      cell.type,
      cell.cover,
      cell.elevation,
      cell.slope_degrees,
      cell.traversable,
    ]),
    [],
  ]);
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < canonical.length; index += 1) {
    const code = canonical.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ ((code + index) >>> 0), 0x5bd1e995) >>> 0;
  }
  const hex = (value: number) => value.toString(16).padStart(8, "0");
  return `stavka-map-v1-${hex(first)}${hex(second)}`;
};

/** The body of the `map` call, without `session_id`: a map whose water is at `water`. */
export const arenaMap = (epoch: number, water: Point = SEA) => {
  const terrain = terrainWith(water);
  return {
    protocol_version: 1,
    faction: FACTION,
    mission_epoch: epoch,
    mission_id: "tear-arland",
    briefing: {
      map_name: "Arland",
      grid_size: CELLS,
      grid_width: CELLS,
      grid_height: CELLS,
      grid_resolution_meters: METERS,
      source: "arma_extracted",
      classification_version: 1,
      content_hash: contentHash("Arland", [CELLS, CELLS, METERS], terrain),
      terrain_grid: terrain,
      key_features: [],
    },
  };
};
