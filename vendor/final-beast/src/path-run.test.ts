import { worldId, nodeId, definitionVersion, definitionId, instanceId } from "./contracts";
import { expect, test } from "bun:test";
import { spanDocument } from "./span-fixture";
import { makePath, PathRejected } from "./path-geometry";
import { compilePathRun, type PathRunDefinition } from "./path-run";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { WorldRejected, type WorldPath } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}
function length(spec: WorldPath["spec"]) {
  const path = makePath(spec);
  if (path instanceof PathRejected) throw path;
  const metric = path.in({ kind: "local" });
  if (metric instanceof PathRejected) throw metric;
  return metric.length;
}
const definition = (spec: WorldPath["spec"], id: string, extent: number, version = 1) =>
  ({
    id: definitionId(id),
    version: definitionVersion(version),
    shape: spec,
    extent: { min: 4, max: 300, default: extent },
  }) satisfies PathRunDefinition;

test("one compiler fits a curved walk and a straight deck without changing path topology", () => {
  const deck = spanDocument().paths[0]!;
  const walkSpec = {
    start: { x: 80, y: 108 },
    segments: [
      {
        kind: "cubic" as const,
        first: { x: 100, y: 80 },
        second: { x: 70, y: 50 },
        to: { x: 86, y: 36 },
      },
      { kind: "quadratic" as const, control: { x: 108, y: 42 }, to: { x: 138, y: 38 } },
    ],
  };
  const curved = ok(
    WorldExecution.open([
      {
        ...spanDocument("path-run-test"),
        nodes: [{ id: nodeId("walk-frame"), kind: "walk", parent: null, pose: transformAt(0, 0) }],
        paths: [],
        edges: [],
      },
    ]),
  );
  const [laid] = ok(
    curved.commit(
      ok(
        curved.prepare([
          {
            world: worldId("path-run-test"),
            edits: [
              {
                kind: "path",
                path: { frame: nodeId("walk-frame"), spec: walkSpec, anchors: [] },
              },
            ],
          },
        ]),
      ),
    ),
  );
  const walk = laid!.document.paths[0]!;
  for (const [path, extent] of [
    [deck, 18],
    [walk, 180],
  ] as const) {
    const spec = compilePathRun(definition(path.spec, path.frame, extent), extent);
    expect(spec).not.toBeInstanceOf(PathRejected);
    if (spec instanceof PathRejected) throw spec;
    expect(spec.segments.map(({ kind }) => kind)).toEqual(
      path.spec.segments.map(({ kind }) => kind),
    );
    expect(spec.start).toEqual(path.spec.start);
    expect(length(spec)).toBeCloseTo(extent, 6);
  }
});

test("updates and overrides publish with geometry, keep pins and external relationships, and reject conflicts", () => {
  const source = spanDocument();
  const world = source.id;
  const execution = ok(WorldExecution.open([source]));
  const commit = (edits: readonly ConstructionEdit[]) =>
    ok(execution.commit(ok(execution.prepare([{ world, edits }]))))[0]!;
  const deck = source.paths[0]!;
  const first = definition(deck.spec, "bridge-deck", 10);
  const live = {
    id: instanceId("working"),
    frame: nodeId("beam"),
    definition: first.id,
    link: "live",
    resolved: definitionVersion(1),
  } as const;
  const pin = {
    ...live,
    id: instanceId("reference"),
    frame: nodeId("example"),
    link: "pinned",
  } as const;
  const linked = commit([
    {
      kind: "place",
      node: { id: nodeId("example"), kind: "deck", parent: null, pose: transformAt(0, 8) },
    },
    {
      kind: "path",
      path: {
        ...deck,
        frame: nodeId("example"),
        anchors: [{ ...deck.anchors[0]!, id: nodeId("reference-anchor") }],
      },
    },
    { kind: "path-run", definition: first, instance: live },
    { kind: "path-run", definition: first, instance: pin },
  ]);
  const v2 = { ...first, version: definitionVersion(2), extent: { ...first.extent, default: 22 } };
  const updated = commit([
    { kind: "path-run", definition: v2, instance: { ...live, resolved: definitionVersion(2) } },
  ]);
  expect(constructionPoint(updated, nodeId("lamp"), zero)).toEqual({ x: 11, y: 0 });
  expect(constructionPoint(updated, nodeId("reference-anchor"), zero)).toEqual({ x: 5, y: 8 });
  expect(updated.document.edges).toEqual(linked.document.edges);
  const overridden = commit([
    {
      kind: "path-run",
      definition: v2,
      instance: { ...live, resolved: definitionVersion(2), extent: 18 },
    },
  ]);
  expect(constructionPoint(overridden, nodeId("lamp"), zero)).toEqual({ x: 9, y: 0 });
  const at = { x: 9, y: 0 };
  const clamp = { node: nodeId("clamp"), scope: nodeId("clamp"), point: zero };
  const before = commit([
    {
      kind: "place",
      node: { id: nodeId("clamp"), kind: "stop", parent: null, pose: transformAt(at.x, at.y) },
    },
    { kind: "attach", a: clamp, b: { node: nodeId("beam"), scope: nodeId("beam"), point: at } },
    { kind: "attach", a: clamp, b: { node: nodeId("lamp"), scope: nodeId("lamp"), point: zero } },
  ]);
  const shifted = {
    ...v2,
    version: definitionVersion(3),
    shape: { ...v2.shape, start: { x: 1, y: 0 } },
  };
  expect(
    execution.prepare([
      {
        world,
        edits: [
          {
            kind: "path-run",
            definition: shifted,
            instance: { ...live, resolved: definitionVersion(3), extent: 18 },
          },
        ],
      },
    ]),
  ).toMatchObject({ reason: "relationship" });
  expect(execution.read(world)).toBe(before);
  expect(before.document.pathRuns?.instances).toEqual([
    { ...live, resolved: definitionVersion(2), extent: 18 },
    pin,
  ]);
  const json = ok(execution.export(world));
  const restored = ok(WorldExecution.open([source]));
  ok(restored.commit(ok(restored.prepareRestore(world, json))));
  expect(restored.read(world)!.document).toEqual(before.document);
  const restoredSnapshot = restored.read(world)!;
  const tampered = {
    ...before.document,
    pathRuns: {
      ...before.document.pathRuns!,
      instances: before.document.pathRuns!.instances.map((instance) =>
        instance.link === "live" ? { ...instance, resolved: 999 } : instance,
      ),
    },
  };
  expect(restored.prepareRestore(world, JSON.stringify(tampered))).toMatchObject({
    reason: "path-run",
    detail: "working",
  });
  expect(restored.read(world)).toBe(restoredSnapshot);
  expect(
    execution.prepare([
      {
        world,
        edits: [
          {
            kind: "path-run",
            definition: v2,
            instance: { ...pin, resolved: definitionVersion(2) },
          },
        ],
      },
    ]),
  ).toMatchObject({ reason: "path-run" });
  expect(
    execution.prepare([
      {
        world,
        edits: [
          {
            kind: "path-run",
            definition: v2,
            instance: { ...live, resolved: definitionVersion(2), extent: 301 },
          },
        ],
      },
    ]),
  ).toMatchObject({ reason: "path-run", detail: "range" });
  expect(execution.read(world)).toBe(before);
});

test("a live version advance inherits the committed override rather than setting or clearing it", () => {
  const source = spanDocument();
  const execution = ok(WorldExecution.open([source]));
  const prepare = (...edits: ConstructionEdit[]) =>
    execution.prepare([{ world: source.id, edits }]);
  const commit = (...edits: ConstructionEdit[]) => ok(execution.commit(ok(prepare(...edits))))[0]!;
  const deck = source.paths[0]!;
  const v2 = definition(deck.spec, "bridge-deck", 22, 2);
  const live = {
    id: instanceId("working"),
    frame: nodeId("beam"),
    definition: v2.id,
    link: "live",
    resolved: definitionVersion(2),
  } as const;
  const v1 = { ...v2, version: definitionVersion(1) };
  const pin = {
    ...live,
    id: instanceId("reference"),
    frame: nodeId("example"),
    link: "pinned",
    resolved: definitionVersion(1),
  } as const;
  const before = commit(
    {
      kind: "place",
      node: { id: nodeId("example"), kind: "deck", parent: null, pose: transformAt(0, 8) },
    },
    {
      kind: "path",
      path: {
        ...deck,
        frame: nodeId("example"),
        anchors: [{ ...deck.anchors[0]!, id: nodeId("reference-anchor") }],
      },
    },
    { kind: "path-run", definition: v1, instance: pin },
    { kind: "path-run", definition: v2, instance: { ...live, extent: 18 } },
  );
  const v3 = {
    ...v2,
    version: definitionVersion(3),
    shape: { ...v2.shape, start: { x: 1, y: 0 } },
  };
  const advance = {
    kind: "path-run",
    definition: v3,
    instance: { ...live, resolved: definitionVersion(3) },
  } as const;
  const pinned = before.document.paths.find(({ frame }) => frame === pin.frame);
  expect(
    prepare({ ...advance, definition: { ...v3, extent: { ...v3.extent, min: 19 } } }),
  ).toMatchObject({ reason: "path-run", detail: "range" });
  expect(execution.read(source.id)).toBe(before);
  expect(prepare({ ...advance, instance: { ...advance.instance, extent: 20 } })).toMatchObject({
    reason: "path-run",
  });
  expect(execution.read(source.id)).toBe(before);

  const upgraded = commit(advance);
  expect(upgraded.document.pathRuns?.instances).toEqual([pin, { ...advance.instance, extent: 18 }]);
  expect(
    upgraded.document.paths.find(({ frame }) => frame === live.frame)?.spec.segments[0]?.to,
  ).toEqual({ x: 19, y: 0 });
  expect(constructionPoint(upgraded, nodeId("lamp"), zero)).toEqual({ x: 10, y: 0 });
  expect(upgraded.document.paths.find(({ frame }) => frame === pin.frame)).toEqual(pinned);

  const cleared = commit(advance);
  expect(cleared.document.pathRuns?.instances).toEqual([pin, advance.instance]);
  expect(constructionPoint(cleared, nodeId("lamp"), zero)).toEqual({ x: 12, y: 0 });
});
