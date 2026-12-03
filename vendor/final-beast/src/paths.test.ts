import { expect, test } from "bun:test";
import { Container } from "pixi.js";
import { Attachments, type Anchor } from "./attachment";
import { PathRejected, polyline, type PathPoint, type PathSpec } from "./path-geometry";
import { Paths, type LivePath, type LivePathAnchor, type PathPlacement } from "./paths";

const zero = { x: 0, y: 0 };
const near = (actual: PathPoint, x: number, y: number) => {
  expect(actual.x).toBeCloseTo(x, 7);
  expect(actual.y).toBeCloseTo(y, 7);
};
const anchorAt = (node: Container, scope: Container = node): Anchor => ({
  node,
  scope,
  point: zero,
});

function setup() {
  const root = new Container();
  let paths: Paths;
  const attachments = new Attachments(root, (node) => paths.isDerived(node));
  paths = new Paths(attachments);
  return { root, attachments, paths };
}

function create(paths: Paths, frame: Container, spec: PathSpec): LivePath {
  const result = paths.create(frame, spec);
  if (result instanceof PathRejected) throw result;
  return result;
}

function place(
  paths: Paths,
  path: LivePath,
  at: PathPlacement["at"],
  policy: PathPlacement["policy"] = "clamp",
): LivePathAnchor {
  const result = paths.anchor(path, { at, policy });
  if (result instanceof PathRejected) throw result;
  return result;
}

test("a proportional path anchor inherits frame transforms and drives attachments", () => {
  const { root, attachments, paths } = setup();
  const frame = root.addChild(new Container({ position: { x: 10, y: 20 } }));
  const path = create(paths, frame, polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  const anchor = place(paths, path, { kind: "proportion", value: 0.5 });
  near(anchor.node, 50, 0);
  const follower = root.addChild(new Container());
  expect(attachments.attach(anchorAt(follower), anchor)).toBeUndefined();
  near(follower.position, 60, 20);
  expect(attachments.transform(frame, { turn: Math.PI / 2 })).toBeUndefined();
  near(follower.position, 10, 70);
  expect(frame.rotation).toBeCloseTo(Math.PI / 2, 10);
  near(anchor.node, 50, 0);
});

test("editing curve geometry reflows anchors and attached compositions atomically", () => {
  const { root, attachments, paths } = setup();
  const frame = root.addChild(new Container());
  const spec: PathSpec = {
    start: { x: 0, y: 0 },
    segments: [
      {
        kind: "cubic",
        first: { x: 0, y: 100 },
        second: { x: 100, y: 100 },
        to: { x: 100, y: 0 },
      },
    ],
  };
  const path = create(paths, frame, spec);
  const anchor = place(paths, path, { kind: "proportion", value: 0.5 });
  const before = { x: anchor.node.x, y: anchor.node.y };
  const follower = root.addChild(new Container());
  expect(attachments.attach(anchorAt(follower), anchor)).toBeUndefined();
  near(follower.position, before.x, before.y);
  const control = paths.control(path, { kind: "first", segment: 0 });
  if (control instanceof PathRejected) throw control;
  near(control, 0, 100);
  const changed = {
    ...spec,
    segments: [
      {
        kind: "cubic" as const,
        first: { x: 0, y: 250 },
        second: { x: 100, y: 250 },
        to: { x: 100, y: 0 },
      },
    ],
  };
  expect(paths.edit([{ kind: "geometry", path, spec: changed }])).toBeUndefined();
  expect(anchor.node.y).toBeGreaterThan(before.y);
  near(follower.position, anchor.node.x, anchor.node.y);
  near(control, 0, 250);

  const transaction = paths.begin(control);
  if (!transaction || !("preview" in transaction)) throw Error("control transaction");
  expect(transaction.preview({ translate: { x: -20, y: 20 } })).toBeUndefined();
  near(control, -20, 270);
  expect(follower.position.y).toBeGreaterThan(before.y);
  transaction.restore();
  near(control, 0, 250);
  near(follower.position, anchor.node.x, anchor.node.y);
});

test("a shared junction rebuilds branching paths and their anchors together", () => {
  const { root, attachments, paths } = setup();
  const frame = root.addChild(new Container());
  const junction = paths.junction(frame, { x: 50, y: 0 });
  if (junction instanceof PathRejected) throw junction;
  const linked = paths.create(frame, polyline({ x: 0, y: 0 }, { x: 50, y: 0 }), { end: junction });
  if (linked instanceof PathRejected) throw linked;
  const linkedBranch = paths.create(frame, polyline({ x: 50, y: 0 }, { x: 100, y: 20 }), {
    start: junction,
  });
  if (linkedBranch instanceof PathRejected) throw linkedBranch;
  const trunkAnchor = place(paths, linked, { kind: "proportion", value: 0.5 });
  const branchAnchor = place(paths, linkedBranch, { kind: "proportion", value: 0.5 });
  const trunkFollower = root.addChild(new Container());
  const branchFollower = root.addChild(new Container());
  expect(attachments.attach(anchorAt(trunkFollower), trunkAnchor)).toBeUndefined();
  expect(attachments.attach(anchorAt(branchFollower), branchAnchor)).toBeUndefined();
  near(trunkAnchor.node, 25, 0);
  near(branchAnchor.node, 75, 10);
  near(trunkFollower.position, 25, 0);
  near(branchFollower.position, 75, 10);
  expect(paths.edit([{ kind: "junction", junction, position: { x: 70, y: 30 } }])).toBeUndefined();
  near(trunkAnchor.node, 35, 15);
  near(branchAnchor.node, 85, 25);
  near(trunkFollower.position, 35, 15);
  near(branchFollower.position, 85, 25);
  near(junction.node, 70, 30);
  const drag = paths.begin(junction.node);
  if (!drag || !("preview" in drag)) throw Error("junction transaction");
  expect(drag.preview({ translate: { x: 10, y: 0 } })).toBeUndefined();
  near(junction.node, 80, 30);
  near(trunkFollower.position, 40, 15);
  near(branchFollower.position, 90, 25);
  drag.restore();
  near(junction.node, 70, 30);
  near(trunkFollower.position, 35, 15);
  near(branchFollower.position, 85, 25);
});

test("a rigid two-point composition rejects an incompatible path edit", () => {
  const { root, attachments, paths } = setup();
  const frame = root.addChild(new Container());
  const length = 60;
  const path = create(paths, frame, polyline({ x: 0, y: 0 }, { x: length, y: 0 }));
  const first = place(paths, path, { kind: "proportion", value: 1 / 6 });
  const second = place(paths, path, { kind: "proportion", value: 5 / 6 });
  const composition = root.addChild(new Container());
  const left = composition.addChild(new Container({ position: { x: 0, y: 0 } }));
  const right = composition.addChild(new Container({ position: { x: 40, y: 0 } }));
  expect(attachments.attach(anchorAt(left, composition), first)).toBeUndefined();
  expect(attachments.attach(anchorAt(right, composition), second)).toBeUndefined();
  const before = { x: composition.x, y: composition.y };
  const anchorBefore = { x: second.node.x, y: second.node.y };
  const failure = paths.edit([
    {
      kind: "geometry",
      path,
      spec: polyline({ x: 0, y: 0 }, { x: 30, y: 0 }),
    },
  ]);
  expect(failure).toMatchObject({ reason: "conflict" });
  near(composition, before.x, before.y);
  near(second.node, anchorBefore.x, anchorBefore.y);
  const geometry = paths.geometry(path);
  if (!geometry) throw Error("geometry");
  const metric = geometry.in({ kind: "local" });
  if (metric instanceof PathRejected) throw metric;
  expect(metric.length).toBeCloseTo(60, 10);
});

test("PathPlacement policies reject, clamp and wrap without partial writes", () => {
  const { root, paths } = setup();
  const frame = root.addChild(new Container());
  const open = create(paths, frame, polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  const anchor = place(paths, open, { kind: "distance", value: 25 }, "reject");
  const before = { x: anchor.node.x, y: anchor.node.y };
  const failed = paths.edit([
    {
      kind: "placement",
      anchor,
      placement: { at: { kind: "distance", value: 120 }, policy: "reject" },
    },
  ]);
  expect(failed).toMatchObject({ reason: "range" });
  near(anchor.node, before.x, before.y);
  expect(
    paths.edit([
      {
        kind: "placement",
        anchor,
        placement: { at: { kind: "distance", value: Number.NaN }, policy: "clamp" },
      },
    ]),
  ).toMatchObject({ reason: "number" });
  near(anchor.node, before.x, before.y);
  expect(
    paths.edit([
      {
        kind: "placement",
        anchor,
        placement: { at: { kind: "distance", value: 120 }, policy: "clamp" },
      },
    ]),
  ).toBeUndefined();
  near(anchor.node, 100, 0);
  const closed = create(paths, frame, {
    start: { x: 0, y: 0 },
    segments: [
      { kind: "line", to: { x: 100, y: 0 } },
      { kind: "line", to: { x: 100, y: 100 } },
    ],
    closed: true,
  });
  const loop = place(paths, closed, { kind: "distance", value: 0 }, "wrap");
  const loopGeometry = paths.geometry(closed);
  if (!loopGeometry) throw Error("closed geometry");
  const loopMetric = loopGeometry.in({ kind: "local" });
  if (loopMetric instanceof PathRejected) throw loopMetric;
  expect(
    paths.edit([
      {
        kind: "placement",
        anchor: loop,
        placement: { at: { kind: "distance", value: loopMetric.length + 10 }, policy: "wrap" },
      },
    ]),
  ).toBeUndefined();
  near(loop.node, 10, 0);
  expect(
    paths.edit([
      {
        kind: "placement",
        anchor: loop,
        placement: { at: { kind: "proportion", value: 2 }, policy: "wrap" },
      },
    ]),
  ).toBeUndefined();
  near(loop.node, 0, 0);
});

test("a live path anchor solves together with alignment and distribution", () => {
  const { root, attachments, paths } = setup();
  const frame = root.addChild(new Container());
  const path = create(paths, frame, polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  const live = place(paths, path, { kind: "proportion", value: 0.5 });
  const a = root.addChild(new Container({ position: { x: 0, y: 10 } }));
  const b = root.addChild(new Container({ position: { x: 20, y: 10 } }));
  const c = root.addChild(new Container({ position: { x: 40, y: 10 } }));
  expect(
    attachments.linkDistribution({
      anchors: [anchorAt(a), anchorAt(b), anchorAt(c)],
      axis: { kind: "world", coordinate: "x" },
      spacing: { kind: "equal" },
      references: [0, 2],
    }),
  ).toBeUndefined();
  expect(
    attachments.linkAlignment(anchorAt(b), live, { kind: "world", coordinate: "x" }),
  ).toBeUndefined();
  expect(b.x).toBeCloseTo(live.node.x, 7);
  expect(a.x - 2 * b.x + c.x).toBeCloseTo(0, 7);
  const before = { a: a.x, b: b.x, c: c.x };
  expect(
    paths.edit([
      {
        kind: "geometry",
        path,
        spec: polyline({ x: 0, y: 0 }, { x: 140, y: 0 }),
      },
    ]),
  ).toBeUndefined();
  expect(b.x).toBeCloseTo(70, 7);
  expect(a.x - 2 * b.x + c.x).toBeCloseTo(0, 7);
  expect(a.x).not.toBeCloseTo(before.a, 7);
  expect(c.x).not.toBeCloseTo(before.c, 7);
});

test("world measurement follows an ancestor transform", () => {
  const { root, paths } = setup();
  const frame = root.addChild(
    new Container({
      position: { x: 10, y: 20 },
      rotation: Math.PI / 2,
      scale: { x: 2, y: 1 },
    }),
  );
  const path = create(paths, frame, polyline({ x: 0, y: 0 }, { x: 100, y: 0 }));
  const local = paths.measure(path, "local");
  const world = paths.measure(path, "world");
  if (local instanceof PathRejected || world instanceof PathRejected) throw Error("measure");
  expect(local.length).toBeCloseTo(100, 10);
  expect(world.length).toBeCloseTo(200, 10);
  const sample = world.sample({ kind: "distance", value: 100 }, "reject");
  if (sample instanceof PathRejected) throw sample;
  near(sample.position, 10, 120);
  near(sample.tangent, 0, 1);
});
