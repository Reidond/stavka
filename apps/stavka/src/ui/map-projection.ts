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
