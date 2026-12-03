import { expect, test } from "bun:test";
import { Container, Graphics, type PointData } from "pixi.js";
import { Attachments, type Anchor } from "./attachment";

const origin = { x: 0, y: 0 };
const point = (x: number, y: number) => ({ x, y });
const placed = (parent: Container, x = 0, y = 0) =>
  parent.addChild(new Container({ position: { x, y } }));
const at = (scope: Container, point = origin, node = scope): Anchor => ({ scope, point, node });

function near(actual: PointData, x: number, y: number) {
  expect(actual.x).toBeCloseTo(x, 7);
  expect(actual.y).toBeCloseTo(y, 7);
}

test("native local points align across separate transformed coordinate spaces, independent of the camera", () => {
  const camera = new Container({ position: point(140, 90), scale: 2.5 });
  const root = placed(camera);
  const left = placed(root, 25, 40);
  left.rotation = Math.PI / 2;
  left.scale.set(2, 3);
  const right = placed(root, 110, 150);
  right.rotation = -Math.PI / 2;
  right.scale.set(4, 2);
  const geometry = right.addChild(new Graphics().rect(-10, -10, 20, 20).fill(0xffffff));
  const relation = new Attachments(root);
  const reference = at(left, point(10, 0));
  const moving = at(right, point(10, 0), geometry);
  expect(relation.attach(moving, reference)).toBeUndefined();
  near(relation.point(reference), 25, 60);
  near(relation.point(moving), 25, 60);
  near(right.position, 25, 100);

  expect(relation.transform(left, { turn: Math.PI / 2, scale: 2 })).toBeUndefined();
  near(relation.point(reference), -15, 40);
  near(relation.point(moving), -15, 40);
  expect(right.rotation).toBe(-Math.PI / 2);
  near(right.scale, 4, 2);

  expect(relation.transform(right, { translate: point(5, 11) })).toBeUndefined();
  near(relation.point(reference), -10, 51);
  near(relation.point(moving), -10, 51);
  geometry.clear().rect(-10, -10, 20, 20).fill(0x002244).stroke({ width: 20, color: 0x99ff88 });
  camera.scale.set(0.35);
  camera.position.set(-900, 520);
  near(relation.point(moving), -10, 51);
});

test("a branch and an existing assembly move transitively using the same operation", () => {
  const root = new Container();
  const a = placed(root, 10, 20);
  const b = placed(root);
  const c = placed(root);
  const d = placed(root);
  const e = placed(root, 100, 50);
  const relation = new Attachments(root);
  expect(relation.attach(at(b), at(a, point(20, 0)))).toBeUndefined();
  expect(relation.attach(at(c), at(b, point(10, 10)))).toBeUndefined();
  expect(relation.attach(at(d), at(b, point(0, -15)))).toBeUndefined();
  expect(relation.attach(at(a), at(e))).toBeUndefined();
  expect(relation.transform(c, { translate: point(13, -8) })).toBeUndefined();
  near(a.position, 113, 42);
  near(c.position, 143, 52);
  near(d.position, 133, 27);
  near(e.position, 113, 42);
  expect(relation.count).toBe(4);
});

test("an ancestor correction carries its descendant without a second local write", () => {
  const root = new Container();
  const parent = placed(root, 75, 60);
  parent.rotation = Math.PI / 2;
  parent.scale.set(2, 3);
  const child = placed(parent, 20, 5);
  const driver = placed(root, 200, 100);
  const external = placed(root);
  const relation = new Attachments(root);
  expect(relation.attach(at(driver), at(parent))).toBeUndefined();
  expect(relation.attach(at(external), at(child))).toBeUndefined();
  near(external.position, 60, 100);
  expect(relation.transform(driver, { translate: point(24, -13) })).toBeUndefined();
  near(parent.position, 99, 47);
  near(child.position, 20, 5);
  near(external.position, 84, 87);
});

test("an expressly designated descendant can counter-translate so a reference remains stationary", () => {
  const root = new Container();
  const parent = placed(root);
  const child = placed(parent, 25, 0);
  const relation = new Attachments(root);
  expect(relation.attach(at(parent), at(child))).toBeUndefined();
  near(parent.position, 25, 0);
  near(child.position, 0, 0);
  near(relation.point(at(child)), 25, 0);
});

test("a child driver holds its requested World result when propagation moves its parent", () => {
  const root = new Container();
  const parent = placed(root);
  const driver = placed(parent, 10, 0);
  const relation = new Attachments(root);
  expect(relation.attach(at(driver), at(parent, point(10, 0)))).toBeUndefined();
  expect(relation.transform(driver, { translate: point(10, 0) })).toBeUndefined();
  near(parent.position, 10, 0);
  near(driver.position, 10, 0);
  near(relation.point(at(driver)), 20, 0);
});

test("consistent cycles close and either direction can drive; a mismatched span is atomic", () => {
  const root = new Container();
  const a = placed(root, 10, 5);
  const b = placed(root);
  const c = placed(root);
  const relation = new Attachments(root);
  expect(relation.attach(at(b), at(a, point(60, 0)))).toBeUndefined();
  expect(relation.attach(at(c), at(b, point(0, 40)))).toBeUndefined();
  expect(relation.attach(at(a), at(c, point(-60, -40)))).toBeUndefined();
  expect(relation.transform(b, { translate: point(-12, 9) })).toBeUndefined();
  near(a.position, -2, 14);
  near(b.position, 58, 14);
  near(c.position, 58, 54);
  expect(relation.transform(a, { scale: 1.5 })?.reason).toBe("conflict");
  expect(relation.transform(c, { turn: Math.PI / 2 })?.reason).toBe("conflict");
  expect(relation.attach(at(a), at(c, point(-60.0001, -40)))?.reason).toBe("conflict");
  near(a.scale, 1, 1);
  near(a.position, -2, 14);
  near(c.position, 58, 54);
  expect(c.rotation).toBe(0);
  expect(relation.count).toBe(3);
});

test("a gesture evaluates absolute deltas against its original poses and can restore them", () => {
  const root = new Container();
  const a = placed(root, 10, 20);
  const b = placed(root);
  const relation = new Attachments(root);
  expect(relation.attach(at(b), at(a, point(8, -4)))).toBeUndefined();
  const transaction = relation.begin(a);
  if (!("preview" in transaction)) throw transaction;
  expect(transaction.preview({ translate: point(5, 7) })).toBeUndefined();
  expect(transaction.preview({ translate: point(13, 9) })).toBeUndefined();
  near(b.position, 31, 25);
  transaction.restore();
  near(a.position, 10, 20);
  near(b.position, 18, 16);
});

test("a singular parent rejects a correction and does not add an edge", () => {
  const root = new Container();
  const parent = placed(root);
  parent.scale.x = 0;
  const a = placed(parent);
  const b = placed(root, 20, 40);
  const relation = new Attachments(root);
  expect(relation.attach(at(a), at(b))?.reason).toBe("number");
  expect(relation.count).toBe(0);
  near(a.position, 0, 0);
});
