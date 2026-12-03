import type { PointData } from "pixi.js";

/** A camera view over one World: the World point at screen centre, plus scale. */
export type Lens = Readonly<{ x: number; y: number; zoom: number }>;
export type Viewport = Readonly<{ width: number; height: number }>;
export type FocusBounds = Readonly<{ at: PointData; width: number; height: number }>;
export type ZoomRange = Readonly<{ min: number; max: number }>;

/** Line-like bounds use their nonzero extent. An explicitly supplied zoom can frame a point. */
export function fitLens(
  bounds: FocusBounds,
  viewport: Viewport,
  { min, max }: ZoomRange,
  pointZoom?: number,
): Lens | undefined {
  const { at, width, height } = bounds;
  if (
    ![at.x, at.y, width, height, viewport.width, viewport.height, min, max].every(
      Number.isFinite,
    ) ||
    width < 0 ||
    height < 0 ||
    viewport.width <= 0 ||
    viewport.height <= 0 ||
    min <= 0 ||
    max < min
  )
    return;
  let zoom = Infinity;
  if (width > 0) zoom = Math.min(zoom, (viewport.width / width) * 0.8);
  if (height > 0) zoom = Math.min(zoom, (viewport.height / height) * 0.8);
  if (!width && !height && pointZoom !== undefined) zoom = pointZoom;
  if (!Number.isFinite(zoom) || zoom <= 0) return;
  return { ...at, zoom: Math.max(min, Math.min(max, zoom)) };
}

export function projectLens(lens: Lens, viewport: Viewport, point: Readonly<PointData>): PointData {
  return {
    x: (point.x - lens.x) * lens.zoom + viewport.width / 2,
    y: (point.y - lens.y) * lens.zoom + viewport.height / 2,
  };
}

export function unprojectLens(
  lens: Lens,
  viewport: Viewport,
  point: Readonly<PointData>,
): PointData {
  return {
    x: (point.x - viewport.width / 2) / lens.zoom + lens.x,
    y: (point.y - viewport.height / 2) / lens.zoom + lens.y,
  };
}

/**
 * Place a World focus at a chosen screen point. The Lens remains the entrance's
 * authored focus and zoom; only its camera pivot carries the handoff anchor.
 */
export function lensAt(
  focus: Readonly<PointData>,
  screen: Readonly<PointData>,
  viewport: Viewport,
  zoom: number,
): Lens {
  return {
    x: focus.x - (screen.x - viewport.width / 2) / zoom,
    y: focus.y - (screen.y - viewport.height / 2) / zoom,
    zoom,
  };
}
