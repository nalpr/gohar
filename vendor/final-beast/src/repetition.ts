import { Data, Result } from "effect";
import { Container, type PointData } from "pixi.js";

export type Placement = Readonly<{ index: number; x: number; y: number; rotation: number }>;
type Point = Readonly<PointData>;
type Rejection = "count" | "placement" | "instance";

export class RepetitionRejected extends Data.TaggedError("RepetitionRejected")<{
  readonly reason: Rejection;
}> {}

// This is a materialized collection, not an unbounded stream.
const maxCopies = 10_000;
const countValid = (n: number) => Number.isInteger(n) && n >= 0 && n <= maxCopies;
const bad = (reason: Rejection) => Result.fail(new RepetitionRejected({ reason }));
const finite = (point: Point) => Number.isFinite(point.x) && Number.isFinite(point.y);
const valid = (entry: Placement) => finite(entry) && Number.isFinite(entry.rotation);

function layout(count: number, at: (index: number) => Placement) {
  if (!countValid(count)) return bad("count");
  const placements = Array.from({ length: count }, (_, i) => at(i));
  return placements.every(valid) ? Result.succeed(placements) : bad("placement");
}

export function linear(origin: Point, step: Point, count: number) {
  if (!finite(origin) || !finite(step)) return bad("placement");
  return layout(count, (index) => ({
    index,
    x: origin.x + index * step.x,
    y: origin.y + index * step.y,
    rotation: 0,
  }));
}

export function grid(
  origin: Point,
  columnStep: Point,
  rowStep: Point,
  columns: number,
  rows: number,
) {
  if (!countValid(columns) || !countValid(rows)) return bad("count");
  if (!finite(origin) || !finite(columnStep) || !finite(rowStep)) return bad("placement");
  return layout(columns * rows, (index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    return {
      index,
      x: origin.x + column * columnStep.x + row * rowStep.x,
      y: origin.y + column * columnStep.y + row * rowStep.y,
      rotation: 0,
    };
  });
}

export function radial(
  center: Point,
  options: Readonly<{
    count: number;
    radius: number;
    start: number;
    sweep: number;
    facing: "fixed" | "radial";
  }>,
) {
  const { count, radius, start, sweep, facing } = options;
  if (!finite(center) || ![radius, start, sweep].every(Number.isFinite) || radius < 0) {
    return bad("placement");
  }
  // Half-open arc: a full turn does not place the first slot again.
  return layout(count, (index) => {
    const angle = start + (index / count) * sweep;
    return {
      index,
      x: center.x + radius * Math.cos(angle),
      y: center.y + radius * Math.sin(angle),
      rotation: facing === "radial" ? angle : 0,
    };
  });
}

/** A slot transform wraps each fresh instance; it never overwrites authored transforms. */
export function repeat<T extends Container>(
  placements: readonly Placement[],
  make: (slot: Placement) => T,
) {
  if (!countValid(placements.length)) return bad("count");
  if (!placements.every(valid)) return bad("placement");
  const root = new Container();
  const copies: { readonly frame: Container; readonly node: T }[] = [];
  let completed = false;
  try {
    for (const slot of placements) {
      const node = make(slot);
      if (node.parent || node.destroyed) return bad("instance");
      const frame = root.addChild(
        new Container({ position: { x: slot.x, y: slot.y }, rotation: slot.rotation }),
      );
      frame.addChild(node);
      copies.push({ frame, node });
    }
    completed = true;
    return Result.succeed({ root, copies });
  } finally {
    if (!completed) root.destroy({ children: true });
  }
}
