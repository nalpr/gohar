import { nodeId, worldId } from "./contracts";
import { expect, test } from "bun:test";
import { transformAt, zero } from "./spatial-affine";
import type { ConstructionEdit } from "./world-construction";
import { emptyWorld } from "./world-document";
import { WorldExecution } from "./world-execution";

const world = worldId("assembly");
const node = (id: string, x = 0, parent: string | null = null) => ({
  id: nodeId(id),
  kind: "part",
  parent: parent === null ? null : nodeId(parent),
  pose: transformAt(x, 0),
});
const anchor = (id: string) => ({ node: nodeId(id), scope: nodeId(id), point: zero });
const attach = { kind: "attach", a: anchor("tip"), b: anchor("base") } as const;

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing value");
  return value;
}

test("unlink targets exactly one of two equivalent relationships; delete resolves references atomically", async () => {
  const execution = ok(
    WorldExecution.open([{ ...emptyWorld(world), nodes: [node("base", 10), node("tip")] }]),
  );
  const prepare = (...edits: ConstructionEdit[]) => execution.prepare([{ world, edits }]);
  const linked = ok(ok(execution.commit(ok(prepare(attach, attach))))[0]);
  const [first, second] = linked.document.edges;
  expect(first?.id).not.toBe(second?.id);
  expect(first).toMatchObject({ ...second, id: first?.id });
  const stale = ok(prepare({ kind: "unlink", id: first!.id }));
  const unlinked = ok(ok(execution.commit(ok(prepare({ kind: "unlink", id: first!.id }))))[0]);
  expect(unlinked.document.edges).toEqual([second!]);
  expect(unlinked.poses).toEqual(linked.poses);
  expect(execution.commit(stale)).toMatchObject({ reason: "stale" });
  expect(prepare({ kind: "unlink", id: first!.id })).toMatchObject({ reason: "identity" });
  expect(prepare({ kind: "delete", id: nodeId("tip") })).toMatchObject({
    reason: "dependency",
    blockers: [
      { kind: "participant", id: second!.id },
      { kind: "scope", id: second!.id },
    ],
  });
  const restored = ok(WorldExecution.open([JSON.parse(ok(execution.export(worldId(world))))]));
  expect(restored.read(worldId(world))?.document).toEqual(unlinked.document);
  const unlink = { kind: "unlink", id: second!.id } as const;
  const remove = { kind: "delete", id: nodeId("tip") } as const;
  const before = execution.read(worldId(world));
  const publications: number[] = [];
  const unsubscribe = execution.observe(worldId(world), ({ revision }) =>
    publications.push(revision),
  );
  expect(prepare(unlink, remove, attach)).toMatchObject({ reason: "identity", detail: "tip" });
  expect(prepare(unlink, remove, { kind: "place", node: node("tip") })).toMatchObject({
    reason: "identity",
  });
  expect(execution.read(worldId(world))).toBe(before);
  await Promise.resolve();
  expect(publications).toEqual([]);
  const removed = ok(ok(execution.commit(ok(prepare(unlink, remove))))[0]);
  await Promise.resolve();
  expect(publications).toEqual([unlinked.revision + 1]);
  expect(removed.poses).toEqual(linked.poses.filter(({ id }) => id === "base"));
  expect(removed.document.edges).toEqual([]);
  unsubscribe();
  const reattached = ok(
    ok(execution.commit(ok(prepare({ kind: "place", node: node("tip") }, attach))))[0],
  );
  expect(reattached.document.edges[0]!.id).not.toBe(second!.id);
});

test("deletion identifies child, path, entrance, and local frame dependencies", () => {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [node("frame"), node("child", 0, "frame"), node("a"), node("b")],
        paths: [
          {
            frame: "frame",
            spec: { start: zero, segments: [{ kind: "line", to: { x: 10, y: 0 } }] },
            anchors: [{ id: "end", at: { kind: "proportion", value: 1 }, policy: "reject" }],
          },
        ],
        edges: [
          {
            kind: "alignment",
            id: "axis-reference",
            a: anchor("a"),
            b: anchor("b"),
            axis: { kind: "local", coordinate: "x", frame: "frame" },
          },
        ],
        entrances: [
          {
            id: "lookout",
            object: "frame",
            destination: "destination",
            point: zero,
            focus: zero,
            zoom: 1,
            radius: 10,
            apertureRadius: 10,
          },
        ],
      },
      emptyWorld("destination"),
    ]),
  );
  const before = execution.read(worldId(world));
  expect(
    execution.prepare([{ world, edits: [{ kind: "delete", id: nodeId("frame") }] }]),
  ).toMatchObject({
    reason: "dependency",
    blockers: [
      { kind: "frame", id: "axis-reference" },
      { kind: "path", id: "frame" },
      { kind: "entrance", id: "lookout" },
      { kind: "child", id: "child" },
    ],
  });
  expect(
    execution.prepare([{ world, edits: [{ kind: "delete", id: nodeId("end") }] }]),
  ).toMatchObject({
    reason: "authority",
  });
  expect(execution.read(worldId(world))).toBe(before);
});

test("v2 validates relationship identities and allocation; v1 is explicitly retired", () => {
  const execution = ok(
    WorldExecution.open([{ ...emptyWorld(world), nodes: [node("base"), node("tip")] }]),
  );
  const linked = ok(ok(execution.commit(ok(execution.prepare([{ world, edits: [attach] }]))))[0]);
  const [edge] = linked.document.edges;
  for (const invalid of [
    { ...linked.document, edges: [edge, edge] },
    { ...linked.document, nextRelation: 1 },
    { ...linked.document, edges: [{ ...edge, id: "@relation/01" }] },
  ]) {
    expect(execution.prepareRestore(worldId(world), JSON.stringify(invalid))).toMatchObject({
      reason: "identity",
    });
  }
  expect(
    execution.prepareRestore(worldId(world), JSON.stringify({ ...linked.document, version: 1 })),
  ).toMatchObject({
    reason: "document-version",
  });
  expect(execution.read(worldId(world))).toBe(linked);
});
