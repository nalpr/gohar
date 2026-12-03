// Test support only: an independent construction for core contract tests.
import {
  nodeId,
  relationshipId,
  operationId,
  instanceId,
  definitionVersion,
  worldId,
} from "./contracts";
import { grant, type OperationDefinition, type OperationValues } from "./authoring";
import { PathRejected } from "./path-geometry";
import { authoredPathRun, runKey } from "./path-run";
import { applyAffine, invertAffine, transformAt, zero } from "./spatial-affine";
import { defineSnapRules } from "./spatial-tool";
import { constructionPoint, type Construction, type OrdinaryEdit } from "./world-construction";
import { emptyWorld, WorldRejected, type WorldDocument } from "./world-document";

export const SPAN_ID = "test-span";
export const spanSockets = defineSnapRules({
  enter: 2,
  leave: 3,
  guides: [
    { id: "far-bank", at: { x: 22, y: 0 }, priority: 2 },
    { id: "near-ledge", at: { x: 20, y: 0 }, priority: 1 },
  ],
});

export function spanDocument(id = SPAN_ID): WorldDocument {
  return {
    ...emptyWorld(id),
    nodes: [
      { id: nodeId("beam"), kind: "deck", parent: null, pose: transformAt(0, 0) },
      { id: nodeId("lamp"), kind: "signal", parent: null, pose: transformAt(5, 0) },
    ],
    paths: [
      {
        frame: nodeId("beam"),
        spec: { start: zero, segments: [{ kind: "line", to: { x: 10, y: 0 } }] },
        anchors: [
          { id: nodeId("station"), at: { kind: "proportion", value: 0.5 }, policy: "reject" },
        ],
      },
    ],
    edges: [
      {
        id: relationshipId("lamp-to-station"),
        kind: "attachment",
        a: { node: nodeId("lamp"), scope: nodeId("lamp"), point: zero },
        b: { node: nodeId("station"), scope: nodeId("beam"), point: zero },
      },
    ],
  };
}

const moveEnd = { kind: "line-end", frame: "frame", end: "end" } as const;
export const setSpanEnd = {
  id: operationId("span.position-end"),
  version: 1,
  steps: [moveEnd],
} as const satisfies OperationDefinition;
export const extendSpan = {
  id: operationId("span.extend-and-group"),
  version: 1,
  steps: [
    { kind: "group", group: "assembly", members: ["frame", "marker"] },
    { kind: "group", group: "overpass", members: ["assembly"] },
    moveEnd,
  ],
} as const satisfies OperationDefinition;
export const spanGrant = (world = SPAN_ID) =>
  grant(world, ["beam", "lamp", "station", "deck-assembly", "overpass"]);
export const spanCommand = (world: string = SPAN_ID, end = { x: 22, y: 0 }): OperationValues => ({
  world: worldId(world),
  targets: {
    frame: nodeId("beam"),
    marker: nodeId("lamp"),
    assembly: nodeId("deck-assembly"),
    overpass: nodeId("overpass"),
  },
  points: { end },
});

export const SPAN_REFERENCE = "reference-deck";
export const SPAN_CLAMP = nodeId("span-clamp");
export const spanLive = (document: WorldDocument) =>
  document.pathRuns?.instances.find(({ id }) => id === "working-span");
const runError = (detail: string) =>
  new WorldRejected({ world: SPAN_ID, reason: "path-run", detail });

export function linkSpan(document: WorldDocument): readonly OrdinaryEdit[] | WorldRejected {
  const current = document.paths.find(({ frame }) => frame === "beam")!;
  const definition = authoredPathRun("span.deck", current.spec, { min: 4, max: 30 });
  if (definition instanceof PathRejected) return runError(definition.reason);
  const referenceStation = "reference-station";
  const referenceLamp = "reference-lamp";
  const add = (id: string, kind: string, x: number, y: number): OrdinaryEdit => ({
    kind: "place",
    node: { id: nodeId(id), kind, parent: null, pose: transformAt(x, y) },
  });
  return [
    add(SPAN_REFERENCE, "deck", 0, 8),
    {
      kind: "path",
      path: {
        frame: nodeId(SPAN_REFERENCE),
        spec: definition.shape,
        anchors: [
          {
            id: nodeId(referenceStation),
            at: { kind: "proportion", value: 0.5 },
            policy: "reject",
          },
        ],
      },
    },
    add(referenceLamp, "signal", 0, 8),
    {
      kind: "attach",
      a: { node: nodeId(referenceLamp), scope: nodeId(referenceLamp), point: zero },
      b: { node: nodeId(referenceStation), scope: nodeId(SPAN_REFERENCE), point: zero },
    },
    {
      kind: "path-run",
      definition,
      instance: {
        id: instanceId("working-span"),
        frame: nodeId("beam"),
        definition: definition.id,
        link: "live",
        resolved: definitionVersion(1),
      },
    },
    {
      kind: "path-run",
      definition,
      instance: {
        id: instanceId("reference-span"),
        frame: nodeId(SPAN_REFERENCE),
        definition: definition.id,
        link: "pinned",
        resolved: definitionVersion(1),
      },
    },
  ];
}

export function adjustSpanRun(
  document: WorldDocument,
  action: "version" | "extent",
): readonly OrdinaryEdit[] | WorldRejected {
  const live = spanLive(document);
  if (!live) return runError("The working span is not linked.");
  const definition = document.pathRuns!.definitions.find(
    ({ id, version }) => runKey(id, version) === runKey(live.definition, live.resolved),
  )!;
  if (action === "extent")
    return [{ kind: "path-run", definition, instance: { ...live, extent: 18 } }];
  if (definition.version >= 3) return runError("No authored replacement.");
  const next =
    definition.version === 1
      ? {
          ...definition,
          version: definitionVersion(2),
          extent: { ...definition.extent, default: 22 },
        }
      : {
          ...definition,
          version: definitionVersion(3),
          shape: {
            ...definition.shape,
            start: { ...definition.shape.start, x: definition.shape.start.x + 1 },
          },
        };
  const { extent: _extent, ...binding } = live;
  return [{ kind: "path-run", definition: next, instance: { ...binding, resolved: next.version } }];
}

export function clampSpan(view: Construction): readonly OrdinaryEdit[] | WorldRejected {
  const lamp = constructionPoint(view, nodeId("lamp"), zero);
  const beam = view.poses.find(({ id }) => id === "beam");
  const frame = beam && invertAffine(beam.matrix);
  if (!lamp || !frame) return runError("Missing clamp reference.");
  const post = { node: SPAN_CLAMP, scope: SPAN_CLAMP, point: zero };
  return [
    {
      kind: "place",
      node: {
        id: nodeId(post.node),
        kind: "fixture",
        parent: null,
        pose: transformAt(lamp.x, lamp.y),
      },
    },
    {
      kind: "attach",
      a: post,
      b: { node: nodeId("beam"), scope: nodeId("beam"), point: applyAffine(frame, lamp) },
    },
    { kind: "attach", a: post, b: { node: nodeId("lamp"), scope: nodeId("lamp"), point: zero } },
  ];
}
