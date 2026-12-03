import { expect, test } from "bun:test";
import { Result } from "effect";
import { coverageSurface, rectContour, seamedSurface, sharedShadow } from "./connected-surface";
import { gridOccupancy } from "./grid-occupancy";
import { rectangleCoverage, type Face } from "./rect-coverage";

const cell = (column: number, row: number) => ({ column, row });
const face = (x: number, y: number, width: number, height: number): Face => ({
  x,
  y,
  width,
  height,
});
const point = (x: number, y: number) => ({ x, y });
const success = <A, E>(result: Result.Result<A, E>): A => {
  if (Result.isFailure(result)) throw result.failure;
  return result.success;
};

test("occupancy is explicit, multi-cell, and four-neighbour; overlap is rejected without touching the first map", () => {
  const assigned = [
    { owner: "wide", cells: [cell(0, 0), cell(1, 0)] },
    { owner: "below", cells: [cell(1, 1)] },
    { owner: "diagonal", cells: [cell(2, 2)] },
  ];
  const occupancy = success(gridOccupancy(assigned));
  expect(occupancy.components.map((group) => group.length)).toEqual([3, 1]);
  expect(occupancy.ownerAt(cell(1, 0))).toBe("wide");
  expect(occupancy.ownerAt(cell(0, 1))).toBeUndefined();
  expect(gridOccupancy([...assigned, { owner: "conflict", cells: [cell(1, 1)] }])).toMatchObject({
    _tag: "Failure",
    failure: { reason: "occupied", cell: cell(1, 1) },
  });
  expect(gridOccupancy([{ owner: 0, cells: [cell(1.1, 1)] }])).toMatchObject({
    _tag: "Failure",
    failure: { reason: "coordinate" },
  });
  expect(occupancy.ownerAt(cell(1, 1))).toBe("below");
});

test("flush faces lose their internal stroke; separated and corner-only faces remain distinct", () => {
  const flush = [face(0, 0, 24, 12), face(24, 0, 24, 12)];
  const union = success(rectangleCoverage(flush));
  expect(union).toEqual([
    {
      outside: [point(0, 0), point(48, 0), point(48, 12), point(0, 12)],
      holes: [],
    },
  ]);
  const treatment = { outline: { width: 2, color: 0xdddddd } };
  const seamless = coverageSurface(union, treatment);
  const seamed = seamedSurface(flush.map((entry) => ({ contour: rectContour(entry), treatment })));
  expect(seamless.containsPoint(point(24, 6))).toBe(false);
  expect(seamless.containsPoint(point(24, 0))).toBe(true);
  expect(seamed.children).toHaveLength(2);
  const gaps = success(
    rectangleCoverage([face(0, 0, 10, 10), face(11, 0, 9, 10), face(20, 10, 4, 5)]),
  );
  expect(gaps).toHaveLength(3);
  const fill = coverageSurface(gaps, { fill: 0xffffff });
  expect(fill.containsPoint(point(10.5, 5))).toBe(false);
  expect(fill.containsPoint(point(12, 5))).toBe(true);
});

test("partial contact and overlap use the actual contour rather than cell edges or a bounding box", () => {
  const coverage = success(
    rectangleCoverage([face(0, 0, 20, 10), face(20, 5, 20, 10), face(28, 13, 21, 9)]),
  );
  expect(coverage).toHaveLength(1);
  expect(coverage[0]?.outside).toContainEqual(point(20, 5));
  expect(coverage[0]?.outside).toContainEqual(point(28, 15));
  const fill = coverageSurface(coverage, { fill: 0xaabbcc });
  expect(fill.containsPoint(point(20, 7))).toBe(true);
  expect(fill.containsPoint(point(33, 14))).toBe(true);
  expect(fill.containsPoint(point(27, 20))).toBe(false);
  expect(fill.containsPoint(point(22, 2))).toBe(false);
});

test("a seamless ring has a cutout and shared shadows translate that same silhouette", () => {
  const frames = [
    face(0, 0, 30, 10),
    face(0, 10, 10, 20),
    face(20, 10, 10, 20),
    face(0, 30, 30, 10),
  ];
  const coverage = success(rectangleCoverage(frames));
  expect(coverage).toHaveLength(1);
  expect(coverage[0]?.holes).toHaveLength(1);
  const graphic = coverageSurface(coverage, { fill: 0xffffff });
  expect(graphic.containsPoint(point(15, 20))).toBe(false);
  expect(graphic.containsPoint(point(5, 20))).toBe(true);

  const shadow = { offset: point(5, 7), fill: { color: 0x121416, alpha: 0.5 } };
  const connected = sharedShadow(coverage, shadow);
  const separate = seamedSurface(
    frames.map((entry) => ({ contour: rectContour(entry), treatment: { fill: 0x123456 } })),
    shadow,
  );
  expect(connected.position).toMatchObject(shadow.offset);
  expect(connected.containsPoint(point(15, 20))).toBe(false);
  expect(separate.children).toHaveLength(8);
  expect(separate.children[4]?.position).toMatchObject(shadow.offset);
  expect(separate.children[5]?.position).toMatchObject(point(0, 0));
});

test("lattice corner cases conserve actual covered area, including holes and islands", () => {
  const area = (ring: readonly { x: number; y: number }[]) =>
    ring.reduce((total, a, index) => {
      const b = ring[(index + 1) % ring.length]!;
      return total + (a.x * b.y - b.x * a.y) / 2;
    }, 0);
  for (let bits = 1; bits < 512; bits++) {
    const faces = Array.from({ length: 9 }, (_, i) => i)
      .filter((i) => bits & (1 << i))
      .map((i) => face((i % 3) * 3, Math.floor(i / 3) * 2, 3, 2));
    const regions = success(rectangleCoverage(faces));
    const measured = regions.reduce(
      (total, { outside, holes }) =>
        total + area(outside) + holes.reduce((total, hole) => total + area(hole), 0),
      0,
    );
    expect(measured).toBe(faces.length * 6);
  }
});
