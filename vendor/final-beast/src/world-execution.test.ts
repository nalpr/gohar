import { worldId, nodeId, revision } from "./contracts";
import { expect, test } from "bun:test";
import { spanCommand, spanGrant, spanDocument, extendSpan } from "./span-fixture";
import { Authoring } from "./authoring";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { transformAt, zero } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { runScheduled, WorldExecution, type ScheduledEdit } from "./world-execution";

function ok<A>(entry: A | WorldRejected): A {
  if (entry instanceof WorldRejected) throw entry;
  return entry;
}

const span = spanDocument("span");

const move = (id: string, x: number): ConstructionEdit => ({
  kind: "move",
  id: nodeId(id),
  edit: { translate: { x, y: 0 } },
});
const reason = (result: unknown) => (result instanceof WorldRejected ? result.reason : undefined);

test("nested reparent and path reflow stage together, with no writes during preview", () => {
  const execution = ok(WorldExecution.open([span]));
  const before = execution.read(worldId("span"))!;
  const operations = new Authoring(execution);
  const proposal = ok(operations.begin(extendSpan, spanGrant("span"), spanCommand("span")));
  expect(execution.read(worldId("span"))).toBe(before);
  expect(constructionPoint(proposal.preview, nodeId("lamp"), zero)).toEqual({ x: 11, y: 0 });
  expect(proposal.preview.document.nodes.find(({ id }) => id === "beam")?.parent).toBe(
    nodeId("deck-assembly"),
  );
  const after = ok(operations.commit(proposal));
  expect(after!.revision).toBe(revision(1));
  expect(after!.document.nodes.some(({ id }) => id === "station")).toBe(false);
  expect(Object.isFrozen(after!.document.nodes[0]!.pose.scale)).toBe(true);
  expect(reason(operations.commit(proposal))).toBe("proposal");
});

test("disjoint preparations succeed, read revisions reject stale and late failure publishes neither World", () => {
  const other = { ...span, id: "other" as typeof span.id };
  const execution = ok(WorldExecution.open([span, other]));
  const proposal = ok(execution.prepare([{ world: worldId("span"), edits: [move("beam", 7)] }]));
  const disjoint = ok(execution.prepare([{ world: worldId("other"), edits: [move("beam", 3)] }]));
  const stale = ok(
    execution.prepare([{ world: worldId("span"), edits: [move("beam", 8)] }], [worldId("other")]),
  );
  ok(execution.commit(disjoint));
  ok(execution.commit(proposal));
  expect(reason(execution.commit(stale))).toBe("stale");
  const a = execution.read(worldId("span"));
  const b = execution.read(worldId("other"));
  expect(
    reason(
      execution.prepare([
        { world: worldId("span"), edits: [move("beam", 7)] },
        { world: worldId("other"), edits: [move("absent", 3)] },
      ]),
    ),
  ).toBe("identity");
  expect(execution.read(worldId("span"))).toBe(a);
  expect(execution.read(worldId("other"))).toBe(b);
  const both = ok(
    execution.prepare([
      { world: worldId("span"), edits: [move("beam", 7)] },
      { world: worldId("other"), edits: [move("beam", 3)] },
    ]),
  );
  const results = ok(execution.commit(both));
  expect(results).toEqual([execution.read(worldId("span"))!, execution.read(worldId("other"))!]);
  expect(results.map(({ revision }) => revision)).toEqual([revision(2), revision(2)]);
});

test("restore rejects malformed, cyclic, inconsistent, and late-invalid Worlds before publication", () => {
  const execution = ok(WorldExecution.open([span]));
  const before = execution.read(worldId("span"));
  const data = before!.document;
  const [a, b] = data.nodes;
  const [path] = data.paths;
  const bad = [
    [{ ...data, nodes: [{ ...a, pose: { ...a!.pose, rotation: "oops" } }, b] }, "document"],
    [
      {
        ...data,
        nodes: [
          { ...a, parent: b!.id },
          { ...b, parent: a!.id },
        ],
      },
      "hierarchy",
    ],
    [{ ...data, nodes: [{ ...a, parent: "missing" }, b] }, "identity"],
    [{ ...data, nodes: [a, { ...b, pose: transformAt(50, 0) }] }, "relationship"],
    [
      {
        ...data,
        paths: [
          {
            ...path,
            anchors: [{ id: "station", at: { kind: "distance", value: 999 }, policy: "reject" }],
          },
        ],
      },
      "path",
    ],
    [{ ...data, version: 1 }, "document-version"],
  ] as const;
  for (const [invalid, expected] of bad) {
    expect(reason(execution.prepareRestore(worldId("span"), JSON.stringify(invalid)))).toBe(
      expected,
    );
    expect(execution.read(worldId("span"))).toBe(before);
  }
  const json = ok(execution.export(worldId("span")));
  ok(
    execution.commit(ok(execution.prepare([{ world: worldId("span"), edits: [move("beam", 9)] }]))),
  );
  ok(execution.commit(ok(execution.prepareRestore(worldId("span"), json))));
  expect(execution.read(worldId("span"))!.revision).toBe(revision(2));
  expect(execution.read(worldId("span"))!.document).toEqual(data);
});

test("ordered state-changing events and rejections are independent of input and render cadence", () => {
  const execution = () => ok(WorldExecution.open([span]));
  const events: ScheduledEdit[] = [
    { tick: 1, order: 2, changes: [{ world: worldId("span"), edits: [move("beam", 3)] }] },
    { tick: 1, order: 1, changes: [{ world: worldId("span"), edits: [move("missing", 3)] }] },
    { tick: 2, order: 0, changes: [{ world: worldId("span"), edits: [move("beam", 7)] }] },
  ];
  const a = execution(),
    b = execution();
  const once = ok(runScheduled(a, events));
  const early = ok(runScheduled(b, events.slice(0, 2).toReversed()));
  for (let frame = 0; frame < 120; frame++) b.read(worldId("span"));
  const late = ok(runScheduled(b, events.slice(2)));
  expect(once).toEqual([...early, ...late]);
  expect(once.map(({ outcome }) => reason(outcome))).toEqual(["identity", undefined, undefined]);
  expect(a.read(worldId("span"))).toEqual(b.read(worldId("span")));
  expect(reason(runScheduled(a, [events[0]!, events[0]!]))).toBe("schedule");
});

test("World documents resolve stable cyclic entrance references without duplicating state", () => {
  const door = (id: string, destination: string) => ({
    id,
    destination,
    object: "beam",
    point: zero,
    focus: zero,
    zoom: 1,
    radius: 40,
    apertureRadius: 30,
  });
  const a = { ...span, entrances: [door("to-b", "other")] };
  const b = { ...span, id: "other" as typeof span.id, entrances: [door("to-a", "span")] };
  expect(reason(WorldExecution.open([a]))).toBe("entrance");
  const execution = ok(WorldExecution.open([a, b, emptyWorld("unrelated")]));
  const staged = ok(
    execution.prepareRestore(worldId("span"), ok(execution.export(worldId("span")))),
  );
  const untouched = execution.read(worldId("other"));
  ok(execution.commit(staged));
  expect(execution.read(worldId("other"))).toBe(untouched);
  expect(execution.read(worldId("span"))!.document.entrances).toMatchObject(a.entrances);
});
