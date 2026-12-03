import { expect, test } from "bun:test";
import {
  makePath,
  orthogonalPath,
  PathRejected,
  polyline,
  type PathGeometry,
  type PathPoint,
} from "./path-geometry";

const local = { kind: "local" } as const;
const near = (actual: PathPoint, x: number, y: number) => {
  expect(actual.x).toBeCloseTo(x, 8);
  expect(actual.y).toBeCloseTo(y, 8);
};

function metric(path: PathGeometry) {
  const value = path.in(local);
  if (value instanceof PathRejected) throw value;
  return value;
}

test("straight and orthogonal paths measure and sample every segment", () => {
  const straight = makePath(polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  if (straight instanceof PathRejected) throw straight;
  const line = metric(straight);
  expect(line.length).toBeCloseTo(100, 10);
  const quarter = line.sample({ kind: "distance", value: 25 }, "reject");
  if (quarter instanceof PathRejected) throw quarter;
  near(quarter.position, 25, 0);
  near(quarter.tangent, 1, 0);
  expect(quarter.proportion).toBeCloseTo(0.25, 10);

  const path = orthogonalPath(
    { x: 0, y: 0 },
    { x: 100, y: 0 },
    { x: 100, y: 50 },
    { x: 200, y: 50 },
  );
  if (path instanceof PathRejected) throw path;
  const corners = metric(path);
  expect(corners.length).toBeCloseTo(250, 10);
  for (const [distance, position, tangent] of [
    [50, { x: 50, y: 0 }, { x: 1, y: 0 }],
    [120, { x: 100, y: 20 }, { x: 0, y: 1 }],
    [220, { x: 170, y: 50 }, { x: 1, y: 0 }],
  ] as const) {
    const sample = corners.sample({ kind: "distance", value: distance }, "reject");
    if (sample instanceof PathRejected) throw sample;
    near(sample.position, position.x, position.y);
    near(sample.tangent, tangent.x, tangent.y);
  }
});

test("curves integrate arc length independently and expose a stable tangent", () => {
  const path = makePath({
    start: { x: 0, y: 0 },
    segments: [
      {
        kind: "cubic",
        first: { x: 0, y: 100 },
        second: { x: 100, y: 100 },
        to: { x: 100, y: 0 },
      },
    ],
  });
  if (path instanceof PathRejected) throw path;
  const curve = metric(path);
  const steps = 100_000;
  let reference = 0;
  let previous = { x: 0, y: 0 };
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const point = {
      x: 300 * u * t * t + 100 * t * t * t,
      y: 3 * u * u * t * 100 + 3 * u * t * t * 100,
    };
    reference += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
  }
  expect(curve.length).toBeCloseTo(reference, 5);
  const middle = curve.sample({ kind: "proportion", value: 0.5 }, "reject");
  if (middle instanceof PathRejected) throw middle;
  expect(Math.hypot(middle.tangent.x, middle.tangent.y)).toBeCloseTo(1, 12);
  expect(middle.tangent.y).toBeCloseTo(0, 8);
  const again = curve.sample({ kind: "distance", value: middle.distance }, "reject");
  if (again instanceof PathRejected) throw again;
  near(again.position, middle.position.x, middle.position.y);
});

test("mixed freeform segments remain one continuous measurement", () => {
  const path = makePath({
    start: { x: 0, y: 0 },
    segments: [
      { kind: "line", to: { x: 30, y: 0 } },
      { kind: "quadratic", control: { x: 65, y: 0 }, to: { x: 65, y: 35 } },
      { kind: "line", to: { x: 100, y: 35 } },
    ],
  });
  if (path instanceof PathRejected) throw path;
  const mixed = metric(path);
  const start = mixed.sample({ kind: "distance", value: 0 }, "reject");
  const end = mixed.sample({ kind: "distance", value: mixed.length }, "reject");
  if (start instanceof PathRejected || end instanceof PathRejected) throw Error("sample");
  near(start.position, 0, 0);
  near(end.position, 100, 35);
  expect(start.segment).toBe(0);
  expect(end.segment).toBe(2);
  expect(mixed.length).toBeGreaterThan(30 + 35 + Math.hypot(35, 35));
  expect(mixed.length).toBeLessThan(30 + 35 + 35 + 35);
});

test("closed paths wrap the seam and open paths reject a wrap policy", () => {
  const triangle = makePath({
    start: { x: 0, y: 0 },
    segments: [
      { kind: "line", to: { x: 30, y: 0 } },
      { kind: "line", to: { x: 0, y: 40 } },
    ],
    closed: true,
  });
  if (triangle instanceof PathRejected) throw triangle;
  const closed = metric(triangle);
  expect(closed.length).toBeCloseTo(30 + 50 + 40, 10);
  const seam = closed.sample({ kind: "distance", value: closed.length }, "wrap");
  const negative = closed.sample({ kind: "distance", value: -20 }, "wrap");
  if (seam instanceof PathRejected || negative instanceof PathRejected) throw Error("wrap");
  near(seam.position, 0, 0);
  near(negative.position, 0, 20);
  expect(seam.distance).toBeCloseTo(0, 10);
  const full = closed.sample({ kind: "proportion", value: 1 }, "wrap");
  if (full instanceof PathRejected) throw full;
  near(full.position, 0, 0);
  const clamped = closed.sample({ kind: "proportion", value: 2 }, "clamp");
  if (clamped instanceof PathRejected) throw clamped;
  near(clamped.position, 0, 0);

  const open = makePath(polyline({ x: 0, y: 0 }, { x: 10, y: 0 }));
  if (open instanceof PathRejected) throw open;
  expect(metric(open).sample({ kind: "distance", value: 1 }, "wrap")).toMatchObject({
    reason: "policy",
  });
  expect(metric(open).sample({ kind: "distance", value: 11 }, "reject")).toMatchObject({
    reason: "range",
  });
  const end = metric(open).sample({ kind: "distance", value: 11 }, "clamp");
  if (end instanceof PathRejected) throw end;
  near(end.position, 10, 0);
});

test("World sampling measures the transformed curve, not a local point", () => {
  const path = makePath(polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  if (path instanceof PathRejected) throw path;
  const world = path.in({
    kind: "world",
    transform: { a: 2, b: 0, c: 0, d: 1, tx: 10, ty: -5 },
  });
  if (world instanceof PathRejected) throw world;
  expect(world.length).toBeCloseTo(200, 10);
  const sampled = world.sample({ kind: "distance", value: 100 }, "reject");
  if (sampled instanceof PathRejected) throw sampled;
  near(sampled.position, 110, -5);
  expect(sampled.proportion).toBeCloseTo(0.5, 10);
  const quarter = world.sample({ kind: "distance", value: 25 }, "reject");
  if (quarter instanceof PathRejected) throw quarter;
  near(quarter.position, 35, -5);
  const localQuarter = metric(path).sample({ kind: "distance", value: 25 }, "reject");
  if (localQuarter instanceof PathRejected) throw localQuarter;
  near(localQuarter.position, 25, 0);
  const transformed = path.in({
    kind: "world",
    transform: { a: 0, b: 1, c: -1, d: 0, tx: 0, ty: 0 },
  });
  if (transformed instanceof PathRejected) throw transformed;
  const rotated = transformed.sample({ kind: "distance", value: 25 }, "reject");
  if (rotated instanceof PathRejected) throw rotated;
  near(rotated.position, 0, 25);
  near(rotated.tangent, 0, 1);
});

test("closest returns the nearest distance and rejects unusable geometry", () => {
  const path = makePath(polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  if (path instanceof PathRejected) throw path;
  const closest = metric(path).closest({ x: 25, y: 40 });
  if (closest instanceof PathRejected) throw closest;
  near(closest.position, 25, 0);
  expect(closest.distance).toBeCloseTo(25, 10);

  const curve = makePath({
    start: { x: 0, y: 0 },
    segments: [
      {
        kind: "quadratic",
        control: { x: 50, y: 100 },
        to: { x: 100, y: 0 },
      },
    ],
  });
  if (curve instanceof PathRejected) throw curve;
  const peak = metric(curve).closest({ x: 50, y: 100 });
  if (peak instanceof PathRejected) throw peak;
  expect(peak.position.x).toBeCloseTo(50, 2);
  expect(peak.position.y).toBeGreaterThan(45);

  expect(makePath(polyline({ x: 0, y: 0 }, { x: 0, y: 0 }))).toMatchObject({ reason: "geometry" });
  expect(orthogonalPath({ x: 0, y: 0 }, { x: 10, y: 10 })).toMatchObject({ reason: "geometry" });
  expect(makePath(polyline({ x: Number.NaN, y: 0 }, { x: 10, y: 0 }))).toMatchObject({
    reason: "number",
  });
  const line = makePath(polyline({ x: 0, y: 0 }, { x: 10, y: 0 }));
  if (line instanceof PathRejected) throw line;
  expect(
    line.in({ kind: "world", transform: { a: 0, b: 0, c: 0, d: 0, tx: 0, ty: 0 } }),
  ).toMatchObject({ reason: "transform" });
});
