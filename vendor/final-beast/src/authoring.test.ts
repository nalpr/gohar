import {
  relationshipId,
  revision,
  allocation,
  explain,
  nodeId,
  worldId,
  type NodeId,
  type WorldId,
} from "./contracts";
import { expect, test } from "bun:test";
import { Authoring, grant, type Candidate, type Grant } from "./authoring";
import { spanDocument } from "./span-fixture";
import { transformAt, zero } from "./spatial-affine";
import { emptyWorld, WorldRejected, type WorldDocument } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}
const tick = () => Promise.resolve();

const world = worldId("distribution-world");
const node = (id: string, x: number) => ({
  id: nodeId(id),
  kind: "part",
  parent: null,
  pose: transformAt(x, 0),
});
const anchor = (id: string) => ({ node: nodeId(id), scope: nodeId(id), point: zero });
const distribution = (gaps: number | readonly number[]): WorldDocument["edges"][number] => ({
  id: relationshipId("@relation/1"),
  kind: "distribution",
  anchors: [anchor("a"), anchor("b"), anchor("c")],
  axis: { kind: "world", coordinate: "x" },
  spacing: { kind: "fixed", gaps },
});

test("a throwing observer cannot suppress delivery to later subscribers", async () => {
  const execution = ok(WorldExecution.open([emptyWorld("a"), emptyWorld("b")]));
  const seen: string[] = [];
  execution.observe(worldId("a"), () => {
    seen.push("first");
    throw new Error("consumer defect");
  });
  execution.observe(worldId("a"), () => seen.push("second"));
  execution.observe(worldId("b"), () => seen.push("other-world"));
  const prepared = ok(
    execution.prepare([
      { world: worldId("a"), edits: [{ kind: "area-policy", policy: "capped-sum" }] },
      { world: worldId("b"), edits: [{ kind: "area-policy", policy: "capped-sum" }] },
    ]),
  );
  expect(ok(execution.commit(prepared)).map(({ revision }) => revision)).toEqual([
    revision(1),
    revision(1),
  ]);
  await tick();
  expect(seen).toEqual(["first", "second", "other-world"]);
  expect(execution.read(worldId("a"))!.revision).toBe(revision(1));
});

test("re-registering the same callback cannot inherit an earlier delivery", async () => {
  const execution = ok(WorldExecution.open([emptyWorld("a")]));
  const seen: number[] = [];
  const receive = (snapshot: { revision: number }) => seen.push(snapshot.revision);
  const stop = execution.observe(worldId("a"), receive);
  stop();
  execution.observe(worldId("a"), receive);
  ok(
    execution.commit(
      ok(
        execution.prepare([
          { world: worldId("a"), edits: [{ kind: "area-policy", policy: "capped-sum" }] },
        ]),
      ),
    ),
  );
  await tick();
  expect(seen).toEqual([1]);
});

test("one malformed distribution reports the same blocker through revision and restore", () => {
  const document: WorldDocument = {
    ...emptyWorld(world),
    nodes: [node("a", 0), node("b", 10), node("c", 20)],
    edges: [distribution(10)],
    nextRelation: allocation(2),
  };
  const execution = ok(WorldExecution.open([document]));
  const base = execution.read(worldId(world))!;
  const authoring = new Authoring(execution);
  const malformed = {
    ...distribution([10]),
    id: relationshipId("@relation/1"),
  } as WorldDocument["edges"][number];
  const edited = authoring.stageStructural(
    { world, edits: [{ kind: "revise-relationship", edge: malformed }] },
    grant(world, ["a", "b", "c"]),
    base,
  );
  expect(edited).toMatchObject({ reason: "relationship", detail: "distribution" });
  expect((edited as WorldRejected).blockers).toEqual([{ kind: "relationship", id: "@relation/1" }]);
  expect(execution.read(worldId(world))).toBe(base);

  const restored = execution.prepareRestore(
    worldId(world),
    JSON.stringify({ ...document, edges: [malformed] }),
  );
  expect(restored).toMatchObject({ reason: "relationship", detail: "distribution" });
  expect((restored as WorldRejected).blockers).toEqual([
    { kind: "relationship", id: "@relation/1" },
  ]);
  expect(execution.read(worldId(world))).toBe(base);
});

test("a candidate cannot be fabricated at compile time", () => {
  const forged = { invocation: {}, preview: {}, steps: [] };
  // @ts-expect-error a Candidate carries private publication authority
  const candidate: Candidate = forged;
  expect(typeof candidate).toBe("object");
});

test("a compound arrangement still rejects duplicate members", () => {
  const document: WorldDocument = {
    ...emptyWorld("arrangement-test"),
    nodes: [node("left", 0), node("middle", 10), node("right", 20), node("row", 0)],
  };
  const execution = ok(WorldExecution.open([document]));
  const authoring = new Authoring(execution);
  const operation = {
    id: "test.planter-row",
    version: 1,
    steps: [
      {
        kind: "arrange",
        distribution: {
          anchors: [{ node: "left" }, { node: "middle" }, { node: "right" }],
          axis: { kind: "world", coordinate: "x" },
          spacing: { kind: "equal" },
        },
        alignments: [],
        references: [{ node: "left" }],
      },
      { kind: "group", group: "row", members: ["left", "middle", "right"] },
    ],
  } as const;
  const compiled = ok(
    authoring.compile(operation, grant("arrangement-test", ["left", "middle", "right", "row"])),
  );
  const duplicate = compiled.stage({
    world: "arrangement-test",
    targets: {
      left: "left",
      middle: "left",
      right: "right",
      row: "row",
    },
    points: {},
  });
  expect(duplicate).toMatchObject({
    reason: "operation",
    detail: "Distribution anchors must be distinct",
  });
});

test("identity brands cannot be interchanged, and a grant must be explicit", () => {
  const world: WorldId = worldId("test-span");
  const node: NodeId = nodeId("beam");
  // @ts-expect-error a node identity is not a World identity
  const wrongWorld: WorldId = node;
  // @ts-expect-error a plain object is not a decoded grant
  const forged: Grant = { world: "test-span", nodes: ["beam"] };
  expect(String(world)).toBe("test-span");
  expect(String(node)).toBe("beam");
  expect(String(wrongWorld)).toBe("beam");
  expect(forged.nodes.map(String)).toEqual(["beam"]);
});

test("a staged footprint never authorizes identities missing from the grant", () => {
  const execution = ok(WorldExecution.open([spanDocument()]));
  const authoring = new Authoring(execution);
  const base = execution.read(worldId("test-span"))!;
  const denied = authoring.stageEdits(
    [{ kind: "move", id: nodeId("beam"), edit: { translate: { x: 4, y: 0 } } }],
    grant("test-span", ["beam"]),
    base,
  );
  expect(denied).toMatchObject({ reason: "authority" });
  expect(execution.read(worldId("test-span"))).toBe(base);
  const allowed = authoring.stageEdits(
    [{ kind: "move", id: nodeId("beam"), edit: { translate: { x: 4, y: 0 } } }],
    grant("test-span", ["beam", "lamp", "station"]),
    base,
  );
  expect(allowed).not.toBeInstanceOf(WorldRejected);
});

test("schema diagnostics and binding roles are preserved by the authoring interface", () => {
  const execution = ok(WorldExecution.open([spanDocument()]));
  const authoring = new Authoring(execution);
  const permitted = grant("test-span", ["beam"]);
  const invalid = authoring.compile({ id: "missing.steps", version: 1, steps: [] }, permitted);
  expect(invalid).toMatchObject({ reason: "operation", detail: "definition" });
  expect((invalid as WorldRejected).issues?.length).toBeGreaterThan(0);
  expect(explain(invalid as WorldRejected)).toContain("length of at least 1");

  const compiled = ok(
    authoring.compile(
      {
        id: "roles",
        version: 1,
        steps: [{ kind: "line-end", frame: "deck", end: "to" }],
      },
      permitted,
    ),
  );
  const missing = compiled.stage({ world: "test-span", targets: { deck: "beam" }, points: {} });
  expect(missing).toMatchObject({
    reason: "operation",
    detail: "Unknown point role to",
  });
  const denied = compiled.stage({
    world: "test-span",
    targets: { deck: "missing" },
    points: { to: { x: 3, y: 0 } },
  });
  expect(denied).toMatchObject({ reason: "authority", detail: "missing" });
});
