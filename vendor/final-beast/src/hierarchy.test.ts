import { expect, test } from "bun:test";
import { Effect, Scope } from "effect";
import { Container, Matrix } from "pixi.js";
import { SpatialWorld } from "./spatial-world";

const zero = { x: 0, y: 0 };

const run = <A, E>(body: (space: SpatialWorld, root: Container) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = new Container();
        yield* Effect.addFinalizer(() => Effect.sync(() => root.destroy({ children: true })));
        const space = new SpatialWorld(root, yield* Scope.fork(yield* Effect.scope));
        return yield* body(space, root);
      }),
    ),
  );

const worldMatrix = (root: Container, node: Container) => {
  const chain: Container[] = [];
  for (
    let current: Container | null = node;
    current && current !== root;
    current = current.parent
  ) {
    chain.unshift(current);
  }
  const matrix = new Matrix();
  for (const current of chain) {
    current.updateLocalTransform();
    matrix.append(current.localTransform);
  }
  return matrix;
};

const expectMatrix = (root: Container, node: Container, before: ReturnType<typeof worldMatrix>) => {
  const after = worldMatrix(root, node);
  for (const key of ["a", "b", "c", "d", "tx", "ty"] as const) {
    expect(after[key]).toBeCloseTo(before[key], 9);
  }
};

const point = (root: Container, node: Container, at = zero) => worldMatrix(root, node).apply(at);

const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.match(effect, {
    onFailure: (error) => error,
    onSuccess: () => undefined,
  });

const localPoses = (nodes: readonly Container[]) =>
  nodes.map((node) => ({
    x: node.x,
    y: node.y,
    rotation: node.rotation,
    sx: node.scale.x,
    sy: node.scale.y,
  }));

test("grouping and reparenting preserve the World pose through transformed containers", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const left = yield* space.mount(
        () =>
          new Container({
            position: { x: 34, y: -18 },
            rotation: 0.41,
            scale: { x: 1.25, y: 0.72 },
          }),
        root,
      );
      const pot = yield* space.mount(
        () =>
          new Container({
            position: { x: 12, y: 9 },
            rotation: -0.27,
            scale: { x: 0.82, y: 1.18 },
          }),
        left,
      );
      const before = worldMatrix(root, pot);
      const beforePoint = point(root, pot, { x: 11, y: -4 });

      const target = yield* space.mount(
        () =>
          new Container({
            position: { x: -60, y: 44 },
            rotation: 0.7,
            scale: { x: 0.55, y: 1.4 },
          }),
        root,
      );
      yield* space.reparent(pot, target);
      expect(pot.parent).toBe(target);
      expectMatrix(root, pot, before);
      const afterPoint = point(root, pot, { x: 11, y: -4 });
      expect(afterPoint.x).toBeCloseTo(beforePoint.x, 9);
      expect(afterPoint.y).toBeCloseTo(beforePoint.y, 9);

      const group = yield* space.group([pot], { parent: root, label: "neutral" });
      expect(group.children).toEqual([pot]);
      expect(group.position).toMatchObject(zero);
      expect(group.rotation).toBe(0);
      expectMatrix(root, pot, before);
    }),
  );
});

test("linked members move through outer groups, member edits and extraction", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const pots = yield* Effect.forEach([0, 1, 2], (index) =>
        space.mount(() => new Container({ position: { x: index * 46, y: 0 } }), root),
      );
      const anchors = pots.map((node) => ({ node, scope: node, point: zero }));
      yield* space.linkDistribution({
        anchors,
        axis: { kind: "world", coordinate: "x" },
        spacing: { kind: "equal" },
        references: [0, 2],
      });
      const residual = () =>
        point(root, anchors[0]!.node).x -
        2 * point(root, anchors[1]!.node).x +
        point(root, anchors[2]!.node).x;
      expect(Math.abs(residual())).toBeLessThan(1e-9);

      const row = yield* space.group(pots, { parent: root, label: "row" });
      const fourth = yield* space.mount(() => new Container({ position: { x: 20, y: 120 } }), root);
      const outer = yield* space.group([row, fourth], { parent: root, label: "outer" });

      const local = localPoses([row, fourth, ...pots]);
      yield* space.transform(outer, { translate: { x: 18, y: -7 }, turn: 0.13 });
      expect(outer.rotation).toBeCloseTo(0.13, 10);
      expect(localPoses([row, fourth, ...pots])).toEqual(local);
      expect(Math.abs(residual())).toBeLessThan(1e-9);

      // Edit one member without dissolving either group.
      yield* space.transform(pots[1]!, { translate: { x: 7, y: 3 } });
      expect(pots[1]!.parent).toBe(row);
      expect(row.parent).toBe(outer);
      expect(Math.abs(residual())).toBeLessThan(1e-9);

      const extracted = worldMatrix(root, pots[1]!);
      yield* space.extract(row, pots[1]!, outer);
      expect(pots[1]!.parent).toBe(outer);
      expectMatrix(root, pots[1]!, extracted);
      expect(Math.abs(residual())).toBeLessThan(1e-9);

      const outerPoses = new Map(
        [pots[0]!, pots[2]!, pots[1]!, fourth].map((node) => [node, worldMatrix(root, node)]),
      );
      yield* space.separate(outer, root);
      expect(outer.destroyed).toBe(true);
      expect(row.parent).toBe(root);
      for (const [node, before] of outerPoses) expectMatrix(root, node, before);
      expect(Math.abs(residual())).toBeLessThan(1e-9);
    }),
  );
});

test("a cancelled grab restores the member and its linked siblings", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const pots = yield* Effect.forEach([0, 1, 2], (index) =>
        space.mount(() => new Container({ position: { x: index * 40, y: 0 } }), root),
      );
      const anchors = pots.map((node) => ({ node, scope: node, point: zero }));
      yield* space.linkDistribution({
        anchors,
        axis: { kind: "world", coordinate: "x" },
        spacing: { kind: "equal" },
        references: [0, 2],
      });
      const row = yield* space.group(pots, { parent: root });
      const before = pots.map((node) => point(root, node));
      const transaction = space.begin(row);
      if (!transaction || !("preview" in transaction)) throw Error("missing transaction");
      expect(transaction.preview({ translate: { x: 35, y: 12 } })).toBeUndefined();
      expect(point(root, pots[0]!).x).not.toBeCloseTo(before[0]!.x, 6);
      transaction.restore();
      pots.forEach((node, index) => {
        expect(point(root, node).x).toBeCloseTo(before[index]!.x, 10);
        expect(point(root, node).y).toBeCloseTo(before[index]!.y, 10);
      });
    }),
  );
});

test("a rejected hierarchy change writes nothing and does not rebind a dependency", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const row = yield* space.mount(() => new Container(), root);
      const a = yield* space.mount(() => new Container({ position: { x: 10, y: 0 } }), row);
      const b = yield* space.mount(() => new Container({ position: { x: 60, y: 0 } }), row);
      const leaf = yield* space.mount(() => new Container(), row);
      yield* space.attach(
        { node: a, scope: row, point: zero },
        { node: leaf, scope: leaf, point: zero },
      );

      const attached = yield* failure(space.extract(row, a, root));
      expect(attached!.reason).toBe("relationship");
      expect(a.parent).toBe(row);
      expect(point(root, leaf)).toMatchObject(point(root, a));

      const foreign = new Container();
      expect((yield* failure(space.group([foreign], { parent: root })))!.reason).toBe("foreign");
      foreign.destroy();

      const frame = yield* space.mount(() => new Container(), root);
      const path = yield* space.path(frame, {
        start: { x: 0, y: 0 },
        segments: [{ kind: "line", to: { x: 40, y: 0 } }],
      });
      const derived = yield* space.pathAnchor(path, {
        at: { kind: "proportion", value: 0.5 },
        policy: "clamp",
      });
      expect((yield* failure(space.group([derived.node], { parent: root })))!.reason).toBe(
        "derived",
      );
      expect((yield* failure(space.separate(frame, root)))!.reason).toBe("relationship");

      const cycle = yield* space.group([row], { parent: root });
      expect((yield* failure(space.reparent(row, a)))!.reason).toBe("cycle");
      expect((yield* failure(space.group([b], { parent: b })))!.reason).toBe("cycle");
      b.scale.set(0, 1);
      expect((yield* failure(space.reparent(b, root)))!.reason).toBe("transform");
      b.scale.set(1, 1);

      expect(cycle.children).toEqual([row]);
      expect(row.parent).toBe(cycle);
      expect(a.parent).toBe(row);
    }),
  );
});

test("extracting an owned descendant re-homes its lifetime and releases exactly once", async () => {
  await run((space, root) => {
    const released = { outer: 0, row: 0, a: 0, b: 0 };
    return Effect.gen(function* () {
      const outer = yield* space.mount(
        () => new Container(),
        root,
        Effect.sync(() => {
          released.outer++;
        }),
      );
      const row = yield* space.mount(
        () => new Container(),
        outer,
        Effect.sync(() => {
          released.row++;
        }),
      );
      const a = yield* space.mount(
        () => new Container({ position: { x: 12, y: 4 } }),
        row,
        Effect.sync(() => {
          released.a++;
        }),
      );
      const b = yield* space.mount(
        () => new Container({ position: { x: 48, y: 4 } }),
        row,
        Effect.sync(() => {
          released.b++;
        }),
      );
      const pose = worldMatrix(root, a);
      yield* space.reparent(a, root);
      expectMatrix(root, a, pose);

      yield* space.remove(row);
      expect(row.destroyed).toBe(true);
      expect(b.destroyed).toBe(true);
      expect(a.destroyed).toBe(false);
      expect(released).toEqual({ outer: 0, row: 1, a: 0, b: 1 });

      yield* space.remove(a);
      expect(a.destroyed).toBe(true);
      expect(released).toEqual({ outer: 0, row: 1, a: 1, b: 1 });

      yield* space.remove(outer);
      expect(released).toEqual({ outer: 1, row: 1, a: 1, b: 1 });
    });
  });
});

test("moving an owned subtree keeps descendant lifetimes attached to it", async () => {
  await run((space, root) => {
    const released = { old: 0, destination: 0, parent: 0, child: 0 };
    return Effect.gen(function* () {
      const old = yield* space.mount(
        () => new Container(),
        root,
        Effect.sync(() => released.old++),
      );
      const destination = yield* space.mount(
        () => new Container(),
        root,
        Effect.sync(() => released.destination++),
      );
      const parent = yield* space.mount(
        () => new Container(),
        old,
        Effect.sync(() => released.parent++),
      );
      const child = yield* space.mount(
        () => new Container(),
        parent,
        Effect.sync(() => released.child++),
      );
      yield* space.reparent(parent, destination);

      yield* space.remove(old);
      expect(parent.destroyed).toBe(false);
      expect(child.destroyed).toBe(false);
      expect(released).toEqual({ old: 1, destination: 0, parent: 0, child: 0 });

      yield* space.remove(parent);
      expect(child.destroyed).toBe(true);
      expect(released).toEqual({ old: 1, destination: 0, parent: 1, child: 1 });

      yield* space.remove(destination);
      expect(released).toEqual({ old: 1, destination: 1, parent: 1, child: 1 });
    });
  });
});

test("hierarchy preflight rejects transforms it cannot reproduce or invert", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const node = yield* space.mount(() => new Container({ skew: { x: 0.000005, y: 0 } }), root);
      const target = yield* space.mount(() => new Container(), root);
      const skewed = yield* failure(space.reparent(node, target));
      expect((skewed as { reason?: string } | undefined)?.reason).toBe("transform");
      expect(node.parent).toBe(root);

      const nearSingular = yield* space.mount(
        () => new Container({ scale: { x: 1, y: 1e-13 } }),
        root,
      );
      const singular = yield* failure(space.reparent(node, nearSingular));
      expect((singular as { reason?: string } | undefined)?.reason).toBe("transform");
      expect(node.parent).toBe(root);
    }),
  );
});

test("registered semantic boundaries reject cross-boundary structure", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const left = yield* space.mount(() => new Container(), root);
      const right = yield* space.mount(() => new Container(), root);
      space.registerBoundary(left);
      space.registerBoundary(right);
      const a = yield* space.mount(() => new Container(), left);
      const b = yield* space.mount(() => new Container(), right);
      const attach = yield* failure(
        space.attach({ node: a, scope: a, point: zero }, { node: b, scope: b, point: zero }),
      );
      expect((attach as { reason?: string } | undefined)?.reason).toBe("scope");

      const move = yield* failure(space.reparent(a, right));
      expect((move as { reason?: string } | undefined)?.reason).toBe("domain");
      const group = yield* failure(space.group([a, b], { parent: root }));
      expect((group as { reason?: string } | undefined)?.reason).toBe("domain");
      const scene = yield* failure(space.reparent(left, right));
      expect((scene as { reason?: string } | undefined)?.reason).toBe("domain");

      expect(a.parent).toBe(left);
      expect(b.parent).toBe(right);
      expect(left.parent).toBe(root);
      expect(right.parent).toBe(root);
    }),
  );
});

test("read-only authored capture works outside Garden and ignores labels", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const frame = yield* space.mount(() => new Container({ label: "frame" }), root);
      const path = yield* space.path(frame, {
        start: { x: 0, y: 0 },
        segments: [{ kind: "line", to: { x: 120, y: 0 } }],
      });
      const anchor = yield* space.pathAnchor(path, {
        at: { kind: "proportion", value: 0.4 },
        policy: "clamp",
      });
      const group = yield* space.mount(() => new Container({ label: "group" }), root);
      const pot = yield* space.mount(() => new Container({ label: "pot" }), group);
      const lantern = yield* space.mount(() => new Container({ label: "lantern" }), root);
      yield* space.attach({ node: lantern, scope: lantern, point: zero }, anchor);
      const ids = new Map<Container, string>([
        [frame, "frame"],
        [anchor.node, "anchor"],
        [group, "group"],
        [pot, "pot"],
        [lantern, "lantern"],
      ]);
      const before = space.captureAuthored((node) => ids.get(node));
      expect("nodes" in before).toBe(true);
      if (!("nodes" in before)) return;
      expect(before.nodes.map((node) => node.id)).toEqual(
        expect.arrayContaining(["frame", "group", "pot", "lantern"]),
      );
      expect(before.nodes.map((node) => node.id)).not.toContain("anchor");
      expect(before.schemaVersion).toBe(1);
      expect(before.nodes.find((node) => node.id === "group")?.kind).toBe("container");
      expect(before.edges).toHaveLength(1);
      expect(before.paths[0]?.anchors[0]?.node).toBe("anchor");
      frame.label = "renamed-frame";
      group.label = "renamed-group";
      pot.label = "renamed-pot";
      expect(space.captureAuthored((node) => ids.get(node))).toEqual(before);
    }),
  );
});

test("authored capture rejects duplicate identities", async () => {
  await run((space, root) =>
    Effect.gen(function* () {
      const first = yield* space.mount(() => new Container(), root);
      const second = yield* space.mount(() => new Container(), root);
      const ids = new Map<Container, string>([
        [first, "same"],
        [second, "same"],
      ]);
      const capture = space.captureAuthored(
        (node) => ids.get(node),
        () => "container",
      );
      expect("reason" in capture ? capture.reason : undefined).toBe("duplicate");
    }),
  );
});
