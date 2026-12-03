import { nodeId, worldId, instanceId, definitionRef } from "./contracts";
import { expect, test } from "bun:test";
import type { ParameterExpression } from "./construction-parameters";
import { authoredPathRun } from "./path-run";
import {
  reusableAnchor,
  type ReusableCommand,
  type ReusableDefinition,
} from "./reusable-construction";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { emptyWorld } from "./world-document";
import { WorldExecution } from "./world-execution";

const ref = (id: string): ParameterExpression => ({ kind: "ref", id });
const num = (value: number): ParameterExpression => ({ kind: "literal", value });
const subtract = (left: ParameterExpression, right: ParameterExpression): ParameterExpression => ({
  kind: "subtract",
  left,
  right,
});
const p = (x: number, y: number) => ({ x, y });
const refOf = (id: string) => definitionRef(id, 1);
const definitionFields = (id: string) => {
  const ref = refOf(id);
  return { id: ref.id, version: ref.version };
};
const shape = {
  start: zero,
  segments: [{ kind: "quadratic" as const, control: p(15, 17), to: p(0, 40) }],
};
const run = authoredPathRun("display-arc", shape, { min: 20, max: 130 });
if (run instanceof Error) throw run;
const extent = run.extent.default;
const number = { kind: "number" as const, min: 0, max: 140 };
const integer = { kind: "integer" as const, min: 0, max: 6 };
const parameter = (id: string, value: number, type: typeof number | typeof integer = number) => ({
  id,
  visibility: "public" as const,
  type,
  default: value,
});
const node = (id: string, kind: string, x: number, y: number) => ({
  id: nodeId(id),
  kind,
  parent: null,
  pose: transformAt(x, y),
});

const vane: ReusableDefinition = {
  ...definitionFields("vane"),
  parameters: { inputs: [parameter("reach", extent), parameter("tabs", 2, integer)], rules: [] },
  construction: {
    nodes: [node("guide", "guide", 0, 0)],
    edges: [],
    paths: [
      {
        frame: nodeId("guide"),
        spec: shape,
        anchors: [{ id: nodeId("end"), at: { kind: "proportion", value: 1 }, policy: "reject" }],
      },
    ],
  },
  children: [],
  pathExtents: [{ frame: nodeId("guide"), run, extent: ref("reach") }],
  repeat: {
    frame: nodeId("guide"),
    kind: "tab",
    step: p(4, 0),
    count: ref("tabs"),
    max: 6,
    anchor: "tab",
  },
  anchors: [{ id: "end", anchor: { node: nodeId("end"), scope: nodeId("guide"), point: zero } }],
};
const insert = (
  slot: string,
  definition: string,
  x: number,
  bindings: ReusableDefinition["children"][number]["bindings"],
) => ({ slot, definition: refOf(definition), parent: null, pose: transformAt(x, 0), bindings });
const rack: ReusableDefinition = {
  ...definitionFields("rack"),
  parameters: {
    inputs: [parameter("reach", extent), parameter("trim", 0), parameter("tabs", 3, integer)],
    rules: [],
  },
  construction: { nodes: [], paths: [], edges: [] },
  children: [
    insert("near", "vane", 0, { reach: ref("reach"), tabs: ref("tabs") }),
    insert("far", "vane", 70, { reach: subtract(ref("reach"), ref("trim")), tabs: num(1) }),
    insert("fixed", "vane", 140, { reach: num(extent), tabs: num(2) }),
  ],
  pathExtents: [],
  anchors: [],
};
const display: ReusableDefinition = {
  ...definitionFields("display"),
  parameters: {
    inputs: [parameter("opening", extent + 6), parameter("trim", 0), parameter("tabs", 3, integer)],
    rules: [],
  },
  construction: { nodes: [], paths: [], edges: [] },
  children: [
    insert("rack", "rack", 0, {
      reach: subtract(ref("opening"), num(6)),
      trim: ref("trim"),
      tabs: ref("tabs"),
    }),
  ],
  pathExtents: [],
  anchors: [],
};

function ok<A>(value: A): Exclude<A, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("Missing proof value");
  return value;
}
const world = worldId("display-world");
const instance = "display-root";
const snapshot = (execution: WorldExecution) => ok(execution.read(worldId(world)));
const prepare = (execution: WorldExecution, ...edits: ConstructionEdit[]) =>
  execution.prepare([{ world, edits }]);
const commit = (execution: WorldExecution, ...edits: ConstructionEdit[]) =>
  ok(ok(execution.commit(ok(prepare(execution, ...edits))))[0]);
const rootEdit = (command: ReusableCommand, ...grant: string[]): ConstructionEdit => ({
  kind: "reusable",
  command,
  grant: [instance, ...grant],
});
const set = (...inputs: readonly { id: string; value: number }[]): ReusableCommand => ({
  kind: "parameters",
  id: instanceId(instance),
  changes: inputs.map((input) => ({ ...input, kind: "set" })),
});
const exposed = (execution: WorldExecution, leaf: string, name = "end", index?: number) =>
  reusableAnchor(snapshot(execution).document.reusables, instance, ["rack", leaf], name, index);
const position = (execution: WorldExecution, id: string) =>
  ok(constructionPoint(snapshot(execution), nodeId(id), zero));

test("a nested exposed scope keeps ownership across unlink, restore and reset", () => {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [node("wall", "frame", 40, 20), node("crossbar", "bar", 50, 70)],
      },
    ]),
  );
  commit(
    execution,
    rootEdit(
      {
        kind: "instantiate",
        id: instanceId(instance),
        definition: refOf("display"),
        definitions: [display, rack, vane],
        parent: nodeId("wall"),
        pose: transformAt(10, 10),
        overrides: {},
      },
      "wall",
    ),
  );
  const near = ok(exposed(execution, "near"));
  const brace = { node: nodeId("crossbar"), scope: nodeId("crossbar"), point: p(0, 30) };
  const linked = commit(execution, { kind: "attach", a: near, b: brace });
  const edge = linked.document.edges.at(-1)!;
  const rejected = prepare(execution, { kind: "unlink", id: edge.id });
  expect(rejected).toMatchObject({
    reason: "dependency",
    blockers: [{ kind: "placement", id: near.scope }],
  });
  const removed = commit(execution, { kind: "unlink", id: edge.id, retain: [near.scope] });
  expect(removed.poses).toEqual(linked.poses);
  expect(removed.document.reusables?.instances[0]?.placements).toEqual([near.scope]);
  const restored = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(world))))]));
  expect(restored.read(worldId(world))?.document).toEqual(removed.document);
  const reset = commit(restored, { kind: "reset-placement", id: near.scope });
  expect(reset.document.reusables?.instances[0]?.placements).toEqual([]);
});

test("another consumer composes three nested curved variants and solves paired updates together", () => {
  let execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [node("wall", "frame", 40, 20), node("crossbar", "bar", 50, 70)],
      },
    ]),
  );
  commit(
    execution,
    rootEdit(
      {
        kind: "instantiate",
        id: instanceId(instance),
        definition: refOf("display"),
        definitions: [display, rack, vane],
        parent: nodeId("wall"),
        pose: transformAt(10, 10),
        overrides: { tabs: 4 },
      },
      "wall",
    ),
  );
  const near = ok(exposed(execution, "near"));
  const far = ok(exposed(execution, "far"));
  const fixed = ok(exposed(execution, "fixed"));
  const tab = ok(exposed(execution, "near", "tab", 0));
  const retired = ok(exposed(execution, "near", "tab", 3));
  expect(near.node).not.toBe(far.node);
  expect(far.node).not.toBe(fixed.node);
  const brace = (x: number) => ({
    node: nodeId("crossbar"),
    scope: nodeId("crossbar"),
    point: p(x, 0),
  });
  const linked = commit(
    execution,
    { kind: "attach", a: brace(0), b: near },
    { kind: "attach", a: brace(70), b: far },
  );
  const settings = set({ id: "opening", value: 2 * extent + 6 }, { id: "tabs", value: 2 });
  expect(prepare(execution, rootEdit(settings))).toMatchObject({ reason: "authority" });
  expect(snapshot(execution)).toBe(linked);
  const updated = commit(execution, rootEdit(settings, "crossbar"));
  expect(position(execution, near.node).y).toBeCloseTo(110, 8);
  expect(position(execution, far.node).y).toBeCloseTo(110, 8);
  expect(position(execution, fixed.node)).toEqual(p(190, 70));
  expect(position(execution, "crossbar").y).toBeCloseTo(110, 8);
  expect(updated.document.edges).toEqual(linked.document.edges);
  expect(exposed(execution, "near", "tab", 0)).toEqual(tab);
  expect(exposed(execution, "near", "tab", 3)).toBeUndefined();
  expect(ok(exposed(execution, "fixed", "tab", 1)).node).toBeDefined();
  const incompatible = prepare(
    execution,
    rootEdit(
      set({ id: "opening", value: 2.1 * extent + 6 }, { id: "trim", value: 10 }),
      "crossbar",
    ),
  );
  expect(incompatible).toMatchObject({
    reason: "relationship",
    reusable: { reason: "constraint" },
  });
  expect(snapshot(execution)).toBe(updated);

  execution = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(world))))]));
  const restored = snapshot(execution);
  expect(restored.document).toEqual(updated.document);
  commit(execution, rootEdit(set({ id: "tabs", value: 4 })));
  expect(exposed(execution, "near", "tab", 0)).toEqual(tab);
  expect(ok(exposed(execution, "near", "tab", 3)).node).not.toBe(retired.node);
  const reset = commit(
    execution,
    rootEdit({
      kind: "parameters",
      id: instanceId(instance),
      changes: [{ id: "tabs", kind: "reset" }],
    }),
  );
  expect(reset.document.reusables?.instances[0]?.overrides).toEqual({ opening: 2 * extent + 6 });
  expect(exposed(execution, "near", "tab", 2)).toBeDefined();
  expect(exposed(execution, "near", "tab", 3)).toBeUndefined();
  expect(exposed(execution, "near")).toEqual(near);
  expect(exposed(execution, "far")).toEqual(far);
});
