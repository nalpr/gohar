import { Graphics, type FillInput, type GraphicsPath, type StrokeInput } from "pixi.js";

export type Treatment = Readonly<{ fill?: FillInput; outline?: StrokeInput }>;

/** Repaint the same native node so its local geometry references remain usable. */
export function paintSurface(
  node: Graphics,
  contour: GraphicsPath,
  treatment: Treatment,
): Graphics {
  node.clear().path(contour);
  if (treatment.fill !== undefined) node.fill(treatment.fill);
  if (treatment.outline !== undefined) node.stroke(treatment.outline);
  return node;
}

export function surface(contour: GraphicsPath, treatment: Treatment): Graphics {
  return paintSurface(new Graphics(), contour, treatment);
}
