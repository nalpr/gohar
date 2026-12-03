import { expect, test } from "bun:test";
import {
  definitionId,
  definitionVersion,
  instanceId,
  nodeId,
  reusableRootNode,
  worldId,
} from "./contracts";
import {
  detachedRecords,
  isDetachedMember,
  isReusableMemberId,
  reusableAnchor,
  type ReusableDefinition,
} from "./reusable-construction";
import { constructionPoint, stageConstruction, type ConstructionEdit } from "./world-construction";
import { emptyWorld, readWorld, writeWorld, WorldRejected } from "./world-document";
import { transformAt } from "./spatial-affine";
import { WorldExecution } from "./world-execution";
import { openRail, railInstance, railMount, railWorld } from "./reusable-rail.proof";

const world = worldId("lifecycle");
const instance = instanceId("fixture");
const definition: ReusableDefinition = {
  id: definitionId("frame"),
  version: definitionVersion(1),
  parameters: {
    inputs: [
      {
        id: "width",
        visibility: "public",
        type: { kind: "number", min: 1, max: 50 },
        default: 10,
      },
    ],
    rules: [],
  },
  construction: {
    nodes: [
      { id: nodeId("post"), kind: "part", parent: null, pose: transformAt(0, 0) },
      { id: nodeId("arm"), kind: "part", parent: nodeId("post"), pose: transformAt(0, 0) },
    ],
    paths: [],
    edges: [],
  },
  children: [],
  pathExtents: [],
  anchors: [
    {
      id: "tip",
      anchor: { node: nodeId("arm"), scope: nodeId("post"), point: { x: 0, y: 0 } },
    },
  ],
};
const mount = {
  kind: "instantiate" as const,
  id: instance,
  definition: { id: definition.id, version: definition.version },
  definitions: [definition],
  parent: null,
  pose: transformAt(20, 20),
  overrides: {},
};
const root = reusableRootNode(instance);
const edit = (command: unknown, nodes: readonly string[] = [root, "post", "arm"]) =>
  ({
    kind: "reusable" as const,
    command,
    grant: nodes,
  }) satisfies ConstructionEdit;

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing");
  return value;
}
const open = () => {
  const host = WorldExecution.open([emptyWorld(world)]);
  if (host instanceof Error) throw host;
  return host;
};
const commit = (host: WorldExecution, value: unknown) => {
  const prepared = host.prepare([{ world, edits: [value as ConstructionEdit] }]);
  if (prepared instanceof WorldRejected)
    throw new Error(
      `prepare: ${prepared.reason} ${prepared.detail ?? ""} ${prepared.reusable?.reason ?? ""} ${prepared.reusable?.ids.join(",") ?? ""}`,
    );
  const committed = host.commit(prepared);
  if (committed instanceof WorldRejected)
    throw new Error(
      `commit: ${committed.reason} ${committed.detail ?? ""} ${committed.reusable?.reason ?? ""} ${committed.reusable?.ids.join(",") ?? ""}`,
    );
  return committed[0]!;
};
const mountHost = () => {
  const host = open();
  const snapshot = commit(host, edit(mount));
  return { host, snapshot };
};

test("detach preserves identities, structure and relationships", () => {
  const { host, snapshot } = mountHost();
  const before = ok(reusableAnchor(snapshot.document.reusables, instance, [], "tip"));
  const tip = constructionPoint(snapshot, before.node, { x: 0, y: 0 })!;
  const detached = commit(host, edit({ kind: "detach", id: instance }));
  expect(detached.document.reusables?.instances).toEqual([]);
  expect(detachedRecords(detached.document.reusables).map(({ root }) => root)).toEqual([instance]);
  expect(detached.document.nodes.map(({ id }) => id)).toEqual(
    snapshot.document.nodes.map(({ id }) => id),
  );
  expect(constructionPoint(detached, before.node, { x: 0, y: 0 })).toEqual(tip);
  expect(reusableAnchor(detached.document.reusables, instance, [], "tip")).toBeUndefined();
  expect(isDetachedMember(detached.document.reusables!, before.node)).toBe(true);
});

test("a detached root is reserved but its members are ordinary structure", () => {
  const { host, snapshot } = mountHost();
  commit(host, edit({ kind: "detach", id: instance }));
  const arm = snapshot.document.nodes.find(
    ({ id }) => id.startsWith("@reusable/") && id.includes('"arm"'),
  )!;
  const moved = commit(host, { kind: "move", id: arm.id, edit: { translate: { x: 3, y: 4 } } });
  expect(constructionPoint(moved, arm.id, { x: 0, y: 0 })).toBeDefined();
  const denied = edit({ ...mount, id: instance }, [root, "post", "arm"]);
  const outcome = host.prepare([{ world, edits: [denied] }]);
  expect(outcome).toBeInstanceOf(WorldRejected);
  expect((outcome as WorldRejected).reusable?.reason).toBe("identity");
});

test("detach and ordinary editing survive the World v2 document round trip", () => {
  const { host } = mountHost();
  const detached = commit(host, edit({ kind: "detach", id: instance }));
  const text = writeWorld(detached.document);
  const restored = readWorld(text);
  if (restored instanceof WorldRejected) throw restored;
  const arm = restored.nodes.find(({ id }) => id.includes('"arm"'))!;
  const staged = stageConstruction(restored, [
    { kind: "move", id: arm.id, edit: { translate: { x: 1, y: 0 } } },
  ]);
  expect(staged).not.toBeInstanceOf(WorldRejected);
});

test("a detached root reserves its namespace but only its recorded members", () => {
  const { host } = mountHost();
  const detached = commit(host, edit({ kind: "detach", id: instance }));
  const restored = readWorld(writeWorld(detached.document));
  if (restored instanceof WorldRejected) throw restored;
  const never = '@reusable/["fixture",[],"node","neverAllocated"]';
  const staged = stageConstruction(restored, [
    {
      kind: "place",
      node: {
        id: nodeId(never),
        kind: "part",
        parent: null,
        pose: transformAt(0, 0),
      },
    },
  ]);
  expect(staged).toBeInstanceOf(WorldRejected);
  expect((staged as WorldRejected).reusable?.reason).toBe("managed");
});

test("extract in link mode re-keys the instance without changing identities", () => {
  const { host, snapshot } = mountHost();
  const anchor = ok(reusableAnchor(snapshot.document.reusables, instance, [], "tip"));
  const copy = {
    kind: "extract" as const,
    id: instance,
    definition: { id: definitionId("frame-copy"), version: definitionVersion(1) },
    mode: "link" as const,
    parameters: definition.parameters,
    anchors: [{ id: "tip", anchor }],
    children: [],
    pathExtents: [],
  };
  const extracted = commit(host, edit(copy));
  const record = extracted.document.reusables?.instances[0];
  expect(record?.definition.id).toBe(definitionId("frame-copy"));
  expect(record?.members).toEqual(snapshot.document.reusables?.instances[0]?.members);
  expect(extracted.document.nodes.map(({ id }) => id)).toEqual(
    snapshot.document.nodes.map(({ id }) => id),
  );
  expect(ok(reusableAnchor(extracted.document.reusables, instance, [], "tip")).node).toBe(
    anchor.node,
  );
  expect(extracted.document.reusables?.definitions.map(({ id }) => id)).toEqual([
    definitionId("frame"),
    definitionId("frame-copy"),
  ]);
});

test("extract in preserve mode detaches the source and yields a fresh reusable definition", () => {
  const { host, snapshot } = mountHost();
  const anchor = ok(reusableAnchor(snapshot.document.reusables, instance, [], "tip"));
  const original = constructionPoint(snapshot, anchor.node, { x: 0, y: 0 })!;
  const copy = {
    kind: "extract" as const,
    id: instance,
    definition: { id: definitionId("frame-copy"), version: definitionVersion(1) },
    mode: "preserve" as const,
    parameters: definition.parameters,
    anchors: [{ id: "tip", anchor }],
    children: [],
    pathExtents: [],
  };
  const extracted = commit(host, edit(copy));
  expect(extracted.document.reusables?.instances).toEqual([]);
  expect(detachedRecords(extracted.document.reusables).map(({ root }) => root)).toEqual([instance]);
  const fresh = instanceId("fixture-b");
  const mounted = commit(
    host,
    edit(
      {
        kind: "instantiate",
        id: fresh,
        definition: { id: definitionId("frame-copy"), version: definitionVersion(1) },
        definitions: [],
        parent: null,
        pose: transformAt(60, 20),
        overrides: {},
      },
      [reusableRootNode(fresh)],
    ),
  );
  const second = ok(reusableAnchor(mounted.document.reusables, fresh, [], "tip"));
  expect(second.node).not.toBe(anchor.node);
  expect(constructionPoint(mounted, second.node, { x: 0, y: 0 })).toEqual({
    x: original.x + 40,
    y: original.y,
  });
});

test("a legacy detached root string still opens without granting its namespace", () => {
  const { host } = mountHost();
  const detached = commit(host, edit({ kind: "detach", id: instance }));
  const legacy = {
    ...detached.document,
    reusables: { ...detached.document.reusables!, detached: [instance] },
  };
  const restored = readWorld(writeWorld(legacy));
  if (restored instanceof WorldRejected) throw restored;
  const reopened = stageConstruction(restored);
  expect(reopened).not.toBeInstanceOf(WorldRejected);
  const member =
    (reopened as ReturnType<typeof commit>).document.nodes.find(({ id }) =>
      id.includes('"beam"'),
    ) ?? restored.nodes.find(({ id }) => id.includes('"post"'));
  expect(member).toBeDefined();
  const moved = stageConstruction(restored, [
    { kind: "move", id: member!.id, edit: { translate: { x: 1, y: 0 } } },
  ]);
  expect(moved).toBeInstanceOf(WorldRejected);
});

test("link extraction preserves the source parameter overrides", () => {
  const host = openRail();
  if (host instanceof Error) throw host;
  const mounted = host.prepare([
    {
      world: railWorld,
      edits: [
        {
          kind: "reusable",
          command: { ...railMount, overrides: { span: 95 } },
          grant: [railInstance],
        },
      ],
    },
  ]);
  if (mounted instanceof WorldRejected) throw mounted;
  const committed = host.commit(mounted);
  if (committed instanceof WorldRejected) throw committed;
  const snapshot = host.read(railWorld)!;
  const definitions = railMount.definitions;
  const support = definitions[0]!;
  const child = definitions[1]!;
  const beam = snapshot.document.nodes.find(({ id }) => id.includes('"beam"'))!;
  const grant = [
    railInstance,
    ...snapshot.document.nodes.map(({ id }) => id).filter(isReusableMemberId),
  ];
  const extract = host.prepare([
    {
      world: railWorld,
      edits: [
        {
          kind: "reusable",
          command: {
            kind: "extract",
            id: railInstance,
            definition: { id: definitionId("support-copy"), version: definitionVersion(1) },
            mode: "link",
            parameters: support.parameters,
            anchors: [],
            children: [
              {
                slot: "track",
                definition: { id: child.id, version: child.version },
                parent: beam.id,
                pose: transformAt(0, 0),
                bindings: {
                  length: {
                    kind: "subtract",
                    left: { kind: "ref", id: "span" },
                    right: { kind: "ref", id: "inset" },
                  },
                  count: { kind: "ref", id: "count" },
                },
              },
            ],
            pathExtents: [],
          },
          grant,
        },
      ],
    },
  ]);
  if (extract instanceof WorldRejected) throw extract;
  const extracted = host.commit(extract);
  if (extracted instanceof WorldRejected) throw extracted;
  expect(host.read(railWorld)?.document.reusables?.instances[0]?.overrides).toEqual({ span: 95 });
});

test("extract validates immediate children and their definition identities", () => {
  const host = openRail();
  if (host instanceof Error) throw host;
  const mounted = host.prepare([
    {
      world: railWorld,
      edits: [{ kind: "reusable", command: railMount, grant: [railInstance] }],
    },
  ]);
  if (mounted instanceof WorldRejected) throw mounted;
  const committed = host.commit(mounted);
  if (committed instanceof WorldRejected) throw committed;
  const snapshot = host.read(railWorld)!;
  const definitions = railMount.definitions;
  const support = definitions[0]!;
  const child = definitions[1]!;
  const beam = snapshot.document.nodes.find(({ id }) => id.includes('"beam"'))!;
  const grant = [
    railInstance,
    ...snapshot.document.nodes.map(({ id }) => id).filter(isReusableMemberId),
  ];
  const bindings = {
    length: {
      kind: "subtract" as const,
      left: { kind: "ref" as const, id: "span" },
      right: { kind: "ref" as const, id: "inset" },
    },
    count: { kind: "ref" as const, id: "count" },
  };
  const base = {
    kind: "extract" as const,
    id: railInstance,
    definition: { id: definitionId("support-copy"), version: definitionVersion(1) },
    mode: "link" as const,
    parameters: support.parameters,
    anchors: [],
    children: [
      {
        slot: "track",
        definition: { id: child.id, version: child.version },
        parent: beam.id,
        pose: transformAt(0, 0),
        bindings,
      },
    ],
    pathExtents: [],
  };
  const prepare = (command: unknown) =>
    host.prepare([{ world: railWorld, edits: [{ kind: "reusable", command, grant }] }]);
  const substituted = prepare({
    ...base,
    children: [
      {
        ...base.children[0]!,
        definition: { id: definitionId("other"), version: definitionVersion(1) },
      },
    ],
  });
  expect(substituted).toBeInstanceOf(WorldRejected);
  expect((substituted as WorldRejected).reusable?.reason).toBe("dependency");
  const moved = prepare({
    ...base,
    children: [{ ...base.children[0]!, pose: transformAt(5, 0) }],
  });
  expect(moved).toBeInstanceOf(WorldRejected);
  expect((moved as WorldRejected).reusable?.reason).toBe("mismatch");
  const accepted = prepare(base);
  expect(accepted).not.toBeInstanceOf(WorldRejected);
});

test("detach requires the instance grant and a live dependency", () => {
  const { host } = mountHost();
  const denied = host.prepare([
    { world, edits: [edit({ kind: "detach", id: instance }, ["post"])] },
  ]);
  expect(denied).toBeInstanceOf(WorldRejected);
  expect((denied as WorldRejected).reason).toBe("authority");
  const missing = host.prepare([
    {
      world,
      edits: [edit({ kind: "detach", id: instanceId("absent") }, [root])],
    },
  ]);
  expect(missing).toBeInstanceOf(WorldRejected);
  expect((missing as WorldRejected).reason).toBe("authority");
});
