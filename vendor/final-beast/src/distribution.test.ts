import { expect, test } from "bun:test";
import { Container } from "pixi.js";
import { Attachments, type Anchor } from "./attachment";

const xy = (x: number, y: number) => ({ x, y });
const origin = xy(0, 0);
const worldX = { kind: "world", coordinate: "x" } as const;
const worldY = { kind: "world", coordinate: "y" } as const;
const equal = { kind: "equal" } as const;
const place = (parent: Container, x = 0, y = 0) =>
  parent.addChild(new Container({ position: xy(x, y) }));
const at = (scope: Container, point = origin): Anchor => ({ scope, node: scope, point });
const near = (actual: { x: number; y: number }, x: number, y: number) => {
  expect(actual.x).toBeCloseTo(x, 7);
  expect(actual.y).toBeCloseTo(y, 7);
};

test("distribute once pins the exact references and does not affect later edits", () => {
  const root = new Container();
  const nodes = [
    place(root, 4, 13),
    place(root, 12, 30),
    place(root, 76, -4),
    place(root, 94, 9),
  ] as const;
  const relation = new Attachments(root);
  expect(
    relation.distributeOnce({
      anchors: nodes.map((node) => at(node)),
      axis: worldX,
      spacing: equal,
      references: [0, 3],
    }),
  ).toBeUndefined();
  [4, 34, 64, 94].forEach((x, i) => near(nodes[i]!.position, x, [13, 30, -4, 9][i]!));
  expect(relation.count).toBe(0);
  expect(relation.transform(nodes[3], { translate: xy(16, 2) })).toBeUndefined();
  near(nodes[2].position, 64, -4);
  near(nodes[3].position, 110, 11);
});

test("a flexible sequence passes through zero and reverses without changing its authored order", () => {
  const root = new Container();
  const a = place(root, 0, 5);
  const b = place(root, 30, 12);
  const c = place(root, 60, 19);
  const relation = new Attachments(root);
  expect(
    relation.linkDistribution({
      anchors: [at(a), at(b), at(c)],
      axis: worldX,
      spacing: equal,
      references: [0, 2],
    }),
  ).toBeUndefined();
  const drag = relation.begin(c);
  if (!("preview" in drag)) throw drag;
  expect(drag.preview({ translate: xy(-50, 0) })).toBeUndefined();
  near(a.position, 10, 5);
  near(b.position, 10, 12);
  near(c.position, 10, 19);
  expect(drag.preview({ translate: xy(-70, 0) })).toBeUndefined();
  near(a.position, 14, 5);
  near(b.position, 2, 12);
  near(c.position, -10, 19);
  drag.restore();
  near(c.position, 60, 19);
  expect(relation.transform(b, { translate: xy(9, -4) })).toBeUndefined();
  near(a.position, 9, 5);
  near(b.position, 39, 8);
  near(c.position, 69, 19);
});

test("fixed signed gaps, including zero, remain fixed from either endpoint", () => {
  const root = new Container();
  const a = place(root, 10, 10);
  const b = place(root, 30, 20);
  const c = place(root, 50, 30);
  const relation = new Attachments(root);
  const gaps = [0, -12];
  expect(
    relation.linkDistribution({
      anchors: [at(a), at(b), at(c)],
      axis: worldX,
      spacing: { kind: "fixed", gaps },
      references: [0],
    }),
  ).toBeUndefined();
  near(b.position, 10, 20);
  near(c.position, -2, 30);
  gaps[1] = 73; // The relationship owns a copy of the authored data.
  expect(relation.transform(c, { translate: xy(-17, 9) })).toBeUndefined();
  near(a.position, -7, 10);
  near(b.position, -7, 20);
  near(c.position, -19, 39);
  expect(relation.transform(a, { translate: xy(69, -2) })).toBeUndefined();
  near(b.position, 62, 20);
  near(c.position, 50, 39);
});

test("a local gap uses signed frame units under reflection, scaling and rotated ancestry", () => {
  const root = new Container();
  const parent = place(root, 19, 31);
  parent.rotation = Math.PI / 2;
  const frame = place(parent);
  frame.scale.set(-2, 3);
  const a = place(root, 7, 10);
  const b = place(root, 23, 28);
  const relation = new Attachments(root);
  const axis = { kind: "local", coordinate: "x", frame } as const;
  expect(
    relation.linkDistribution({
      anchors: [at(a), at(b)],
      axis,
      spacing: { kind: "fixed", gaps: 15 },
      references: [0],
    }),
  ).toBeUndefined();
  near(a.position, 7, 10);
  near(b.position, 23, -20);
  const drag = relation.begin(parent);
  if (!("preview" in drag)) throw drag;
  expect(drag.preview({ translate: xy(2, 5) })).toBeUndefined();
  expect(drag.preview({ turn: Math.PI / 2 })).toBeUndefined();
  near(a.position, 0, 10);
  near(b.position, 30, -20);
  drag.restore();
  expect(relation.transform(parent, { scale: 2 })).toBeUndefined();
  near(a.position, 7, 25);
  near(b.position, 23, -35);
  expect(relation.transform(parent, { turn: Math.PI / 2 })).toBeUndefined();
  near(a.position, -15, 25);
  near(b.position, 45, -35);
  expect(frame.toLocal(origin, b).x - frame.toLocal(origin, a).x).toBeCloseTo(15);
  relation.forget(parent);
  expect(relation.count).toBe(0);
});

test("one joint edit propagates through distribution, alignment and nested attachments", () => {
  const root = new Container();
  const parent = place(root, 20, 10);
  parent.rotation = Math.PI / 5;
  parent.scale.set(1.4, 0.35);
  const a = place(root);
  const b = place(parent);
  const c = place(root, 40, 20);
  const follower = place(root);
  const relation = new Attachments(root);
  expect(relation.linkAlignment(at(c), at(a), worldY)).toBeUndefined();
  expect(relation.attach(at(follower), at(b))).toBeUndefined();
  expect(
    relation.linkDistribution({
      anchors: [at(a), at(b), at(c)],
      axis: worldX,
      spacing: equal,
      references: [0, 2],
    }),
  ).toBeUndefined();
  expect(relation.transform(b, { translate: xy(12, 5) })).toBeUndefined();
  near(relation.point(at(a)), 12, 0);
  near(relation.point(at(b)), 32, 15);
  near(relation.point(at(c)), 52, 0);
  near(follower.position, 32, 15);
  near(parent.position, 20, 10);
  expect(parent.rotation).toBe(Math.PI / 5);
  expect(relation.transform(c, { translate: xy(5, 7) })).toBeUndefined();
  const positions = [a, b, c].map((node) => relation.point(at(node)));
  const [left, middle, right] = positions;
  expect(middle!.x - left!.x).toBeCloseTo(right!.x - middle!.x);
  expect(left!.y).toBeCloseTo(7);
  near(follower.position, middle!.x, middle!.y);
});

test("conflicts and malformed specifications do not change poses or relationships", () => {
  const root = new Container();
  const bar = place(root);
  const mid = place(root, 9, 18);
  const anchors = [at(bar), at(mid), at(bar, xy(40, 0))];
  const relation = new Attachments(root);
  const fixed = {
    anchors,
    axis: worldX,
    spacing: { kind: "fixed", gaps: 20 },
    references: [0, 2],
  } as const;
  expect(
    relation.linkDistribution({ ...fixed, spacing: { kind: "fixed", gaps: 19 } }),
  ).toMatchObject({ reason: "conflict" });
  expect(relation.linkDistribution({ ...fixed, references: [] })).toMatchObject({
    reason: "distribution",
  });
  expect(relation.linkDistribution({ ...fixed, references: [3] })).toMatchObject({
    reason: "distribution",
  });
  expect(
    relation.linkDistribution({ ...fixed, spacing: { kind: "fixed", gaps: [20] } }),
  ).toMatchObject({ reason: "distribution" });
  expect(
    relation.linkDistribution({ ...fixed, spacing: { kind: "fixed", gaps: Infinity } }),
  ).toMatchObject({ reason: "number" });
  near(mid.position, 9, 18);
  expect(relation.count).toBe(0);
  expect(relation.linkDistribution(fixed)).toBeUndefined();
  const drag = relation.begin(bar);
  if (!("preview" in drag)) throw drag;
  expect(drag.preview({ translate: xy(5, 3) })).toBeUndefined();
  expect(drag.preview({ turn: Math.PI / 4 })).toMatchObject({ reason: "conflict" });
  near(mid.position, 25, 18);
  drag.restore();
  expect(relation.transform(bar, { turn: Math.PI / 4 })).toMatchObject({ reason: "conflict" });
  expect(relation.transform(bar, { scale: 2 })).toMatchObject({ reason: "conflict" });
  expect(bar.rotation).toBe(0);
  expect(bar.scale.x).toBe(1);
  near(mid.position, 20, 18);
  expect(relation.count).toBe(1);
});
