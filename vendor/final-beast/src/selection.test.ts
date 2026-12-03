import { expect, test } from "bun:test";
import { Schema } from "effect";
import { nodeId, worldId } from "./contracts";
import {
  bindNamedSelection,
  captureSelection,
  describeSelectionReads,
  invalidateNamedSelection,
  liveSelection,
  NamedSelectionSchema,
  resolveSelection,
  selectionId,
  type NamedSelection,
} from "./selection";
import {
  compileSemanticQuery,
  SemanticQueryRejected,
  semanticDependencyKey,
  type NamedSelectionReference,
  type SemanticView,
} from "./semantic-query";
import { identityAffine, transformAt, zero } from "./spatial-affine";

const owner = worldId("canopy");
const markers = worldId("markers");
const left = nodeId("left");
const right = nodeId("right");
const spare = nodeId("spare");
const lineage = {};
const target = (id: typeof left, world = owner) => ({ kind: "node" as const, world, id });
const named = (id: string, world = owner): NamedSelectionReference => ({
  target: { kind: "selection", world, id: selectionId(id) },
});

function view(
  generations: Readonly<Record<string, number>>,
  selections: readonly NamedSelection[] = [],
  world = owner,
  identity = lineage,
): SemanticView {
  const nodes = [left, right, spare]
    .filter((id) => generations[id] !== undefined)
    .map((id) => ({ id, parent: null, kind: "marker", pose: transformAt(0, 0) }));
  return {
    worlds: [
      {
        lineage: identity,
        generation: ({ id }) => generations[id],
        document: { id: world, nodes, areas: [], paths: [], edges: [], selections },
        poses: nodes.map(({ id }) => ({ id, matrix: identityAffine })),
      },
    ],
  };
}

test("captures keep order and check each incarnation independently, including an explicit fallback", () => {
  const original = view({ left: 1, right: 1, spare: 1 });
  const captured = captureSelection(original, [
    target(right),
    { target: target(left), onMissing: { kind: "remap", target: target(spare) } },
    { target: target(left), onMissing: { kind: "omit" } },
    { target: target(left), binding: "name" },
    target(right),
  ]);
  expect(resolveSelection(original, captured)).toEqual({
    members: [target(right), target(left)],
    issues: [],
  });
  const recreated = view({ left: 2, right: 1, spare: 1 });
  expect(resolveSelection(recreated, captured)).toEqual({
    members: [target(right), target(spare), target(left)],
    issues: [],
  });
  const replaced = view({ left: 2, right: 2, spare: 2 });
  expect(resolveSelection(replaced, captured)).toEqual({
    members: [target(left)],
    issues: [right, spare, left].map((id) => ({ kind: "invalidated", dependency: target(id) })),
  });
  // No evaluation took place while the name was missing; generation checks
  // still prevent silently rebinding to the recreated ID.
  const exact = captureSelection(original, [target(left)]);
  expect(resolveSelection(recreated, exact).members).toEqual([]);
  expect(resolveSelection(view({ left: 1 }, [], owner, {}), exact).members).toEqual([]);
});

test("persistent named selections round-trip invalidation for primary and replacement references", () => {
  const reference = named("record");
  const authored: NamedSelection = {
    id: reference.target.id,
    members: [
      { target: target(left), onMissing: { kind: "remap", target: target(spare) } },
      { target: target(left), binding: "name" },
      { target: target(right) },
    ],
  };
  expect(invalidateNamedSelection(authored, new Set())).toBe(authored);
  const keys = new Set([left, spare].map((id) => semanticDependencyKey(target(id))));
  const projected = invalidateNamedSelection(authored, keys);
  expect(invalidateNamedSelection(projected, keys)).toBe(projected);
  const encoded = Schema.encodeSync(NamedSelectionSchema)(projected);
  const decoded = Schema.decodeUnknownSync(NamedSelectionSchema)(
    JSON.parse(JSON.stringify(encoded)),
  );
  const recreated = view({ left: 2, spare: 2, right: 1, record: 1 }, [decoded]);
  const result = resolveSelection(recreated, { kind: "named", reference });
  expect(result).toEqual({
    members: [target(left), target(right)],
    issues: [spare, left].map((id) => ({ kind: "invalidated", dependency: target(id) })),
  });
  const handle = bindNamedSelection(recreated, reference);
  const replacement = view({ left: 2, spare: 2, right: 1, record: 2 }, [decoded]);
  expect(resolveSelection(replacement, handle).issues).toEqual([
    { kind: "invalidated", dependency: reference.target },
  ]);
});

test("live selection updates membership without following a retired literal", () => {
  const source = {
    where: {
      kind: "union",
      terms: [
        { kind: "identity", reference: { target: target(left) } },
        {
          kind: "identity",
          reference: { target: target(spare), binding: "name", onMissing: { kind: "omit" } },
        },
      ],
    },
  };
  const compiled = compileSemanticQuery(source);
  if (compiled instanceof SemanticQueryRejected) throw compiled;
  const original = view({ left: 1 });
  const live = liveSelection(original, compiled);
  expect(resolveSelection(original, live).members).toEqual([target(left)]);
  expect(resolveSelection(view({ left: 2, spare: 1 }), live)).toEqual({
    members: [target(spare)],
    issues: [{ kind: "invalidated", dependency: target(left) }],
  });
  const reference = named("live");
  const query: NamedSelection = Schema.decodeUnknownSync(NamedSelectionSchema)({
    id: reference.target.id,
    query: source,
  });
  const projected = invalidateNamedSelection(query, new Set([semanticDependencyKey(target(left))]));
  expect(
    resolveSelection(view({ left: 2, spare: 1 }, [projected]), { kind: "named", reference })
      .members,
  ).toEqual([target(spare)]);
});

test("read descriptors include empty foreign geometry and recurse through named selections", () => {
  const outer = named("outer");
  const inner = named("inner");
  const records: readonly NamedSelection[] = [
    { id: outer.target.id, query: { where: { kind: "selection", reference: inner } } },
    {
      id: inner.target.id,
      worlds: [markers],
      query: {
        where: {
          kind: "near",
          operand: { kind: "point", world: markers, point: zero },
          distance: 1,
        },
      },
    },
  ];
  const combined = { worlds: [...view({}, records).worlds, ...view({}, [], markers).worlds] };
  expect(describeSelectionReads(combined, outer)).toEqual({
    worlds: [owner, markers],
    geometry: [{ world: markers }],
    relationships: [],
    named: [outer, inner],
  });
  expect(resolveSelection(combined, { kind: "named", reference: outer })).toEqual({
    members: [],
    issues: [],
  });
  const present = {
    worlds: [...view({}, records).worlds, ...view({ left: 1 }, [], markers).worlds],
  };
  expect(resolveSelection(present, { kind: "named", reference: outer }).members).toEqual([
    target(left, markers),
  ]);
  const cycles: readonly NamedSelection[] = [
    records[0]!,
    { id: inner.target.id, query: { where: { kind: "selection", reference: outer } } },
  ];
  expect(resolveSelection(view({}, cycles), { kind: "named", reference: outer }).issues).toEqual([
    { kind: "selection-cycle", dependency: outer.target },
  ]);
  expect(describeSelectionReads(view({}, cycles), outer).worlds).toEqual([owner]);
});
