import { expect, test } from "bun:test";
import { projectLens } from "./lens";
import { createObservation, type InspectionTarget } from "./observation";
import { compileSemanticQuery, readSemanticView, SemanticQueryRejected } from "./semantic-query";
import { nodeId, worldId } from "./contracts";
import { identityAffine, transformAt } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

test("overview framing and inspection are local and a removed identity cannot be replaced by proximity", () => {
  const initial = { x: 0, y: 0, zoom: 1 };
  const viewport = { width: 260, height: 150 };
  let targets: InspectionTarget[] = [
    { id: "flower", label: "Flower", at: { x: 20, y: -10 }, radius: 8 },
  ];
  const primary = createObservation(initial, () => targets);
  const overview = createObservation(initial, () => targets);
  const screen = projectLens(initial, viewport, targets[0]!.at);
  overview.inspect(screen, viewport);
  overview.zoom(screen, viewport, -200);
  expect(projectLens(overview.snapshot().lens, viewport, targets[0]!.at)).toEqual(screen);
  overview.pan({ x: 40, y: 15 });
  overview.toggleGlyph();
  expect(overview.snapshot().selected).toBe("flower");
  expect(overview.snapshot().showGlyph).toBe(false);
  expect(primary.snapshot()).toEqual({ lens: initial, selected: undefined, showGlyph: true });
  targets = [{ ...targets[0]!, id: "replacement" }];
  expect(overview.snapshot().selected).toBeUndefined();
});

test("query framing and ordered semantic inspection are Lens-local over the same mapped Worlds", () => {
  const left = worldId("left");
  const right = worldId("right");
  const id = nodeId("marker");
  const marker = (x: number, y: number) => ({
    id,
    kind: "marker",
    parent: null,
    pose: transformAt(x, y),
  });
  const world = WorldExecution.open([
    { ...emptyWorld(left), nodes: [marker(2, 4)] },
    { ...emptyWorld(right), nodes: [marker(20, 12)] },
  ]);
  if (world instanceof WorldRejected) throw world;
  const view = () =>
    readSemanticView(world.reader, {
      worlds: [left, right],
      mappings: [
        { world: left, matrix: identityAffine },
        { world: right, matrix: { ...identityAffine, tx: -6 } },
      ],
    });
  const query = compileSemanticQuery({
    where: { kind: "target-kind", target: "node" },
    order: { kind: "identity" },
  });
  if (query instanceof SemanticQueryRejected) throw query;
  const initial = { x: 0, y: 0, zoom: 1 };
  const first = createObservation(initial, () => [], view);
  const second = createObservation(initial, () => [], view);
  const viewport = { width: 60, height: 40 };
  const before = world.read(right);
  expect(first.inspectQuery(query)).toMatchObject({ members: [{ world: left }, { world: right }] });
  expect(
    first.frameQuery(query, viewport, { space: { kind: "world", world: left } }),
  ).toMatchObject({
    reason: "scope",
    target: { world: right },
  });
  expect(first.read()).toBe(initial);
  expect(first.frameQuery(query, viewport, { space: { kind: "comparison" } })).toEqual({
    x: 8,
    y: 8,
    zoom: 4,
  });
  expect(first.frameQuery(query, viewport, { space: { kind: "comparison" }, member: 1 })).toEqual({
    x: 14,
    y: 12,
    zoom: 4,
  });
  expect(world.read(right)).toBe(before);
  expect(second.read()).toBe(initial);
  expect(second.semanticSelection()).toBeUndefined();
  const deleted = world.prepare([{ world: right, edits: [{ kind: "delete", id }] }]);
  if (deleted instanceof WorldRejected) throw deleted;
  const committed = world.commit(deleted);
  if (committed instanceof WorldRejected) throw committed;
  expect(first.semanticSelection()).toMatchObject({
    members: [{ world: left }],
    issues: [{ kind: "invalidated", dependency: { world: right } }],
  });
  const single = createObservation(
    initial,
    () => [],
    () => ({ worlds: [world.read(left)!] }),
  );
  expect(single.frameQuery(query, viewport, { space: { kind: "comparison" } })).toEqual({
    x: 2,
    y: 4,
    zoom: 1,
  });
});
