import { worldId, definitionRef, nodeId, relationshipId, instanceId } from "./contracts";
import type { ParameterExpression } from "./construction-parameters";
import { authoredPathRun } from "./path-run";
import {
  reusableAnchor,
  type ReusableCommand,
  type ReusableDefinition,
} from "./reusable-construction";
import { transformAt, zero } from "./spatial-affine";
import type { Construction } from "./world-construction";
import { emptyWorld } from "./world-document";
import { WorldExecution } from "./world-execution";

const point = (x: number, y = 0) => ({ x, y });
const node = (id: string, x: number, y = 0) => ({
  id: nodeId(id),
  kind: "dot",
  parent: null,
  pose: transformAt(x, y),
});
const anchor = (node: string, scope = node, point = zero) => ({
  node: nodeId(node),
  scope: nodeId(scope),
  point,
});
const ref = (id: string): ParameterExpression => ({ kind: "ref", id });
const num = (value: number): ParameterExpression => ({ kind: "literal", value });
const subtract = (left: ParameterExpression, right: ParameterExpression): ParameterExpression => ({
  kind: "subtract",
  left,
  right,
});
const child = definitionRef("rail", 1);
const root = definitionRef("rail-support", 1);
const spec = { start: zero, segments: [{ kind: "line" as const, to: point(60) }] };
const run = authoredPathRun("rail-centerline", spec, { min: 10, max: 160 });
if (run instanceof Error) throw run;
const rail: ReusableDefinition = {
  id: child.id,
  version: child.version,
  parameters: {
    inputs: [
      {
        id: "length",
        visibility: "public",
        type: { kind: "number", min: 10, max: 160 },
        default: 60,
      },
      { id: "count", visibility: "public", type: { kind: "integer", min: 0, max: 8 }, default: 3 },
      { id: "pitch", visibility: "private", type: { kind: "number", min: 1, max: 10 }, default: 8 },
      {
        id: "occupied",
        visibility: "derived",
        type: { kind: "number", min: -8, max: 64 },
        expression: { kind: "multiply", left: ref("pitch"), right: subtract(ref("count"), num(1)) },
      },
    ],
    rules: [{ id: "markers-fit", left: ref("occupied"), max: ref("length") }],
  },
  construction: {
    nodes: [
      node("track", 0),
      node("markers", 0, 30),
      node("trolley", 60),
      node("a", 60, 12),
      node("b", 72, 12),
      node("c", 84, 12),
    ],
    paths: [
      {
        frame: nodeId("track"),
        spec,
        anchors: [{ id: nodeId("tip"), at: { kind: "proportion", value: 1 }, policy: "reject" }],
      },
    ],
    edges: [
      {
        id: relationshipId("trolley-stop"),
        kind: "attachment",
        a: anchor("tip", "track"),
        b: anchor("trolley"),
      },
      {
        id: relationshipId("trolley-row"),
        kind: "alignment",
        a: anchor("trolley"),
        b: anchor("a"),
        axis: { kind: "local", frame: nodeId("track"), coordinate: "x" },
      },
      {
        id: relationshipId("row-gap"),
        kind: "distribution",
        anchors: [anchor("a"), anchor("b"), anchor("c")],
        axis: { kind: "local", frame: nodeId("track"), coordinate: "x" },
        spacing: { kind: "fixed", gaps: 12 },
      },
    ],
  },
  children: [],
  pathExtents: [{ frame: nodeId("track"), run, extent: ref("length") }],
  repeat: {
    frame: nodeId("markers"),
    kind: "marker",
    step: point(8),
    count: ref("count"),
    max: 8,
    anchor: "marker",
  },
  anchors: [
    { id: "tip", anchor: anchor("tip", "track") },
    { id: "origin", anchor: anchor("track") },
    { id: "trolley", anchor: anchor("trolley") },
    { id: "a", anchor: anchor("a") },
    { id: "b", anchor: anchor("b") },
    { id: "c", anchor: anchor("c") },
  ],
};
const support: ReusableDefinition = {
  id: root.id,
  version: root.version,
  parameters: {
    inputs: [
      {
        id: "span",
        visibility: "public",
        type: { kind: "number", min: 20, max: 170 },
        default: 70,
      },
      { id: "count", visibility: "public", type: { kind: "integer", min: 0, max: 8 }, default: 3 },
      {
        id: "inset",
        visibility: "private",
        type: { kind: "number", min: 0, max: 20 },
        default: 10,
      },
    ],
    rules: [],
  },
  construction: { nodes: [node("beam", 0)], paths: [], edges: [] },
  children: [
    {
      slot: "track",
      definition: child,
      parent: nodeId("beam"),
      pose: transformAt(0, 0),
      bindings: { length: subtract(ref("span"), ref("inset")), count: ref("count") },
    },
  ],
  pathExtents: [],
  anchors: [],
};

export const railWorld = worldId("unnamed-rail-proof");
export const railInstance = instanceId("support");
export const railMount: Extract<ReusableCommand, { kind: "instantiate" }> = {
  kind: "instantiate",
  id: instanceId(railInstance),
  definition: root,
  definitions: [support, rail],
  parent: null,
  pose: transformAt(20, 20),
  overrides: {},
};
export const railSet = (...changes: readonly { id: string; value: number }[]): ReusableCommand => ({
  kind: "parameters",
  id: instanceId(railInstance),
  changes: changes.map((change) => ({ kind: "set", ...change })),
});
export const railReset = (id: string): ReusableCommand => ({
  kind: "parameters",
  id: instanceId(railInstance),
  changes: [{ kind: "reset", id }],
});
export const openRail = () =>
  WorldExecution.open([
    {
      ...emptyWorld(railWorld),
      nodes: [
        node("stop", 80, 20),
        node("bracket", 20, 20),
        node("clip", 36, 50),
        node("independent", 13, 73),
      ],
    },
  ]);
export const railAnchor = (snapshot: Construction, name: string, index?: number) =>
  reusableAnchor(snapshot.document.reusables, railInstance, ["track"], name, index);
export const ordinaryAnchor = anchor;
