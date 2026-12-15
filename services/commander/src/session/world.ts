import type { Changes, GroupState, MapBriefing, Snapshot, Vector3 } from "@stavka/protocol";

import type { World } from "./model";

/** A full snapshot replaces everything the Commander believed. */
export const fromSnapshot = (snapshot: Snapshot): World => ({
  mission: snapshot.mission,
  resources: snapshot.resources,
  groups: snapshot.friendly_groups,
  objectives: snapshot.objectives,
  contacts: snapshot.known_enemies,
  ...(snapshot.hq === undefined ? {} : { hq: snapshot.hq }),
});

const upsert = <A extends { readonly id: string }>(
  current: ReadonlyArray<A>,
  incoming: ReadonlyArray<A>,
  removed: ReadonlyArray<string>,
): ReadonlyArray<A> => {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) byId.set(item.id, item);
  for (const id of removed) byId.delete(id);
  return [...byId.values()];
};

/** Merge a delta into the acknowledged baseline. */
export const applyChanges = (world: World, changes: Changes): World => {
  const moved = new Map(changes.groups_moved.map((move) => [move.id, move.position]));
  const groups = upsert<GroupState>(
    world.groups.map((group) => {
      const position = moved.get(group.id);
      return position === undefined ? group : { ...group, position };
    }),
    changes.groups_upserted,
    changes.groups_destroyed,
  );
  return {
    mission: changes.mission,
    resources: changes.resources,
    groups,
    objectives: upsert(world.objectives, changes.objectives_upserted, changes.objectives_removed),
    contacts: upsert(world.contacts, changes.known_enemies_upserted, changes.known_enemies_expired),
    ...(changes.hq === undefined ? {} : { hq: changes.hq }),
  };
};

/** Horizontal distance in metres; `y` is height and is ignored. */
export const distance = (left: Vector3, right: Vector3): number =>
  Math.hypot(left[0] - right[0], left[2] - right[2]);

export const round = (value: number, digits = 0): number => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

/** Coordinates go on the wire with at most three decimal places. */
export const wirePosition = (position: Vector3): Vector3 => [
  round(position[0], 3),
  round(position[1], 3),
  round(position[2], 3),
];

export const nearest = <A extends { readonly position: Vector3 }>(
  from: Vector3,
  items: ReadonlyArray<A>,
): A | undefined => {
  let best: A | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const itemDistance = distance(from, item.position);
    if (itemDistance < bestDistance) {
      best = item;
      bestDistance = itemDistance;
    }
  }
  return best;
};

/** What the planner needs from a map briefing: its extent and the cells that are ground. */
export interface MapIndex {
  readonly contentHash: string;
  readonly widthMeters: number;
  readonly heightMeters: number;
  readonly resolution: number;
  /**
   * `"x:z"` grid keys of the cells the addon classified as traversable. The
   * grid is sparse: the addon leaves out a cell that is outside the world or
   * has no terrain surface, so a cell that is not here is not ground.
   */
  readonly open: ReadonlySet<string>;
}

export const indexMap = (briefing: MapBriefing): MapIndex => {
  const open = new Set<string>();
  for (const cell of briefing.terrain_grid) {
    if (cell.traversable) open.add(`${cell.grid[0]}:${cell.grid[1]}`);
  }
  return {
    contentHash: briefing.content_hash,
    widthMeters: briefing.grid_width * briefing.grid_resolution_meters,
    heightMeters: briefing.grid_height * briefing.grid_resolution_meters,
    resolution: briefing.grid_resolution_meters,
    open,
  };
};

export type PositionProblem =
  | "position_outside_map"
  | "position_not_traversable"
  | "position_outside_known_area";

/**
 * Without a map, an order may point this far beyond everything the snapshots
 * have placed. It covers a sergeant's 400 m leash and its 120 m flank offset
 * around a group or contact at the edge of what is known.
 */
export const NO_MAP_MARGIN_METERS = 500;

export interface KnownArea {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * The rectangle around every position the snapshots report: own groups,
 * objectives and the last known positions of contacts. `null` when they report
 * none.
 */
export const knownArea = (world: World): KnownArea | null => {
  const positions: ReadonlyArray<Vector3> = [
    ...world.groups.map((group) => group.position),
    ...world.objectives.map((objective) => objective.position),
    ...world.contacts.map((enemy) => enemy.last_known_position),
  ];
  const first = positions[0];
  if (first === undefined) return null;
  let area: KnownArea = { minX: first[0], maxX: first[0], minZ: first[2], maxZ: first[2] };
  for (const [x, , z] of positions) {
    area = {
      minX: Math.min(area.minX, x),
      maxX: Math.max(area.maxX, x),
      minZ: Math.min(area.minZ, z),
      maxZ: Math.max(area.maxZ, z),
    };
  }
  return area;
};

/**
 * The grid origin is world (0, 0). With a map, a position has to be inside it
 * and on a traversable cell. Without one the planner cannot know the map's
 * extent or its ground, so it holds an order to what the snapshots themselves
 * imply: not west or south of the origin, and no farther than
 * `NO_MAP_MARGIN_METERS` outside the rectangle of everything reported so far.
 * A world that reports no position at all implies no place to send anything.
 */
export const checkPosition = (
  map: MapIndex | null,
  position: Vector3,
  world: World,
): PositionProblem | null => {
  const [x, , z] = position;
  if (map === null) {
    const area = knownArea(world);
    if (area === null || x < 0 || z < 0) return "position_outside_known_area";
    const outside =
      x < area.minX - NO_MAP_MARGIN_METERS ||
      x > area.maxX + NO_MAP_MARGIN_METERS ||
      z < area.minZ - NO_MAP_MARGIN_METERS ||
      z > area.maxZ + NO_MAP_MARGIN_METERS;
    return outside ? "position_outside_known_area" : null;
  }
  if (x < 0 || z < 0 || x > map.widthMeters || z > map.heightMeters) return "position_outside_map";
  const key = `${Math.floor(x / map.resolution)}:${Math.floor(z / map.resolution)}`;
  return map.open.has(key) ? null : "position_not_traversable";
};
