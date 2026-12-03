import { expect, test } from "bun:test";
import { Container } from "pixi.js";
import { Attachments, type Anchor } from "./attachment";

const xy = (x: number, y: number) => ({ x, y });
const origin = xy(0, 0);
const place = (parent: Container, x = 0, y = 0) =>
  parent.addChild(new Container({ position: xy(x, y) }));
const anchor = (scope: Container, point = origin): Anchor => ({ scope, node: scope, point });
const worldX = { kind: "world", coordinate: "x" } as const;
const worldY = { kind: "world", coordinate: "y" } as const;

function at(actual: { x: number; y: number }, x: number, y: number) {
  expect(actual.x).toBeCloseTo(x, 7);
  expect(actual.y).toBeCloseTo(y, 7);
}

test("one-time alignment is a positional edit, not a stored relation", () => {
  const root = new Container();
  const moving = place(root, 20, 30);
  const reference = place(root, 50, 80);
  const follower = place(root, 90, 80);
  const relations = new Attachments(root);
  expect(relations.attach(anchor(follower), anchor(moving, xy(18, 9)))).toBeUndefined();
  expect(relations.alignOnce(anchor(moving), anchor(reference), worldX)).toBeUndefined();
  expect(relations.count).toBe(1);
  at(moving.position, 50, 30);
  at(reference.position, 50, 80);
  at(follower.position, 68, 39);
  expect(relations.transform(reference, { translate: xy(-8, 20) })).toBeUndefined();
  at(moving.position, 50, 30);
  at(reference.position, 42, 100);
});

test("either endpoint drives only the constrained coordinate through an attachment chain", () => {
  const root = new Container();
  const moving = place(root, 20, 30);
  const reference = place(root, 50, 80);
  const follower = place(root);
  const relations = new Attachments(root);
  expect(relations.attach(anchor(follower), anchor(moving, xy(18, 9)))).toBeUndefined();
  expect(relations.linkAlignment(anchor(moving), anchor(reference), worldX)).toBeUndefined();
  expect(relations.transform(reference, { translate: xy(12, 10) })).toBeUndefined();
  at(moving.position, 62, 30);
  at(follower.position, 80, 39);
  expect(relations.transform(follower, { translate: xy(-7, 11) })).toBeUndefined();
  at(moving.position, 55, 41);
  at(follower.position, 73, 50);
  at(reference.position, 55, 90);
});

test("rotated non-uniform frame and World rows solve together, not one after the other", () => {
  const root = new Container();
  const frame = place(root, 7, 11);
  frame.rotation = Math.PI / 4;
  frame.scale.set(2, 0.5);
  const left = place(root);
  const frameChild = place(frame);
  const carrier = place(root);
  const relations = new Attachments(root);
  const localX = { kind: "local", coordinate: "x", frame } as const;
  expect(relations.linkAlignment(anchor(carrier), anchor(left), worldX)).toBeUndefined();
  expect(relations.linkAlignment(anchor(frameChild), anchor(carrier), worldY)).toBeUndefined();
  expect(relations.linkAlignment(anchor(frameChild), anchor(left), localX)).toBeUndefined();
  at(relations.point(anchor(frameChild)), 7 / 3, -7 / 3);
  expect(relations.transform(left, { translate: xy(20, 40) })).toBeUndefined();
  at(relations.point(anchor(left)), 20, 40);
  // World X equality pins the carrier X. Local X equality gives child.x + child.y = 60.
  // Child and carrier share Y. Minimize dx² + 2*dy² with dx + dy = 60.
  const a = relations.point(anchor(frameChild));
  const c = relations.point(anchor(carrier));
  at(a, 127 / 3, 53 / 3);
  at(c, 20, 53 / 3);
  const local = frame.toLocal(origin, frameChild);
  expect(local.x).toBeCloseTo(frame.toLocal(origin, left).x);
  expect(frame.scale.x).toBe(2);
  expect(frame.scale.y).toBe(0.5);
});

test("a live local frame is re-evaluated when turned even if the endpoints have different parents", () => {
  const root = new Container();
  const mount = place(root);
  const frame = place(mount);
  const lhs = place(root, 0, 30);
  const otherParent = place(root, 50, -20);
  const rhs = place(otherParent, -50, 0);
  const relations = new Attachments(root);
  const localX = { kind: "local", coordinate: "x", frame } as const;
  expect(relations.linkAlignment(anchor(lhs), anchor(rhs), localX)).toBeUndefined();
  expect(relations.transform(mount, { turn: Math.PI / 2 })).toBeUndefined();
  at(relations.point(anchor(lhs)), 0, 5);
  at(relations.point(anchor(rhs)), 0, 5);
  expect(relations.transform(mount, { translate: xy(100, -36) })).toBeUndefined();
  at(relations.point(anchor(lhs)), 0, 5);
  at(relations.point(anchor(rhs)), 0, 5);
  expect(relations.transform(rhs, { translate: xy(40, 13) })).toBeUndefined();
  at(relations.point(anchor(lhs)), 0, 18);
  at(relations.point(anchor(rhs)), 40, 18);
});

test("a child keeps inherited motion along the unconstrained coordinate", () => {
  const root = new Container();
  const parent = place(root);
  const child = place(parent, 15, 3);
  const outside = place(root, 15, 60);
  const driver = place(root);
  const relations = new Attachments(root);
  expect(relations.linkAlignment(anchor(child), anchor(outside), worldX)).toBeUndefined();
  expect(relations.attach(anchor(driver), anchor(parent))).toBeUndefined();
  expect(relations.transform(driver, { translate: xy(20, 15) })).toBeUndefined();
  at(parent.position, 20, 15);
  expect(child.position.x).toBe(15);
  expect(child.position.y).toBe(3);
  at(outside.position, 35, 60);
});

test("an alignment pin and a two-coordinate attachment reject incompatible edits atomically", () => {
  const root = new Container();
  const a = place(root);
  const b = place(root, 30, 25);
  const relations = new Attachments(root);
  expect(relations.attach(anchor(b), anchor(a, xy(30, 0)))).toBeUndefined();
  expect(relations.linkAlignment(anchor(b), anchor(a), worldY)).toBeUndefined();
  expect(relations.transform(a, { turn: Math.PI / 4 })).toMatchObject({ reason: "conflict" });
  expect(relations.alignOnce(anchor(b), anchor(a), worldX)).toMatchObject({ reason: "conflict" });
  expect(relations.linkAlignment(anchor(b), anchor(a), worldX)).toMatchObject({
    reason: "conflict",
  });
  expect(relations.count).toBe(2);
  at(a.position, 0, 0);
  at(b.position, 30, 0);
  expect(a.rotation).toBe(0);

  const transaction = relations.begin(a);
  if (!("preview" in transaction)) throw transaction;
  expect(transaction.preview({ translate: xy(7, 4) })).toBeUndefined();
  at(b.position, 37, 4);
  expect(transaction.preview({ turn: Math.PI / 4 })).toMatchObject({ reason: "conflict" });
  at(b.position, 37, 4);
  transaction.restore();
  at(b.position, 30, 0);
});

test("degenerate and removed alignment frames cannot leak constraints", () => {
  const root = new Container();
  const frame = place(root);
  const a = place(root);
  const b = place(root, 4, 7);
  const relation = new Attachments(root);
  const localX = { kind: "local", coordinate: "x", frame } as const;
  frame.scale.x = 0;
  expect(relation.linkAlignment(anchor(b), anchor(a), localX)).toMatchObject({ reason: "number" });
  expect(relation.count).toBe(0);
  at(b.position, 4, 7);
  frame.scale.x = 1;
  expect(relation.linkAlignment(anchor(b), anchor(a), localX)).toBeUndefined();
  expect(relation.count).toBe(1);
  relation.forget(frame);
  root.removeChild(frame);
  expect(relation.count).toBe(0);
  expect(relation.transform(a, { translate: xy(19, 0) })).toBeUndefined();
  at(b.position, 0, 7);
});
