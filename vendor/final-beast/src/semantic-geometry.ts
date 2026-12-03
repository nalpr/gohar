import { areaContains, type Area } from "./areas";
import { makePath, PathRejected, type PathSpec } from "./path-geometry";
import { applyAffine, invertAffine, type Affine, type Point } from "./spatial-affine";

export type SemanticGeometry =
  | Readonly<{ kind: "point"; point: Point }>
  | Readonly<{ kind: "polygon"; points: readonly Point[] }>
  | Readonly<{ kind: "path"; spec: PathSpec; matrix: Affine }>
  | Readonly<{ kind: "area"; area: Area; matrix: Affine }>;

export type GeometryBounds = Readonly<{ min: Point; max: Point }>;

function boundsOfPoints(points: Iterable<Point>): GeometryBounds {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { min: { x: left, y: top }, max: { x: right, y: bottom } };
}

/** Exact for points and affine Areas; a conservative control hull for authored paths. */
export function geometryBounds(geometry: SemanticGeometry): GeometryBounds {
  switch (geometry.kind) {
    case "point":
      return { min: geometry.point, max: geometry.point };
    case "polygon":
      return boundsOfPoints(geometry.points);
    case "path": {
      const { spec, matrix } = geometry;
      const points = [applyAffine(matrix, spec.start)];
      for (const segment of spec.segments) {
        points.push(applyAffine(matrix, segment.to));
        if (segment.kind === "quadratic") points.push(applyAffine(matrix, segment.control));
        if (segment.kind === "cubic")
          points.push(applyAffine(matrix, segment.first), applyAffine(matrix, segment.second));
      }
      return boundsOfPoints(points);
    }
    case "area": {
      const {
        area: { shape },
        matrix,
      } = geometry;
      const center = applyAffine(matrix, shape);
      let rx: number;
      let ry: number;
      if (shape.kind === "rect") {
        rx = (Math.abs(matrix.a) * shape.width) / 2 + (Math.abs(matrix.c) * shape.height) / 2;
        ry = (Math.abs(matrix.b) * shape.width) / 2 + (Math.abs(matrix.d) * shape.height) / 2;
      } else {
        rx = Math.hypot(matrix.a * shape.rx, matrix.c * shape.ry);
        ry = Math.hypot(matrix.b * shape.rx, matrix.d * shape.ry);
      }
      return {
        min: { x: center.x - rx, y: center.y - ry },
        max: { x: center.x + rx, y: center.y + ry },
      };
    }
  }
}

type Line = readonly [Point, Point];
const epsilon = 1e-9;
/** Curve boundary comparisons declare their tolerance in the comparison space. */
export const curveBoundaryTolerance = 1e-4;
const maxCurveDepth = 10;
const maxOutlinePoints = 1024;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const midpoint = (a: Point, b: Point) => ({ x: a.x / 2 + b.x / 2, y: a.y / 2 + b.y / 2 });
const cross = (a: Point, b: Point, c: Point) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

function pointLine(point: Point, [a, b]: Line) {
  const length = distance(a, b);
  if (!length) return distance(point, a);
  const x = (b.x - a.x) / length;
  const y = (b.y - a.y) / length;
  const along = Math.min(length, Math.max(0, (point.x - a.x) * x + (point.y - a.y) * y));
  return distance(point, { x: a.x + x * along, y: a.y + y * along });
}

function lineDistance(first: Line, second: Line) {
  const [a, b] = first;
  const [c, d] = second;
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(
    pointLine(a, second),
    pointLine(b, second),
    pointLine(c, first),
    pointLine(d, first),
  );
}

function lines(points: readonly Point[], closed: boolean): readonly Line[] {
  const edges: Line[] = [];
  for (let i = 1; i < points.length; i++) edges.push([points[i - 1]!, points[i]!]);
  if (closed && points.length > 1) edges.push([points.at(-1)!, points[0]!]);
  return edges;
}

export function validPolygon(points: readonly Point[]) {
  const edges = lines(points, true);
  const origin = points[0]!;
  const area = edges.reduce((sum, [a, b]) => sum + cross(origin, a, b), 0);
  if (!Number.isFinite(area) || Math.abs(area) <= epsilon) return false;
  return edges.every(
    (edge, i) =>
      distance(...edge) > epsilon &&
      edges.every(
        (other, j) =>
          j <= i + 1 || (i === 0 && j === edges.length - 1) || lineDistance(edge, other) > epsilon,
      ),
  );
}

function polygonContains(points: readonly Point[], at: Point) {
  let inside = false;
  for (const line of lines(points, true)) {
    if (pointLine(at, line) <= epsilon) return true;
    const [a, b] = line;
    if (a.y > at.y !== b.y > at.y && at.x < a.x + ((b.x - a.x) * (at.y - a.y)) / (b.y - a.y))
      inside = !inside;
  }
  return inside;
}

function containsPoint(shape: SemanticGeometry, at: Point): boolean {
  switch (shape.kind) {
    case "point":
      return distance(shape.point, at) <= epsilon;
    case "polygon":
      return polygonContains(shape.points, at);
    case "area": {
      const inverse = invertAffine(shape.matrix);
      return !!inverse && areaContains(shape.area, applyAffine(inverse, at));
    }
    case "path":
      return pointDistance(at, shape) <= epsilon;
  }
}

// Curve/region comparisons use bounded subdivision in the shared metric. Point
// queries against a path use its native closest-point calculation instead.
function flatten(controls: readonly Point[], output: Point[], depth = 0): boolean {
  const start = controls[0]!;
  const end = controls.at(-1)!;
  if (output.length >= maxOutlinePoints) return false;
  if (controls.every((point) => pointLine(point, [start, end]) <= curveBoundaryTolerance)) {
    output.push(end);
    return true;
  }
  if (depth === maxCurveDepth) return false;
  const left = [start];
  const right = [end];
  let level = controls;
  while (level.length > 1) {
    level = level.slice(1).map((point, i) => midpoint(level[i]!, point));
    left.push(level[0]!);
    right.unshift(level.at(-1)!);
  }
  return flatten(left, output, depth + 1) && flatten(right, output, depth + 1);
}

function outline(
  shape: SemanticGeometry,
): { points: readonly Point[]; edges: readonly Line[] } | undefined {
  switch (shape.kind) {
    case "point":
      return { points: [shape.point], edges: [] };
    case "polygon":
      return { points: shape.points, edges: lines(shape.points, true) };
    case "area": {
      const { shape: region } = shape.area;
      let local: Point[];
      if (region.kind === "rect") {
        const { x, y, width, height } = region;
        local = [
          { x: x - width / 2, y: y - height / 2 },
          { x: x + width / 2, y: y - height / 2 },
          { x: x + width / 2, y: y + height / 2 },
          { x: x - width / 2, y: y + height / 2 },
        ];
      } else {
        local = Array.from({ length: 128 }, (_, i) => {
          const angle = (2 * Math.PI * i) / 128;
          return {
            x: region.x + region.rx * Math.cos(angle),
            y: region.y + region.ry * Math.sin(angle),
          };
        });
      }
      const points = local.map((point) => applyAffine(shape.matrix, point));
      return { points, edges: lines(points, true) };
    }
    case "path": {
      const map = (point: Point) => applyAffine(shape.matrix, point);
      const points = [map(shape.spec.start)];
      for (const segment of shape.spec.segments) {
        if (points.length >= maxOutlinePoints) return;
        const start = points.at(-1)!;
        const end = map(segment.to);
        switch (segment.kind) {
          case "line":
            points.push(end);
            break;
          case "quadratic":
            if (!flatten([start, map(segment.control), end], points)) return;
            break;
          case "cubic":
            if (!flatten([start, map(segment.first), map(segment.second), end], points)) return;
            break;
        }
      }
      return { points, edges: lines(points, shape.spec.closed ?? false) };
    }
  }
}

function pointDistance(point: Point, shape: SemanticGeometry): number {
  if (shape.kind === "point") return distance(point, shape.point);
  if (shape.kind === "path") {
    const path = makePath(shape.spec);
    if (path instanceof PathRejected) return Infinity;
    const metric = path.in({ kind: "world", transform: shape.matrix });
    if (metric instanceof PathRejected) return Infinity;
    const closest = metric.closest(point);
    if (closest instanceof PathRejected) return Infinity;
    return distance(point, closest.position);
  }
  if (containsPoint(shape, point)) return 0;
  const edges = outline(shape)?.edges;
  if (!edges) return NaN;
  return edges.reduce((best, edge) => Math.min(best, pointLine(point, edge)), Infinity);
}

export function geometryDistance(a: SemanticGeometry, b: SemanticGeometry): number {
  if (a.kind === "point") return pointDistance(a.point, b);
  if (b.kind === "point") return pointDistance(b.point, a);
  const first = outline(a);
  const second = outline(b);
  if (!first || !second) return NaN;
  if (
    (a.kind !== "path" && second.points.some((point) => containsPoint(a, point))) ||
    (b.kind !== "path" && first.points.some((point) => containsPoint(b, point)))
  )
    return 0;
  let gap = Infinity;
  for (const edge of first.edges) {
    for (const other of second.edges) {
      gap = Math.min(gap, lineDistance(edge, other));
      if (gap <= epsilon) return 0;
    }
  }
  return gap;
}

export function geometryIntersects(a: SemanticGeometry, b: SemanticGeometry): boolean | undefined {
  if (a.kind === "point") return containsPoint(b, a.point);
  if (b.kind === "point") return containsPoint(a, b.point);
  if (a.kind === "area") {
    const first = areaIntersects(a, b);
    if (first === true || b.kind !== "area") return first;
    return areaIntersects(b, a);
  }
  if (b.kind === "area") return areaIntersects(b, a);
  const gap = geometryDistance(a, b);
  if (Number.isNaN(gap)) return;
  return gap <= epsilon;
}

function areaIntersects(
  region: Extract<SemanticGeometry, { kind: "area" }>,
  other: SemanticGeometry,
) {
  const inverse = invertAffine(region.matrix);
  if (!inverse) return false;
  const { area } = region;
  const at = ({ x, y }: Point) => applyAffine(inverse, { x, y });
  if (other.kind === "polygon" || other.kind === "area") {
    const center = applyAffine(region.matrix, area.shape);
    if (areaContains(area, area.shape) && containsPoint(other, center)) return true;
  }
  return outline(other)?.edges.some(([start, end]) => lineHitsArea(area, at(start), at(end)));
}

function lineHitsArea(area: Area, start: Point, end: Point) {
  if (areaContains(area, start) || areaContains(area, end)) return true;
  const { shape } = area;
  if (shape.kind === "ellipse") {
    if (!(shape.rx > 0 && shape.ry > 0)) return false;
    const x = (start.x - shape.x) / shape.rx;
    const y = (start.y - shape.y) / shape.ry;
    const dx = (end.x - start.x) / shape.rx;
    const dy = (end.y - start.y) / shape.ry;
    const length = dx * dx + dy * dy;
    if (!length) return false;
    const t = Math.min(1, Math.max(0, -(x * dx + y * dy) / length));
    return areaContains(area, {
      x: start.x + t * (end.x - start.x),
      y: start.y + t * (end.y - start.y),
    });
  }
  let first = 0;
  let last = 1;
  for (const [origin, delta, center, radius] of [
    [start.x, end.x - start.x, shape.x, shape.width / 2],
    [start.y, end.y - start.y, shape.y, shape.height / 2],
  ] as const) {
    if (!delta) {
      if (Math.abs(origin - center) > radius) return false;
      continue;
    }
    const a = (center - radius - origin) / delta;
    const b = (center + radius - origin) / delta;
    first = Math.max(first, Math.min(a, b));
    last = Math.min(last, Math.max(a, b));
    if (first > last) return false;
  }
  const t = (first + last) / 2;
  return areaContains(area, {
    x: start.x + t * (end.x - start.x),
    y: start.y + t * (end.y - start.y),
  });
}

export function geometryContains(
  region: SemanticGeometry,
  candidate: SemanticGeometry,
): boolean | undefined {
  if (candidate.kind === "point") return containsPoint(region, candidate.point);
  if (region.kind !== "polygon" && region.kind !== "area") return false;
  const boundaryCandidate = outline(candidate);
  if (!boundaryCandidate) return;
  const { points, edges } = boundaryCandidate;
  // Native Areas are convex; a concave polygon can exclude a middle portion
  // even when both endpoints of an edge are inside.
  if (region.kind === "area") {
    let boundary = region;
    if (candidate.kind === "area" && candidate.area.edge === "exclusive") {
      boundary = { ...region, area: { ...region.area, edge: "inclusive" } };
    }
    return points.every((point) => containsPoint(boundary, point));
  }
  if (!points.every((point) => containsPoint(region, point))) return false;
  const boundary = lines(region.points, true);
  return edges.every(([a, b]) => {
    const cuts = [0, 1];
    for (const [c, d] of boundary) {
      const sideA = cross(c, d, a);
      const sideB = cross(c, d, b);
      if (sideA === sideB) {
        if (sideA !== 0) continue;
        const span = distance(a, b);
        if (!span) continue;
        for (const end of [c, d]) {
          const fraction =
            ((end.x - a.x) / span) * ((b.x - a.x) / span) +
            ((end.y - a.y) / span) * ((b.y - a.y) / span);
          if (fraction > 0 && fraction < 1) cuts.push(fraction);
        }
        continue;
      }
      const fraction = sideA / (sideA - sideB);
      if (fraction > 0 && fraction < 1) cuts.push(fraction);
    }
    cuts.sort((l, r) => l - r);
    return cuts.slice(1).every((end, i) => {
      const t = (cuts[i]! + end) / 2;
      return containsPoint(region, { x: (1 - t) * a.x + t * b.x, y: (1 - t) * a.y + t * b.y });
    });
  });
}
