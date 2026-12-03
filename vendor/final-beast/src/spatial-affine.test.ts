import { expect, test } from "bun:test";
import { Container } from "pixi.js";
import {
  appendAffine,
  applyAffine,
  invertAffine,
  localAffine,
  transformAt,
} from "./spatial-affine";

test("renderer-free affine math matches native transforms in a reflected nested hierarchy", () => {
  const frame = new Container();
  const child = frame.addChild(new Container());
  frame.position.set(53, -9);
  frame.rotation = 0.32;
  frame.scale.set(-1.7, 0.45);
  frame.origin.set(4, 10);
  child.position.set(-12, 17);
  child.rotation = -0.27;
  child.scale.set(2.1, 0.83);
  child.skew.set(0.18, -0.06);
  child.pivot.set(7, -3);
  const local = { x: 4, y: -6 };
  const matrix = appendAffine(localAffine(frame), localAffine(child));
  const point = applyAffine(matrix, local);
  const expected = child.toGlobal(local);
  expect(point.x).toBeCloseTo(expected.x, 11);
  expect(point.y).toBeCloseTo(expected.y, 11);
  const restored = applyAffine(invertAffine(matrix)!, point);
  expect(restored.x).toBeCloseTo(local.x, 11);
  expect(restored.y).toBeCloseTo(local.y, 11);
  frame.destroy({ children: true });
});

test("a large finite transform keeps a real inverse instead of collapsing to zero", () => {
  const huge = { a: 1e155, b: 0, c: 0, d: 1e155, tx: 0, ty: 0 };
  const inverse = invertAffine(huge);
  expect(inverse).toBeDefined();
  expect(inverse!.a).toBeGreaterThan(0);
  const restored = applyAffine(inverse!, applyAffine(huge, { x: 4, y: -6 }));
  expect(restored.x).toBeCloseTo(4, 6);
  expect(restored.y).toBeCloseTo(-6, 6);
  expect(invertAffine({ ...huge, a: 0, b: 0, c: 0, d: 0 })).toBeUndefined();
  expect(invertAffine({ ...huge, tx: Number.NaN })).toBeUndefined();
  const ordinary = localAffine({ ...transformAt(4, 5), rotation: 0.4, scale: { x: 2, y: 3 } });
  expect(invertAffine(ordinary)).toBeDefined();
});
