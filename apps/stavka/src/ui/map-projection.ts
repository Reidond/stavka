/** World position `[x, y, z]`: `x` is east, `y` is height, `z` is north. */
export type WorldPosition = readonly [number, number, number];

export interface MapView {
  readonly width: number;
  readonly height: number;
  /** Metres between grid lines. */
  readonly gridStep: number;
  readonly gridX: ReadonlyArray<{ readonly at: number; readonly label: number }>;
  readonly gridY: ReadonlyArray<{ readonly at: number; readonly label: number }>;
  readonly project: (position: WorldPosition) => { readonly x: number; readonly y: number };
}

const niceStep = (span: number): number => {
  const rough = span / 6;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const scaled = rough / magnitude;
  return (scaled < 1.5 ? 1 : scaled < 3.5 ? 2 : scaled < 7.5 ? 5 : 10) * magnitude;
};

/**
 * Fit every known position into a `width` × `height` drawing with one scale on
 * both axes, north up. With nothing to show, or a single point, the view is a
 * 1 km square around it.
 */
export const fitMap = (
  positions: ReadonlyArray<WorldPosition>,
  width: number,
  height: number,
  padding = 48,
): MapView => {
  const xs = positions.map((position) => position[0]);
  const zs = positions.map((position) => position[2]);
  const centreX = xs.length === 0 ? 0 : (Math.min(...xs) + Math.max(...xs)) / 2;
  const centreZ = zs.length === 0 ? 0 : (Math.min(...zs) + Math.max(...zs)) / 2;
  const spanX = xs.length === 0 ? 0 : Math.max(...xs) - Math.min(...xs);
  const spanZ = zs.length === 0 ? 0 : Math.max(...zs) - Math.min(...zs);
  const innerWidth = Math.max(1, width - padding * 2);
  const innerHeight = Math.max(1, height - padding * 2);
  const scale = Math.min(innerWidth / Math.max(spanX, 1000), innerHeight / Math.max(spanZ, 1000));
  const project = (position: WorldPosition) => ({
    x: width / 2 + (position[0] - centreX) * scale,
    y: height / 2 - (position[2] - centreZ) * scale,
  });
  const gridStep = niceStep(Math.max(width, height) / scale);
  const lines = (centre: number, extent: number, toScreen: (world: number) => number) => {
    const half = extent / scale / 2;
    const result: Array<{ at: number; label: number }> = [];
    const first = Math.ceil((centre - half) / gridStep) * gridStep;
    for (let world = first; world <= centre + half; world += gridStep) {
      result.push({ at: toScreen(world), label: world });
    }
    return result;
  };
  return {
    width,
    height,
    gridStep,
    gridX: lines(centreX, width, (world) => width / 2 + (world - centreX) * scale),
    gridY: lines(centreZ, height, (world) => height / 2 - (world - centreZ) * scale),
    project,
  };
};

/** A rectangle in drawing units: left, top, width, height. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A marker that wants a text label next to it. Higher `priority` is placed first. */
export interface LabelRequest {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly priority: number;
}

/** Where a label's text goes, relative to its marker, as SVG `x`, `y` and `text-anchor`. */
export interface LabelSpot {
  readonly dx: number;
  readonly dy: number;
  readonly anchor: "start" | "middle" | "end";
}

/** Above, below, right, left, then the four corners, around a marker about 26 units across. */
const SPOTS: ReadonlyArray<LabelSpot> = [
  { dx: 0, dy: -16, anchor: "middle" },
  { dx: 0, dy: 26, anchor: "middle" },
  { dx: 16, dy: 4, anchor: "start" },
  { dx: -16, dy: 4, anchor: "end" },
  { dx: 11, dy: -13, anchor: "start" },
  { dx: -11, dy: -13, anchor: "end" },
  { dx: 11, dy: 22, anchor: "start" },
  { dx: -11, dy: 22, anchor: "end" },
];

const overlaps = (a: Box, b: Box): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * Places marker labels so that no two overlap each other or a marker: the
 * highest priority first, each at the first free spot around its marker.
 * A label with no free spot gets `null` and is not drawn; its marker stays,
 * named by its accessible label and tooltip. Text width is estimated from
 * `charWidth` per character, which errs wide for the map's 11-unit font.
 */
export const placeLabels = (
  requests: ReadonlyArray<LabelRequest>,
  obstacles: ReadonlyArray<Box>,
  width: number,
  height: number,
  charWidth = 6.2,
  lineHeight = 13,
): ReadonlyMap<string, LabelSpot | null> => {
  const taken: Array<Box> = [...obstacles];
  const placed = new Map<string, LabelSpot | null>();
  const order = requests
    .map((request, index) => ({ request, index }))
    .sort((a, b) => b.request.priority - a.request.priority || a.index - b.index);
  for (const { request } of order) {
    const w = request.text.length * charWidth;
    const boxAt = (spot: LabelSpot): Box => ({
      x: request.x + spot.dx - (spot.anchor === "middle" ? w / 2 : spot.anchor === "start" ? 0 : w),
      y: request.y + spot.dy - lineHeight + 3,
      w,
      h: lineHeight,
    });
    const fits = (box: Box) =>
      box.x >= 0 &&
      box.y >= 0 &&
      box.x + box.w <= width &&
      box.y + box.h <= height &&
      !taken.some((other) => overlaps(box, other));
    const spot = SPOTS.find((candidate) => fits(boxAt(candidate))) ?? null;
    if (spot !== null) taken.push(boxAt(spot));
    placed.set(request.id, spot);
  }
  return placed;
};
