import { worldId, nodeId } from "./contracts";
import { grant } from "./authoring";
import { expect, test } from "bun:test";
import { Authoring } from "./authoring";
import {
  openRail,
  ordinaryAnchor,
  railAnchor,
  railInstance,
  railMount,
  railWorld,
} from "./reusable-rail.proof";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

const world = worldId("relationship-world");
const node = (id: string, x = 0) => ({
  id: nodeId(id),
  kind: "part",
  parent: null,
  pose: transformAt(x, 0),
});
const anchor = (id: string) => ({ node: nodeId(id), scope: nodeId(id), point: zero });
const attach = (a: string, b: string) => ({
  kind: "attach" as const,
  a: anchor(a),
  b: anchor(b),
});
const point = (x: number, y: number) => ({ x, y });

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing value");
  return value;
}

function execution(nodes = [node("base", 10), node("tip"), node("other", 40)]) {
  const ex = ok(WorldExecution.open([{ ...emptyWorld(world), nodes }]));
  const read = () => ok(ex.read(worldId(world)));
  const prepare = (edits: readonly ConstructionEdit[]) => ex.prepare([{ world, edits }]);
  const commit = (edits: readonly ConstructionEdit[]) => ok(ok(ex.commit(ok(prepare(edits))))[0]);
  return { ex, read, prepare, commit };
}

test("endpoint rebinding preserves relationship identity and keeps the reference stationary", () => {
  const { read, commit } = execution();
  const linked = commit([attach("tip", "base")]);
  const edge = linked.document.edges[0]!;
  if (edge.kind !== "attachment") throw Error("expected an attachment");
  const revised = commit([{ kind: "revise-relationship", edge: { ...edge, b: anchor("other") } }]);
  expect(revised.document.edges).toHaveLength(1);
  expect(revised.document.edges[0]!.id).toBe(edge.id);
  expect(constructionPoint(revised, nodeId("tip"), zero)).toEqual(point(40, 0));
  expect(constructionPoint(revised, nodeId("base"), zero)).toEqual(point(10, 0));
  expect(read().document).toEqual(revised.document);
});

test("a relationship parameter edit preserves identity and changes geometry atomically", () => {
  const { commit } = execution([node("a"), node("b", 10), node("c", 20)]);
  const linked = commit([
    {
      kind: "arrange",
      spec: {
        distribution: {
          anchors: [anchor("a"), anchor("b"), anchor("c")],
          axis: { kind: "world", coordinate: "x" },
          spacing: { kind: "fixed", gaps: 10 },
        },
        alignments: [],
        references: [anchor("a")],
      },
    },
  ]);
  const edge = linked.document.edges[0]!;
  if (edge.kind !== "distribution") throw Error("expected a distribution");
  const revised = commit([
    {
      kind: "revise-relationship",
      edge: { ...edge, spacing: { kind: "fixed", gaps: 20 } },
    },
  ]);
  expect(revised.document.edges[0]!.id).toBe(edge.id);
  const a = ok(constructionPoint(revised, nodeId("a"), zero)).x;
  const b = ok(constructionPoint(revised, nodeId("b"), zero)).x;
  const c = ok(constructionPoint(revised, nodeId("c"), zero)).x;
  expect(b - a).toBeCloseTo(20);
  expect(c - b).toBeCloseTo(20);
});

test("a semantic type change is not an edit and requires a new identity", () => {
  const { prepare, commit } = execution();
  const linked = commit([attach("tip", "base")]);
  const edge = linked.document.edges[0]!;
  expect(
    prepare([
      {
        kind: "revise-relationship",
        edge: {
          id: edge.id,
          kind: "alignment",
          a: anchor("tip"),
          b: anchor("base"),
          axis: { kind: "world", coordinate: "x" },
        },
      },
    ]),
  ).toMatchObject({ reason: "identity" });
  const unlinked = commit([{ kind: "unlink", id: edge.id }]);
  expect(unlinked.document.edges).toEqual([]);
  const reattached = commit([attach("tip", "base")]);
  expect(reattached.document.edges[0]!.id).not.toBe(edge.id);
});

test("revise uses the same direct and indirect grants, stale and review semantics", () => {
  const { ex, read } = execution();
  const operations = new Authoring(ex);
  const base = read();
  const permitted = grant(world, ["base", "tip", "other"]);
  const attached = ok(
    operations.commit(
      ok(operations.stageStructural({ world, edits: [attach("tip", "base")] }, permitted, base)),
    ),
  );
  const edge = attached.document.edges[0]!;
  expect(
    operations.stageStructural(
      {
        world,
        edits: [{ kind: "revise-relationship", edge: { ...edge, b: anchor("other") } }],
      },
      grant(world, ["tip", "other"]),
      attached,
    ),
  ).toMatchObject({ reason: "authority", detail: "base" });

  const valid = ok(
    operations.stageStructural(
      {
        world,
        edits: [{ kind: "revise-relationship", edge: { ...edge, b: anchor("other") } }],
      },
      permitted,
      attached,
    ),
  );
  const revised = ok(operations.commit(valid));
  expect(revised.document.edges[0]!.id).toBe(edge.id);
  expect(constructionPoint(revised, nodeId("tip"), zero)).toEqual(point(40, 0));

  const staleCandidate = ok(
    operations.stageStructural(
      {
        world,
        edits: [{ kind: "revise-relationship", edge: { ...edge, b: anchor("base") } }],
      },
      permitted,
      revised,
    ),
  );
  const moved = ok(
    ok(
      ex.commit(
        ok(
          ex.prepare([
            {
              world,
              edits: [{ kind: "move", id: nodeId("base"), edit: { translate: point(1, 0) } }],
            },
          ]),
        ),
      ),
    )[0],
  );
  expect(operations.commit(staleCandidate)).toMatchObject({ reason: "stale" });
  expect(read()).toBe(moved);
});

test("a conflicting revise writes neither edge nor poses", () => {
  const { ex, read, prepare } = execution([node("a"), node("b", 10), node("c", 20)]);
  const linked = ok(
    ok(
      ex.commit(
        ok(
          ex.prepare([
            {
              world,
              edits: [
                {
                  kind: "arrange",
                  spec: {
                    distribution: {
                      anchors: [anchor("a"), anchor("b"), anchor("c")],
                      axis: { kind: "world", coordinate: "x" },
                      spacing: { kind: "fixed", gaps: 10 },
                    },
                    alignments: [
                      {
                        a: anchor("a"),
                        b: anchor("b"),
                        axis: { kind: "world", coordinate: "y" },
                      },
                    ],
                    references: [anchor("a")],
                    persist: { alignments: true },
                  },
                },
              ],
            },
          ]),
        ),
      ),
    )[0],
  );
  const alignment = linked.document.edges.find(({ kind }) => kind === "alignment")!;
  if (alignment.kind !== "alignment") throw Error("expected an alignment");
  expect(
    prepare([
      {
        kind: "revise-relationship",
        edge: { ...alignment, axis: { kind: "world", coordinate: "x" } },
      },
    ]),
  ).toMatchObject({ reason: "relationship", relationship: { reason: "conflict" } });
  expect(read()).toBe(linked);
});

test("revise that releases a reusable scope applies the placement contract", () => {
  const ex = ok(openRail());
  const commit = (edits: readonly ConstructionEdit[]) =>
    ok(ok(ex.commit(ok(ex.prepare([{ world: worldId(railWorld), edits }]))))[0]);
  const mounted = commit([{ kind: "reusable", command: railMount, grant: [railInstance] }]);
  const origin = ok(railAnchor(mounted, "origin"));
  const attached = commit([{ kind: "attach", a: origin, b: ordinaryAnchor("stop") }]);
  const edge = attached.document.edges.at(-1)!;
  if (edge.kind !== "attachment") throw Error("expected an attachment");
  const names = ["track", "trolley", "a", "b", "c"].map((name) =>
    nodeId(`@reusable/["support",["track"],"node","${name}"]`),
  );
  const revise = {
    kind: "revise-relationship" as const,
    edge: { ...edge, a: ordinaryAnchor("clip") },
  };
  const rejected = ex.prepare([{ world: worldId(railWorld), edits: [revise] }]);
  expect(rejected).toBeInstanceOf(WorldRejected);
  expect((rejected as WorldRejected).blockers).toEqual(
    names.map((id) => ({ kind: "placement", id })),
  );
  const revised = commit([{ ...revise, retain: names }]);
  expect(revised.document.edges.at(-1)!.id).toBe(edge.id);
  expect(new Set(revised.document.reusables?.instances[0]?.placements)).toEqual(new Set(names));
  expect(constructionPoint(revised, origin.node, origin.point)).toEqual(point(80, 20));
});
