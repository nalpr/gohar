import { Data, Result } from "effect";
import type { PointData } from "pixi.js";

export type Face = Readonly<{ x: number; y: number; width: number; height: number }>;
type Point = Readonly<PointData>;
type Ring = readonly Point[];
export type Region = Readonly<{ outside: Ring; holes: readonly Ring[] }>;
type Edge = { readonly from: Point; readonly to: Point; readonly direction: number; used: boolean };

export class CoverageRejected extends Data.TaggedError("CoverageRejected")<{
  readonly reason: "face" | "limit";
}> {}

const point = (x: number, y: number): Point => ({ x, y });
const key = ({ x, y }: Point) => `${x}:${y}`;
const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

function area(ring: Ring) {
  return ring.reduce((total, a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    return total + a.x * b.y - b.x * a.y;
  }, 0);
}

function surrounds(ring: Ring, p: Point) {
  let inside = false;
  for (let j = ring.length - 1, i = 0; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    if (a.x === b.x && a.y > p.y !== b.y > p.y && p.x < a.x) inside = !inside;
  }
  return inside;
}

function trace(start: Edge, outgoing: ReadonlyMap<string, Edge[]>): Ring {
  const vertices: Point[] = [];
  let edge = start;
  while (!edge.used) {
    edge.used = true;
    vertices.push(edge.from);
    if (same(edge.to, start.from)) break;
    const available = outgoing.get(key(edge.to)) ?? [];
    // Filled area is on the right. At a diagonal contact take the right
    // turn first, so two touching corners don't become a shared edge.
    const forward = edge.direction;
    const next = [1, 0, 3, 2]
      .map((turn) =>
        available.find(
          (candidate) => !candidate.used && candidate.direction === (forward + turn) % 4,
        ),
      )
      .find(Boolean);
    if (!next) throw new Error("Rectangle coverage has an open boundary");
    edge = next;
  }
  return vertices.filter((p, i) => {
    const previous = vertices[(i + vertices.length - 1) % vertices.length]!;
    const next = vertices[(i + 1) % vertices.length]!;
    return !((previous.x === p.x && p.x === next.x) || (previous.y === p.y && p.y === next.y));
  });
}

/** Exact at authored rectangle edges: no snapping and no dependence on grid occupancy. */
export function rectangleCoverage(
  faces: readonly Face[],
): Result.Result<readonly Region[], CoverageRejected> {
  if (faces.length > 256) return Result.fail(new CoverageRejected({ reason: "limit" }));
  if (!faces.length) return Result.succeed([]);
  if (
    faces.some(
      ({ x, y, width, height }) =>
        ![x, y, width, height, x + width, y + height].every(Number.isFinite) ||
        x + width <= x ||
        y + height <= y,
    )
  )
    return Result.fail(new CoverageRejected({ reason: "face" }));

  const xs = [...new Set(faces.flatMap((f) => [f.x, f.x + f.width]))].sort((a, b) => a - b);
  const ys = [...new Set(faces.flatMap((f) => [f.y, f.y + f.height]))].sort((a, b) => a - b);
  const width = xs.length - 1;
  const height = ys.length - 1;
  const used = new Uint8Array(width * height);
  for (const f of faces) {
    const left = xs.indexOf(f.x);
    const right = xs.indexOf(f.x + f.width);
    const bottom = ys.indexOf(f.y + f.height);
    for (let y = ys.indexOf(f.y); y < bottom; y++) {
      used.fill(1, y * width + left, y * width + right);
    }
  }
  const filled = (x: number, y: number) =>
    x >= 0 && x < width && y >= 0 && y < height && used[y * width + x] === 1;
  const edges: Edge[] = [];
  const outgoing = new Map<string, Edge[]>();
  const add = (from: Point, to: Point, direction: number) => {
    const entry = { from, to, direction, used: false };
    const id = key(from);
    if (!outgoing.has(id)) outgoing.set(id, []);
    outgoing.get(id)!.push(entry);
    edges.push(entry);
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      if (!filled(x, y - 1)) add(point(x, y), point(x + 1, y), 0);
      if (!filled(x + 1, y)) add(point(x + 1, y), point(x + 1, y + 1), 1);
      if (!filled(x, y + 1)) add(point(x + 1, y + 1), point(x, y + 1), 2);
      if (!filled(x - 1, y)) add(point(x, y + 1), point(x, y), 3);
    }
  }
  const solids: { outside: Ring; holes: Ring[]; area: number }[] = [];
  const holes: Ring[] = [];
  for (const edge of edges) {
    if (edge.used) continue;
    const ring = trace(edge, outgoing);
    const signed = area(ring);
    if (signed > 0) solids.push({ outside: ring, holes: [], area: signed });
    else holes.push(ring);
  }
  for (const hole of holes) {
    const a = hole[0]!;
    const b = hole[1]!;
    const dx = Math.sign(b.x - a.x);
    const dy = Math.sign(b.y - a.y);
    // Sample just left of the first edge, away from lattice vertices.
    const sample = point(a.x + dx * 0.5 + dy * 0.25, a.y + dy * 0.5 - dx * 0.25);
    let owner: (typeof solids)[number] | undefined;
    for (const solid of solids) {
      if ((!owner || solid.area < owner.area) && surrounds(solid.outside, sample)) owner = solid;
    }
    if (!owner) throw new Error("Rectangle coverage has an unowned hole");
    owner.holes.push(hole);
  }
  const coords = (ring: Ring) => ring.map(({ x, y }) => point(xs[x]!, ys[y]!));
  return Result.succeed(
    solids.map(({ outside, holes }) => ({ outside: coords(outside), holes: holes.map(coords) })),
  );
}
