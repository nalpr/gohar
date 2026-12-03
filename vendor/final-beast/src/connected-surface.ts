import { Container, Graphics, GraphicsPath, type FillInput, type PointData } from "pixi.js";
import type { Face, Region } from "./rect-coverage";
import { surface, type Treatment } from "./surface";

export type SharpShadow = Readonly<{ offset: Readonly<PointData>; fill: FillInput }>;
type Piece = Readonly<{ contour: GraphicsPath; treatment: Treatment }>;
type CentredRing = Region["outside"];

export const rectContour = ({ x, y, width, height }: Face) =>
  new GraphicsPath().rect(x, y, width, height);

const polygon = (ring: CentredRing) => new GraphicsPath().poly([...ring], true);

/** Paint only the exposed boundary; shared edges are absent from the native path. */
export function coverageSurface(regions: readonly Region[], treatment: Treatment): Graphics {
  const graphic = new Graphics();
  if (treatment.fill !== undefined) {
    for (const { outside, holes } of regions) {
      graphic.beginPath().path(polygon(outside)).fill(treatment.fill);
      if (holes.length) {
        const cuts = new GraphicsPath();
        for (const ring of holes) cuts.addPath(polygon(ring));
        graphic.beginPath().path(cuts).cut();
      }
    }
  }
  if (treatment.outline !== undefined) {
    for (const { outside, holes } of regions) {
      for (const ring of [outside, ...holes]) {
        graphic.beginPath().path(polygon(ring)).stroke(treatment.outline);
      }
    }
  }
  return graphic;
}

function shifted<T extends Graphics>(graphic: T, offset: Readonly<PointData>): T {
  graphic.position.copyFrom(offset);
  return graphic;
}

/** A single offset silhouette under the rest of the composition. */
export const sharedShadow = (regions: readonly Region[], shadow: SharpShadow) =>
  shifted(coverageSurface(regions, { fill: shadow.fill }), shadow.offset);

/** Each piece draws its own silhouette immediately before its face. */
export function seamedSurface(pieces: readonly Piece[], shadow?: SharpShadow): Container {
  const group = new Container();
  for (const { contour, treatment } of pieces) {
    if (shadow) group.addChild(shifted(surface(contour, { fill: shadow.fill }), shadow.offset));
    group.addChild(surface(contour, treatment));
  }
  return group;
}
