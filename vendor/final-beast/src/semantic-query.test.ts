import { expect, test } from "bun:test";
import { areaId, nodeId, relationshipId, worldId } from "./contracts";
import {
  compileSemanticQuery,
  resolveSemanticTarget,
  SemanticQueryRejected,
  semanticTargetKey,
  subscribeSemanticQuery,
  type SemanticTarget,
  type SemanticView,
  type SemanticWorldView,
} from "./semantic-query";
import { selectionId } from "./selection";
import { identityAffine, transformAt, zero } from "./spatial-affine";

const here = worldId("press");
const there = worldId("counterweight");
const frame = nodeId("frame");
const block = nodeId("block");
const wheel = nodeId("wheel");
const bead = nodeId("bead");
const pinned = relationshipId("attachment-1");
const aligned = relationshipId("alignment-2");
const hot = areaId("heat");
const chosen = selectionId("chosen");
const at = (x: number, y = 0) => ({ x, y });
const matrix = (x: number, y = 0) => ({ ...identityAffine, tx: x, ty: y });
const node = (id: typeof frame, world = here) => ({ kind: "node" as const, world, id });
const path = { kind: "path", world: here, id: frame } as const;
const area = { kind: "area", world: here, id: hot } as const;
const anchor = { kind: "anchor", world: here, id: "registration" } as const;

function press(): SemanticWorldView {
  const endpoint = (id: typeof frame) => ({ node: id, scope: id, point: zero });
  return {
    document: {
      id: here,
      nodes: [
        { id: frame, parent: null, kind: "press", pose: transformAt(0, 0) },
        { id: block, parent: frame, kind: "type", pose: transformAt(2, 0) },
        { id: wheel, parent: block, kind: "type", pose: transformAt(8, 0) },
        { id: bead, parent: frame, kind: "path-anchor", pose: transformAt(5, 5) },
      ],
      edges: [
        { id: pinned, kind: "attachment", a: endpoint(frame), b: endpoint(block) },
        {
          id: aligned,
          kind: "alignment",
          a: endpoint(block),
          b: endpoint(wheel),
          axis: { kind: "world", coordinate: "x" },
        },
      ],
      anchors: [{ id: anchor.id, node: block, scope: frame, point: at(1) }],
      paths: [
        {
          frame,
          spec: { start: zero, segments: [{ kind: "quadratic", control: at(5, 10), to: at(10) }] },
          anchors: [{ id: bead, at: { kind: "proportion", value: 0.5 }, policy: "reject" }],
        },
      ],
      areas: [
        {
          id: hot,
          label: "heat",
          edge: "exclusive",
          intensity: 1,
          shape: { kind: "rect", x: 3, y: 0, width: 2, height: 2 },
        },
      ],
      selections: [{ id: chosen, members: [{ target: node(wheel) }, { target: anchor }] }],
    },
    poses: [
      { id: frame, matrix: matrix(0) },
      { id: block, matrix: matrix(2) },
      { id: wheel, matrix: matrix(10) },
      { id: bead, matrix: matrix(5, 5) },
    ],
    capabilities: (target) => {
      if (target.kind === "node" && target.id === block) return ["print"];
      return [];
    },
  };
}

function counterweight(x: number): SemanticWorldView {
  return {
    document: {
      id: there,
      nodes: [{ id: block, parent: null, kind: "type", pose: transformAt(x, 0) }],
      paths: [],
      edges: [],
      areas: [],
    },
    poses: [{ id: block, matrix: matrix(x) }],
  };
}

function compile(where: unknown, order?: unknown) {
  const source: Record<string, unknown> = { where };
  if (order) source.order = order;
  const query = compileSemanticQuery(source);
  if (query instanceof SemanticQueryRejected) throw query;
  return query;
}

test("tagged identities, hierarchy, capabilities, set order and relationship traversal share one read view", () => {
  const view = { worlds: [press(), counterweight(20)] };
  expect(resolveSemanticTarget(view, anchor)?.geometry).toEqual({ kind: "point", point: at(3) });
  expect(resolveSemanticTarget(view, { ...anchor, id: bead })?.geometry).toEqual({
    kind: "point",
    point: at(5, 5),
  });
  expect(resolveSemanticTarget(view, path)?.geometry?.kind).toBe("path");
  expect(resolveSemanticTarget(view, area)?.geometry?.kind).toBe("area");
  expect(semanticTargetKey(path)).not.toBe(semanticTargetKey(node(frame)));
  expect(compile({ kind: "type", name: "type" }).evaluate(view).members).toEqual([
    node(block),
    node(wheel),
    node(block, there),
  ]);
  expect(compile({ kind: "capability", name: "print" }).evaluate(view).members).toEqual([
    node(block),
  ]);
  expect(
    compile({ kind: "connected", reference: { target: node(frame) } }).evaluate(view).members,
  ).toEqual([node(block), node(wheel)]);
  expect(
    compile({
      kind: "connected",
      reference: { target: node(frame) },
      relationship: "attachment",
      returns: "relationship",
    }).evaluate(view).members,
  ).toEqual([{ kind: "relationship", world: here, id: pinned }]);
  const descendants = {
    kind: "hierarchy",
    reference: { target: node(frame) },
    relation: "descendant",
  };
  const selection = {
    kind: "selection",
    reference: { target: { kind: "selection", world: here, id: chosen } },
  };
  const graph = {
    kind: "intersection",
    terms: [
      { kind: "union", terms: [selection, descendants] },
      { kind: "target-kind", target: "node" },
    ],
  };
  expect(compile(graph).evaluate(view).members).toEqual([node(wheel), node(block), node(bead)]);
  expect(compile(graph, { kind: "authored" }).evaluate(view).members).toEqual([
    node(block),
    node(wheel),
    node(bead),
  ]);
  expect(
    compile({ kind: "exclude", from: selection, without: descendants }).evaluate(view).members,
  ).toEqual([anchor]);
});

test("spatial queries use explicit mapping, solved positions, and authored path and Area geometry", () => {
  const view: SemanticView = {
    worlds: [press(), counterweight(20)],
    mappings: [
      { world: here, matrix: identityAffine },
      { world: there, matrix: matrix(-17) },
    ],
  };
  const shape = (target: SemanticTarget) => ({ kind: "target", reference: { target } });
  expect(compile({ kind: "within", operand: shape(area) }).evaluate(view).members).toEqual([
    anchor,
    area,
    node(block, there),
  ]);
  expect(
    compile({ kind: "near", operand: { kind: "point", point: at(5, 5) }, distance: 1e-8 }).evaluate(
      view,
    ).members,
  ).toEqual([node(bead), path, { ...anchor, id: bead }]);
  const polygon = {
    kind: "polygon",
    world: here,
    points: [at(4, 4), at(6, 4), at(6, 6), at(4, 6)],
  };
  expect(compile({ kind: "intersects", operand: polygon }).evaluate(view).members).toEqual([
    node(bead),
    path,
    { ...anchor, id: bead },
  ]);
  const tangent = {
    kind: "polygon",
    world: here,
    points: [at(2, 1), at(4, 1), at(4, 2), at(2, 2)],
  };
  expect(
    compile({ kind: "intersects", operand: tangent }).evaluate(view).members,
  ).not.toContainEqual(area);
  expect(
    compile({ kind: "type", name: "type" }, { kind: "distance", operand: shape(anchor) }).evaluate(
      view,
    ).members,
  ).toEqual([node(block, there), node(block), node(wheel)]);
  expect(
    compile({ kind: "within", operand: shape(area) }).evaluate({ worlds: view.worlds }).issues,
  ).toEqual([
    { kind: "unmapped", world: here },
    { kind: "unmapped", world: there },
  ]);
  expect(
    compileSemanticQuery({
      where: {
        kind: "intersects",
        operand: { kind: "polygon", points: [at(0, 0), at(3, 3), at(0, 3), at(3, 0)] },
      },
    }),
  ).toBeInstanceOf(SemanticQueryRejected);
  expect(
    compileSemanticQuery({
      where: { kind: "near", operand: { kind: "point", point: zero }, distance: -1 },
    }),
  ).toBeInstanceOf(SemanticQueryRejected);
});

test("live subscriptions read a coherent publication once and cease delivery on dispose", () => {
  let snapshots = new Map([
    [here, press()],
    [there, counterweight(30)],
  ]);
  const observers = new Map<string, () => void>();
  const reader = {
    read: (world: string) => snapshots.get(worldId(world)),
    observe: (world: string, receive: () => void) => {
      observers.set(world, receive);
      return () => observers.delete(world);
    },
  };
  const query = compile({
    kind: "within",
    operand: { kind: "target", reference: { target: area } },
  });
  const scope = {
    worlds: [here, there],
    mappings: [
      { world: here, matrix: identityAffine },
      { world: there, matrix: identityAffine },
    ],
  };
  const deliveries: (readonly SemanticTarget[])[] = [];
  const added: (readonly SemanticTarget[])[] = [];
  const stop = subscribeSemanticQuery(reader, scope, query, ({ members }, change) => {
    deliveries.push(members);
    added.push(change.added);
    expect(change.sources.map(({ world }) => world)).toEqual([here, there]);
  });
  const nextPress = press();
  snapshots = new Map([
    [here, nextPress],
    [there, counterweight(3)],
  ]);
  observers.get(there)?.();
  observers.get(here)?.();
  expect(deliveries).toEqual([
    [anchor, area],
    [anchor, area, node(block, there)],
  ]);
  expect(added).toEqual([[anchor, area], [node(block, there)]]);
  stop();
  expect(observers.size).toBe(0);
  expect(Object.isFrozen(deliveries.at(-1))).toBe(true);
  expect(Object.isFrozen(deliveries.at(-1)?.[0])).toBe(true);
});

test("axis ordering uses its declared World or local frame and resolves exact ties by identity", () => {
  const shape = press();
  const view = { worlds: [shape] };
  const byWorld = compile(
    { kind: "type", name: "type" },
    { kind: "axis", coordinate: "x", space: { kind: "world", world: here } },
  );
  const byFrame = compile(
    { kind: "type", name: "type" },
    {
      kind: "axis",
      coordinate: "x",
      space: { kind: "local", frame: { target: node(wheel) } },
    },
  );
  const observed = byWorld.evaluate(view);
  expect(observed.issues).toEqual([]);
  expect(observed.members).toHaveLength(2);
  expect(byFrame.evaluate(view)).toEqual(observed);
});

test("a geometry budget failure is not reported as a conclusive nonintersection", () => {
  const base = press();
  const path = {
    frame: block,
    anchors: [],
    spec: {
      start: zero,
      segments: [
        {
          kind: "quadratic" as const,
          control: at(10_000_000, 50_000_000),
          to: at(20_000_000, 0),
        },
      ],
    },
  };
  const view = { worlds: [{ ...base, document: { ...base.document, paths: [path] } }] };
  const result = compile({
    kind: "intersects",
    operand: { kind: "polygon", world: here, points: [at(0, 0), at(4, 0), at(0, 4)] },
  }).evaluate(view);
  expect(result.issues).toContainEqual({
    kind: "indeterminate-geometry",
    operation: "intersects",
    target: { kind: "path", id: block, world: here },
    operand: "polygon",
  });
  const outside = compile({
    kind: "exclude",
    from: { kind: "target-kind", target: "path" },
    without: {
      kind: "intersects",
      operand: { kind: "polygon", world: here, points: [at(0, 0), at(4, 0), at(0, 4)] },
    },
  }).evaluate(view);
  expect(outside.members).toEqual([]);
  expect(outside.issues).toEqual(result.issues);
});

test("a failed observer registration releases the already acquired subscriptions", () => {
  const first = press();
  let live = 0;
  const receive = () => {
    throw new Error("No result before registration succeeds");
  };
  expect(() =>
    subscribeSemanticQuery(
      {
        read: (world) => {
          if (world === here) return first;
          return counterweight(2);
        },
        observe: (world, notify) => {
          if (world === there) throw new Error("registration failed");
          live++;
          notify();
          return () => {
            live--;
          };
        },
      },
      { worlds: [here, there] },
      compile({ kind: "all" }),
      receive,
    ),
  ).toThrow("registration failed");
  expect(live).toBe(0);
});
