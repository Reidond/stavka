import { Schema } from "effect";

import { Finite, Natural, PositiveInteger, Text } from "./primitives";

const GridPosition = Schema.Tuple([Natural, Natural]);

/** The addon's classifier v1 emits only `field` and `water`, always with cover `none`. */
export const TerrainType = Schema.Literals(["field", "water", "forest", "road", "urban"]);
export const CoverType = Schema.Literals(["none", "light", "heavy", "urban"]);

export const MapCell = Schema.Struct({
  grid: GridPosition,
  type: TerrainType,
  cover: CoverType,
  elevation: Finite,
  slope_degrees: Finite.check(Schema.isBetween({ minimum: 0, maximum: 90 })),
  traversable: Schema.Boolean,
});
export type MapCell = typeof MapCell.Type;

export const MapKeyFeature = Schema.Struct({
  name: Text,
  grid: GridPosition,
  type: Schema.Literals(["high_ground", "chokepoint", "settlement"]),
  elevation: Schema.optionalKey(Finite),
});
export type MapKeyFeature = typeof MapKeyFeature.Type;

export interface MapBriefingContent {
  readonly map_name: string;
  readonly grid_width: number;
  readonly grid_height: number;
  readonly grid_resolution_meters: number;
  readonly source: string;
  readonly classification_version: number;
  readonly terrain_grid: ReadonlyArray<MapCell>;
  readonly key_features: ReadonlyArray<MapKeyFeature>;
}

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * `StavkaTerrain.Hash` over the same canonical array the addon builds. Cells
 * and features are ordered by row then column, so order on the wire does not
 * change the digest.
 */
export const computeMapContentHash = (briefing: MapBriefingContent): string => {
  const cells = [...briefing.terrain_grid]
    .sort((left, right) => left.grid[1] - right.grid[1] || left.grid[0] - right.grid[0])
    .map((cell) => [
      cell.grid[0],
      cell.grid[1],
      cell.type,
      cell.cover,
      cell.elevation,
      cell.slope_degrees,
      cell.traversable,
    ]);
  const features = [...briefing.key_features]
    .sort(
      (left, right) =>
        left.grid[1] - right.grid[1] ||
        left.grid[0] - right.grid[0] ||
        compareText(left.type, right.type) ||
        compareText(left.name, right.name),
    )
    .map((feature) => [
      feature.grid[0],
      feature.grid[1],
      feature.type,
      feature.name,
      feature.elevation ?? null,
    ]);
  const canonical = JSON.stringify([
    "stavka-map-briefing-v1",
    briefing.map_name,
    briefing.grid_width,
    briefing.grid_height,
    briefing.grid_resolution_meters,
    briefing.source,
    briefing.classification_version,
    cells,
    features,
  ]);
  let primary = 0x811c_9dc5;
  let secondary = 0x9e37_79b9;
  for (let index = 0; index < canonical.length; index += 1) {
    const code = canonical.charCodeAt(index);
    primary = Math.imul(primary ^ code, 0x0100_0193) >>> 0;
    secondary = Math.imul(secondary ^ ((code + index) >>> 0), 0x5bd1_e995) >>> 0;
  }
  const hex = (value: number) => value.toString(16).padStart(8, "0");
  return `stavka-map-v1-${hex(primary)}${hex(secondary)}`;
};

/**
 * `StavkaTerrain.Upload`. At most 4096 cells; the grid origin is world (0, 0).
 * The grid is sparse: a cell outside the world bounds or without a terrain
 * surface is left out, so `terrain_grid` can hold fewer than
 * `grid_width * grid_height` cells (240 of 256 on Arland in game 1.9.0.47). A
 * cell that is absent is not ground a group can be sent to.
 */
export const MapBriefing = Schema.Struct({
  map_name: Text,
  grid_size: PositiveInteger,
  grid_width: PositiveInteger,
  grid_height: PositiveInteger,
  grid_resolution_meters: PositiveInteger,
  source: Schema.Literal("arma_extracted"),
  classification_version: PositiveInteger,
  content_hash: Text,
  terrain_grid: Schema.Array(MapCell).check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  key_features: Schema.Array(MapKeyFeature),
}).check(
  Schema.makeFilter((briefing) => {
    if (briefing.grid_size !== Math.max(briefing.grid_width, briefing.grid_height)) {
      return "grid_size must equal the larger grid dimension";
    }
    const seen = new Set<string>();
    for (const cell of briefing.terrain_grid) {
      if (cell.grid[0] >= briefing.grid_width || cell.grid[1] >= briefing.grid_height) {
        return "terrain cell is outside the grid";
      }
      const key = `${cell.grid[0]}:${cell.grid[1]}`;
      if (seen.has(key)) return "terrain cell is duplicated";
      seen.add(key);
    }
    for (const feature of briefing.key_features) {
      if (!seen.has(`${feature.grid[0]}:${feature.grid[1]}`)) {
        return "key feature must reference a serialized terrain cell";
      }
    }
    if (briefing.content_hash !== computeMapContentHash(briefing)) {
      return "content_hash does not match the canonical briefing";
    }
    return undefined;
  }),
);
export type MapBriefing = typeof MapBriefing.Type;
