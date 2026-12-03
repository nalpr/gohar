import { instanceId, worldId, revision, nodeId } from "./contracts";
import { expect, test } from "bun:test";
import { Authoring, grant as makeGrant } from "./authoring";
import {
  openRail,
  ordinaryAnchor,
  railAnchor,
  railInstance,
  railMount,
  railReset,
  railSet,
  railWorld,
} from "./reusable-rail.proof";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { reusableAnchor } from "./reusable-construction";
import { WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing value");
  return value;
}
const grant = [railInstance];
const edit = (execution: WorldExecution, command: unknown, nodes: readonly string[] = grant) =>
  execution.prepare([
    { world: worldId(railWorld), edits: [{ kind: "reusable", command, grant: nodes }] },
  ]);
const ordinary = (execution: WorldExecution, ...edits: ConstructionEdit[]) =>
  execution.prepare([{ world: worldId(railWorld), edits }]);
const commit = (execution: WorldExecution, token: ReturnType<WorldExecution["prepare"]>) =>
  ok(ok(execution.commit(ok(token)))[0]);
const point = (x: number, y: number) => ({ x, y });
const location = (snapshot: Parameters<typeof railAnchor>[0], name: string, index?: number) => {
  const { node, point } = ok(railAnchor(snapshot, name, index));
  return ok(constructionPoint(snapshot, node, point));
};
const mount = () => {
  const execution = ok(openRail());
  const snapshot = commit(execution, edit(execution, railMount));
  return { execution, snapshot };
};

test("mount regular authored shapes, then atomically resize and change stable members", () => {
  const { execution, snapshot } = mount();
  expect(location(snapshot, "tip")).toEqual(point(80, 20));
  const first = ok(railAnchor(snapshot, "marker", 0));
  const second = ok(railAnchor(snapshot, "marker", 1));
  const retired = ok(railAnchor(snapshot, "marker", 2));
  const tip = ok(railAnchor(snapshot, "tip"));
  const linked = commit(
    execution,
    ordinary(execution, { kind: "attach", a: ordinaryAnchor("stop"), b: tip }),
  );
  const denied = edit(execution, railSet({ id: "span", value: 95 }, { id: "count", value: 2 }));
  expect(denied).toMatchObject({ reason: "authority", reusable: { ids: ["stop"] } });
  expect(execution.read(worldId(railWorld))).toBe(linked);
  const token = ok(
    edit(execution, railSet({ id: "span", value: 95 }, { id: "count", value: 2 }), [
      ...grant,
      "stop",
    ]),
  );
  expect(execution.read(worldId(railWorld))).toBe(linked);
  expect(
    constructionPoint(ok(token.preview(worldId(railWorld))), nodeId("stop"), point(0, 0)),
  ).toEqual(point(105, 20));
  const resized = commit(execution, token);
  expect(resized.revision).toBe(revision(linked.revision + 1));
  expect(ok(railAnchor(resized, "tip")).node).toBe(tip.node);
  expect(location(resized, "tip")).toEqual(point(105, 20));
  expect(location(resized, "trolley")).toEqual(point(105, 20));
  expect(location(resized, "a")).toEqual(point(105, 32));
  expect(location(resized, "b")).toEqual(point(117, 32));
  expect(location(resized, "c")).toEqual(point(129, 32));
  expect(constructionPoint(resized, nodeId("independent"), point(0, 0))).toEqual(point(13, 73));
  expect(resized.document.edges).toEqual(linked.document.edges);
  expect(railAnchor(resized, "marker", 0)).toEqual(first);
  expect(railAnchor(resized, "marker", 1)).toEqual(second);
  expect(railAnchor(resized, "marker", 2)).toBeUndefined();
  expect(constructionPoint(resized, retired.node, point(0, 0))).toBeUndefined();
  const grown = commit(execution, edit(execution, railSet({ id: "count", value: 3 })));
  expect(railAnchor(grown, "marker", 0)).toEqual(first);
  expect(ok(railAnchor(grown, "marker", 2)).node).not.toBe(retired.node);
  expect(location(grown, "marker", 2)).toEqual(point(36, 50));
  expect(grown.document.reusables?.instances[0]?.overrides).toEqual({ span: 95, count: 3 });
});

test("initial materialization samples the effective extent and solves only affected components", () => {
  const execution = ok(openRail());
  const before = execution.read(worldId(railWorld));
  let publications = 0;
  const unsubscribe = execution.observe(worldId(railWorld), () => publications++);
  const [root, rail] = railMount.definitions;
  if (!root || !rail) throw Error("missing definitions");
  const construction = {
    ...rail.construction,
    paths: rail.construction.paths.map((path) => ({
      ...path,
      anchors: path.anchors.map((anchor) => ({
        ...anchor,
        at: { kind: "distance" as const, value: 90 },
      })),
    })),
  };
  const command = {
    ...railMount,
    overrides: { span: 120 },
    definitions: [root, { ...rail, construction }],
  };
  expect(edit(execution, { ...command, overrides: { span: 85 } })).toMatchObject({
    reason: "path",
    detail: "range",
  });
  expect(
    edit(execution, {
      ...command,
      definitions: [
        root,
        {
          ...rail,
          construction: {
            ...construction,
            edges: [
              ...construction.edges,
              {
                id: "conflict",
                kind: "attachment",
                a: ordinaryAnchor("trolley"),
                b: ordinaryAnchor("track"),
              },
            ],
          },
        },
      ],
    }),
  ).toMatchObject({ reason: "relationship", reusable: { reason: "constraint" } });
  expect(
    edit(execution, {
      ...command,
      definitions: [
        {
          ...root,
          construction: {
            ...root.construction,
            nodes: [
              ...root.construction.nodes,
              { ...root.construction.nodes[0]!, id: "apart" },
              { ...root.construction.nodes[0]!, id: "other" },
            ],
            edges: [
              {
                id: "unrelated",
                kind: "attachment",
                a: ordinaryAnchor("apart"),
                b: ordinaryAnchor("other", "other", point(1, 0)),
              },
            ],
          },
        },
        { ...rail, construction },
      ],
    }),
  ).toMatchObject({ reason: "relationship", reusable: { reason: "constraint" } });
  // Changing a path does not authorize repair of constraints that only use
  // an ordinary point on its frame and never read a derived path anchor.
  expect(
    edit(execution, {
      ...command,
      definitions: [
        root,
        {
          ...rail,
          construction: {
            ...construction,
            edges: [
              {
                id: "frame-point",
                kind: "attachment",
                a: ordinaryAnchor("track"),
                b: ordinaryAnchor("trolley"),
              },
            ],
          },
        },
      ],
    }),
  ).toMatchObject({ reason: "relationship", reusable: { reason: "constraint" } });
  expect(execution.read(worldId(railWorld))).toBe(before);
  expect(publications).toBe(0);
  const token = ok(edit(execution, command));
  expect(location(ok(token.preview(worldId(railWorld))), "trolley")).toEqual(point(110, 20));
  expect(execution.read(worldId(railWorld))).toBe(before);
  const mounted = commit(execution, token);
  expect(mounted.revision).toBe(revision(1));
  const tip = ok(railAnchor(mounted, "tip"));
  const linked = commit(
    execution,
    ordinary(execution, { kind: "attach", a: ordinaryAnchor("stop"), b: tip }),
  );
  const restored = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(railWorld))))]));
  const snapshot = ok(restored.read(worldId(railWorld)));
  expect(snapshot.document).toEqual(linked.document);
  expect(railAnchor(snapshot, "tip")).toEqual(tip);
  expect(location(snapshot, "tip")).toEqual(point(110, 20));
  unsubscribe();
});

test("reject invalid vectors, retained references and conflicting solves without touching committed inputs", () => {
  const { execution, snapshot } = mount();
  expect(
    edit(execution, railSet({ id: "span", value: 20 }, { id: "count", value: 4 })),
  ).toMatchObject({
    reason: "reusable",
    reusable: {
      reason: "parameter",
      ids: [railInstance, "track"],
      parameter: { reason: "rule", ids: ["markers-fit", "occupied", "length"] },
    },
  });
  expect(edit(execution, railReset("inset"))).toMatchObject({ reusable: { reason: "parameter" } });
  expect(
    edit(execution, { ...railReset("count"), id: ok(railAnchor(snapshot, "tip")).scope }, [
      ok(railAnchor(snapshot, "tip")).scope,
    ]),
  ).toMatchObject({ reusable: { reason: "identity" } });
  expect(execution.read(worldId(railWorld))).toBe(snapshot);
  const linked = commit(
    execution,
    ordinary(execution, {
      kind: "attach",
      a: ordinaryAnchor("clip"),
      b: ok(railAnchor(snapshot, "marker", 2)),
    }),
  );
  expect(edit(execution, railSet({ id: "count", value: 2 }), [...grant, "clip"])).toMatchObject({
    reusable: { reason: "reference" },
  });
  expect(execution.read(worldId(railWorld))).toBe(linked);
  const locked = commit(
    execution,
    ordinary(
      execution,
      { kind: "attach", a: ordinaryAnchor("bracket"), b: ok(railAnchor(linked, "origin")) },
      {
        kind: "attach",
        a: ordinaryAnchor("bracket", "bracket", point(60, 0)),
        b: ok(railAnchor(linked, "tip")),
      },
    ),
  );
  expect(
    edit(execution, railSet({ id: "span", value: 95 }, { id: "count", value: 4 }), [
      ...grant,
      "bracket",
    ]),
  ).toMatchObject({ reason: "relationship", reusable: { reason: "constraint" } });
  expect(execution.read(worldId(railWorld))).toBe(locked);
  expect(locked.document.reusables?.instances[0]).toMatchObject({ overrides: {}, nextMember: 4 });
});

test("preserve an equal-to-default override through World restore and reject stale previews", () => {
  const { execution, snapshot } = mount();
  const candidate = ok(edit(execution, railSet({ id: "span", value: 90 })));
  const sameValue = commit(execution, edit(execution, railSet({ id: "span", value: 70 })));
  expect(execution.commit(candidate)).toMatchObject({ reason: "stale" });
  expect(sameValue.document.reusables?.instances[0]?.overrides).toEqual({ span: 70 });
  expect(location(sameValue, "tip")).toEqual(location(snapshot, "tip"));
  const moved = commit(
    execution,
    ordinary(execution, {
      kind: "move",
      id: nodeId(railInstance),
      edit: { translate: point(150, 9) },
    }),
  );
  const text = ok(execution.export(worldId(railWorld)));
  const restored = ok(WorldExecution.open([JSON.parse(text)]));
  expect(ok(restored.read(worldId(railWorld))).document).toEqual(moved.document);
  const reset = commit(restored, edit(restored, railReset("span")));
  expect(reset.document.reusables?.instances[0]?.overrides).toEqual({});
  expect(location(reset, "tip")).toEqual(point(230, 29));
  const resized = commit(
    restored,
    edit(restored, railSet({ id: "span", value: 82 }, { id: "count", value: 4 })),
  );
  expect(location(resized, "tip")).toEqual(point(242, 29));
  expect(ok(railAnchor(resized, "marker", 3)).node).toBeDefined();
  expect(commit(execution, execution.prepareRestore(worldId(railWorld), text)).document).toEqual(
    moved.document,
  );
});

test("direct writes and inconsistent restores cannot bypass the managed construction", () => {
  const { execution, snapshot } = mount();
  const tip = ok(railAnchor(snapshot, "tip"));
  const mark = ok(railAnchor(snapshot, "marker", 0));
  expect(
    ordinary(execution, { kind: "line-end", frame: tip.scope, end: point(70, 0) }),
  ).toMatchObject({ reusable: { reason: "managed" } });
  expect(
    ordinary(execution, { kind: "move", id: mark.node, edit: { translate: point(1, 0) } }),
  ).toMatchObject({ reusable: { reason: "managed" } });
  expect(
    ordinary(execution, {
      kind: "attach",
      a: ordinaryAnchor("stop"),
      b: { ...tip, point: point(1, 0) },
    }),
  ).toMatchObject({ reusable: { reason: "managed" } });
  expect(
    ordinary(execution, { kind: "reparent", id: nodeId("stop"), parent: tip.scope }),
  ).toMatchObject({
    reusable: { reason: "managed" },
  });
  const text = ok(execution.export(worldId(railWorld)));
  const saved = JSON.parse(text);
  for (const alter of [
    (copy: typeof saved) => {
      copy.reusables.instances[0].members.pop();
    },
    (copy: typeof saved) => {
      copy.reusables.instances[0].overrides.span = 80;
    },
    (copy: typeof saved) => {
      copy.reusables.definitions.pop();
    },
    (copy: typeof saved) => {
      copy.edges.pop();
    },
    (copy: typeof saved) => {
      delete copy.reusables;
    },
    (copy: typeof saved) => {
      copy.nodes = copy.nodes.filter((node: { id: string }) => node.id !== mark.node);
    },
    (copy: typeof saved) => {
      copy.nodes.find((node: { id: string }) => node.id === mark.node).pose.x++;
    },
  ]) {
    const copy = JSON.parse(text);
    alter(copy);
    expect(execution.prepareRestore(worldId(railWorld), JSON.stringify(copy))).toBeInstanceOf(
      WorldRejected,
    );
    expect(execution.read(worldId(railWorld))).toBe(snapshot);
  }
});

test("unlink transfers last solved translation only for explicitly authorized exposed placement", () => {
  const execution = ok(openRail());
  const [root, rail] = railMount.definitions;
  if (!root || !rail) throw Error("missing definitions");
  const initial = commit(
    execution,
    edit(execution, {
      ...railMount,
      definitions: [
        { ...root, anchors: [{ id: "carrier", anchor: ordinaryAnchor("beam") }] },
        rail,
      ],
    }),
  );
  const exposed = ok(reusableAnchor(initial.document.reusables, railInstance, [], "carrier"));
  const linked = commit(
    execution,
    ordinary(execution, {
      kind: "attach",
      a: exposed,
      b: ordinaryAnchor("stop"),
    }),
  );
  expect(constructionPoint(linked, exposed.node, exposed.point)).toEqual(point(80, 20));
  const edge = linked.document.edges.at(-1)!;
  const unlink = { kind: "unlink", id: edge.id } as const;
  expect(ordinary(execution, unlink)).toMatchObject({
    reason: "dependency",
    blockers: [{ kind: "placement", id: exposed.scope }],
  });
  expect(ordinary(execution, { ...unlink, retain: [exposed.scope, nodeId("stop")] })).toMatchObject(
    {
      reason: "authority",
    },
  );
  expect(ordinary(execution, { ...unlink, retain: [exposed.scope, exposed.scope] })).toMatchObject({
    reason: "authority",
  });
  expect(ordinary(execution, { kind: "unlink", id: linked.document.edges[0]!.id })).toMatchObject({
    reason: "authority",
    blockers: [{ kind: "managed", id: linked.document.edges[0]!.id }],
  });
  expect(execution.read(worldId(railWorld))).toBe(linked);
  const removed = commit(execution, ordinary(execution, { ...unlink, retain: [exposed.scope] }));
  expect(removed.poses).toEqual(linked.poses);
  expect(removed.document.edges).toEqual(initial.document.edges);
  expect(removed.document.reusables?.instances[0]?.placements).toEqual([exposed.scope]);
  const text = ok(execution.export(worldId(railWorld)));
  const restored = ok(WorldExecution.open([JSON.parse(text)]));
  expect(restored.read(worldId(railWorld))?.document).toEqual(removed.document);
  const resized = commit(restored, edit(restored, railSet({ id: "span", value: 95 })));
  expect(constructionPoint(resized, exposed.node, exposed.point)).toEqual(point(80, 20));
  expect(
    ordinary(restored, { kind: "move", id: exposed.scope, edit: { translate: point(1, 0) } }),
  ).toMatchObject({
    reusable: { reason: "managed" },
  });
  const tampered = JSON.parse(text);
  tampered.reusables.instances[0].placements = [ok(railAnchor(removed, "marker", 0)).node];
  expect(restored.prepareRestore(worldId(railWorld), JSON.stringify(tampered))).toMatchObject({
    reusable: { reason: "managed" },
  });
  tampered.reusables.instances[0].placements = [];
  expect(restored.prepareRestore(worldId(railWorld), JSON.stringify(tampered))).toMatchObject({
    reusable: { reason: "mismatch" },
  });
});

test("active-constraint ownership survives parameters and reset is atomic", () => {
  const { execution, snapshot } = mount();
  const origin = ok(railAnchor(snapshot, "origin"));
  const first = commit(
    execution,
    ordinary(execution, { kind: "attach", a: origin, b: ordinaryAnchor("stop") }),
  );
  const firstEdge = first.document.edges.at(-1)!.id;
  const twice = commit(
    execution,
    ordinary(execution, { kind: "attach", a: origin, b: ordinaryAnchor("stop") }),
  );
  const secondEdge = twice.document.edges.at(-1)!.id;
  const names = ["track", "trolley", "a", "b", "c"].map((name) =>
    nodeId(`@reusable/["support",["track"],"node","${name}"]`),
  );

  const rejected = ordinary(execution, { kind: "unlink", id: secondEdge });
  expect(rejected).toBeInstanceOf(WorldRejected);
  const blockers = (rejected as WorldRejected).blockers ?? [];
  expect(blockers.map(({ kind, id }) => ({ kind, id }))).toEqual(
    names.map((id) => ({ kind: "placement" as const, id })),
  );

  const removed = commit(
    execution,
    ordinary(execution, { kind: "unlink", id: secondEdge, retain: names }),
  );
  expect(removed.poses).toEqual(twice.poses);
  expect(new Set(removed.document.reusables?.instances[0]?.placements)).toEqual(new Set(names));
  const restored = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(railWorld))))]));
  expect(restored.read(worldId(railWorld))?.document).toEqual(removed.document);

  const resized = commit(
    execution,
    edit(execution, railSet({ id: "span", value: 95 }), [railInstance, "stop"]),
  );
  expect(constructionPoint(resized, origin.node, origin.point)).toEqual(point(80, 20));
  expect(new Set(resized.document.reusables?.instances[0]?.placements)).toEqual(new Set(names));

  const conflict = ordinary(
    execution,
    ...names.map((id) => ({ kind: "reset-placement" as const, id })),
  );
  expect(conflict).toBeInstanceOf(WorldRejected);
  expect((conflict as WorldRejected).blockers).toContainEqual({
    kind: "relationship",
    id: firstEdge,
  });
  expect(execution.read(worldId(railWorld))).toBe(resized);

  const unlinked = commit(execution, ordinary(execution, { kind: "unlink", id: firstEdge }));
  expect(constructionPoint(unlinked, origin.node, origin.point)).toEqual(point(80, 20));
  const operations = new Authoring(execution);
  expect(
    operations.stageStructural(
      { world: railWorld, edits: [{ kind: "reset-placement", id: names[0]! }] },
      makeGrant(railWorld, []),
      unlinked,
    ),
  ).toMatchObject({ reason: "authority", detail: names[0] });
  const candidate = ok(
    operations.stageStructural(
      { world: railWorld, edits: [{ kind: "reset-placement", id: names[0]! }] },
      makeGrant(
        railWorld,
        [...names, `@reusable/["support",["track"],"node","tip"]`],
        [],
        [railInstance],
      ),
      unlinked,
    ),
  );
  const reset = ok(operations.commit(candidate));
  expect(constructionPoint(reset, origin.node, origin.point)).toEqual(point(20, 20));
  expect(reset.document.reusables?.instances[0]?.placements).not.toContain(names[0]!);
  expect(
    operations.stageStructural(
      { world: railWorld, edits: [{ kind: "reset-placement", id: names[0]! }] },
      makeGrant(
        railWorld,
        [...names, `@reusable/["support",["track"],"node","tip"]`],
        [],
        [railInstance],
      ),
      reset,
    ),
  ).toMatchObject({ reason: "authority", detail: names[0] });
});

test("retained placement belongs to the exposed scope even when all its repeat slots are absent", () => {
  const { execution, snapshot } = mount();
  const marker = ok(railAnchor(snapshot, "marker", 0));
  const linked = commit(
    execution,
    ordinary(execution, { kind: "attach", a: marker, b: ordinaryAnchor("stop") }),
  );
  const scopePosition = constructionPoint(linked, marker.scope, point(0, 0));
  const unlinked = commit(
    execution,
    ordinary(execution, {
      kind: "unlink",
      id: linked.document.edges.at(-1)!.id,
      retain: [marker.scope],
    }),
  );
  expect(unlinked.poses).toEqual(linked.poses);
  const empty = commit(execution, edit(execution, railSet({ id: "count", value: 0 })));
  expect(constructionPoint(empty, marker.node, point(0, 0))).toBeUndefined();
  expect(constructionPoint(empty, marker.scope, point(0, 0))).toEqual(scopePosition);
  const restored = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(railWorld))))]));
  expect(restored.read(worldId(railWorld))?.document).toEqual(empty.document);
});

test("reject incomplete, cyclic and incompatible definition sets before any World write", () => {
  const execution = ok(openRail());
  const base = execution.read(worldId(railWorld));
  const [parent, child] = railMount.definitions;
  if (!parent || !child || !parent.children[0]) throw Error("missing definitions");
  const childSlot = parent.children[0];
  const bind = (bindings: unknown) => ({
    ...railMount,
    definitions: [{ ...parent, children: [{ ...childSlot, bindings }] }, child],
  });
  expect(edit(execution, { ...railMount, definitions: [parent] })).toMatchObject({
    reusable: { reason: "dependency" },
  });
  expect(
    edit(execution, {
      ...railMount,
      definitions: [{ ...parent, children: [{ ...childSlot, definition: parent }] }],
    }),
  ).toMatchObject({ reason: "reusable" });
  expect(
    edit(execution, {
      ...railMount,
      definitions: [{ ...parent, children: [{ ...childSlot, definition: railMount.definition }] }],
    }),
  ).toMatchObject({ reusable: { reason: "dependency" } });
  expect(edit(execution, bind({ pitch: { kind: "literal", value: 2 } }))).toMatchObject({
    reusable: { reason: "parameter" },
  });
  expect(edit(execution, bind({ count: { kind: "ref", id: "span" } }))).toMatchObject({
    reusable: { parameter: { reason: "type" } },
  });
  expect(edit(execution, bind({ length: { kind: "ref", id: "unnamed" } }))).toMatchObject({
    reusable: { parameter: { reason: "reference" } },
  });
  expect(edit(execution, railMount, [])).toMatchObject({ reason: "authority" });
  expect(execution.read(worldId(railWorld))).toBe(base);
});

test("separate root instances share exact authored definitions, not overrides or identity", () => {
  const { execution, snapshot } = mount();
  const original = ok(railAnchor(snapshot, "marker", 0)).node;
  const originalDefs = snapshot.document.reusables?.definitions;
  const peer = instanceId("parallel");
  const second = { ...railMount, id: peer, definitions: [], overrides: { count: 1 } };
  const mounted = commit(execution, edit(execution, second, [peer]));
  expect(mounted.document.reusables?.definitions).toBe(originalDefs);
  expect(mounted.document.reusables?.instances.map(({ id, overrides }) => [id, overrides])).toEqual(
    [
      [railInstance, {}],
      [peer, { count: 1 }],
    ],
  );
  expect(ok(railAnchor(mounted, "marker", 0)).node).toBe(original);
  expect(mounted.document.nodes.filter(({ kind }) => kind === "marker")).toHaveLength(4);
  const invalid = {
    ...second,
    id: "another",
    definitions: railMount.definitions.map((definition) => ({
      ...definition,
      anchors: [],
    })),
  };
  expect(edit(execution, invalid, ["another"])).toMatchObject({ reusable: { reason: "identity" } });
});
