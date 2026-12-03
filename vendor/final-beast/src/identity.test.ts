import { worldId, allocation, relationshipId, nodeId } from "./contracts";
import { grant } from "./authoring";
import { expect, test } from "bun:test";
import { Authoring } from "./authoring";
import {
  openRail,
  railAnchor,
  railInstance,
  railMount,
  railSet,
  railWorld,
} from "./reusable-rail.proof";
import { transformAt, zero } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

const world = worldId("identity-world");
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
const unlink = (id: string) => ({ kind: "unlink" as const, id: relationshipId(id) });

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing value");
  return value;
}

function execution() {
  const ex = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [node("base", 10), node("tip"), node("other", -10)],
      },
    ]),
  );
  const commit = (edits: Parameters<WorldExecution["prepare"]>[0][number]["edits"]) =>
    ok(ok(ex.commit(ok(ex.prepare([{ world, edits }]))))[0]);
  return { ex, commit };
}

test("relationship identities are not reused after delete and historical restore", () => {
  const { ex, commit } = execution();
  const first = commit([attach("base", "tip")]);
  const firstId = first.document.edges[0]!.id;
  commit([unlink(firstId)]);
  const older = ok(ex.export(worldId(world)));
  const second = commit([attach("other", "tip")]);
  const secondId = second.document.edges[0]!.id;
  commit([unlink(secondId)]);
  expect(firstId).not.toBe(secondId);

  ok(ex.commit(ok(ex.prepareRestore(worldId(world), older))));
  expect(ex.read(worldId(world))!.document.nextRelation).toBeGreaterThanOrEqual(3);
  const third = commit([attach("base", "tip")]);
  const thirdId = third.document.edges[0]!.id;
  expect(thirdId).not.toBe(firstId);
  expect(thirdId).not.toBe(secondId);
  expect(ex.prepare([{ world, edits: [unlink(secondId)] }])).toMatchObject({
    reason: "identity",
  });
});

test("discarded and rejected candidates do not advance relationship allocation", () => {
  const { ex } = execution();
  const operations = new Authoring(ex);
  const base = ok(ex.read(worldId(world)));
  const permitted = grant(world, ["base", "tip"]);
  const staged = ok(
    operations.stageStructural({ world, edits: [attach("base", "tip")] }, permitted, base),
  );
  expect(staged.preview.document.nextRelation).toBe(allocation(2));
  operations.discard(staged);
  expect(ex.read(worldId(world))!.document.nextRelation).toBe(allocation(1));

  expect(
    operations.stageStructural(
      { world, edits: [attach("base", "tip")] },
      grant(world, ["base"]),
      base,
    ),
  ).toMatchObject({ reason: "authority", detail: "tip" });
  expect(ex.read(worldId(world))!.document.nextRelation).toBe(allocation(1));

  const candidate = ok(
    operations.stageStructural({ world, edits: [attach("base", "tip")] }, permitted, base),
  );
  const linked = ok(operations.commit(candidate));
  expect(linked.document.edges[0]!.id).toBe(relationshipId("@relation/1"));
  expect(linked.document.nextRelation).toBe(allocation(2));
});

test("document round trips preserve relationship and member identities", () => {
  const { ex, commit } = execution();
  const linked = commit([attach("base", "tip")]);
  const text = ok(ex.export(worldId(world)));
  const reopened = ok(WorldExecution.open([JSON.parse(text)]));
  expect(reopened.read(worldId(world))!.document).toEqual(linked.document);
  const edge = linked.document.edges[0]!.id;
  const removed = ok(
    ok(reopened.commit(ok(reopened.prepare([{ world, edits: [unlink(edge)] }]))))[0],
  );
  expect(removed.document.edges).toEqual([]);
});

test("recreated reusable instances allocate fresh member identities", () => {
  const ex = ok(openRail());
  const empty = ok(ex.export(worldId(railWorld)));
  const mount = () =>
    ok(
      ok(
        ex.commit(
          ok(
            ex.prepare([
              {
                world: worldId(railWorld),
                edits: [{ kind: "reusable", command: railMount, grant: [railInstance] }],
              },
            ]),
          ),
        ),
      )[0],
    );
  const first = mount();
  const firstMembers = [0, 1, 2].map((index) => ok(railAnchor(first, "marker", index)).node);
  ok(ex.commit(ok(ex.prepareRestore(worldId(railWorld), empty))));
  expect(ex.read(worldId(railWorld))!.document.reusables).toBeUndefined();
  const second = mount();
  const secondMembers = [0, 1, 2].map((index) => ok(railAnchor(second, "marker", index)).node);
  expect(secondMembers.filter((id) => firstMembers.includes(id))).toEqual([]);
  expect(second.document.reusables!.instances[0]!.nextMember).toBeGreaterThan(
    first.document.reusables!.instances[0]!.nextMember,
  );
});

test("a restored present instance keeps its live member high-water", () => {
  const ex = ok(openRail());
  const mount = () =>
    ok(
      ok(
        ex.commit(
          ok(
            ex.prepare([
              {
                world: worldId(railWorld),
                edits: [{ kind: "reusable", command: railMount, grant: [railInstance] }],
              },
            ]),
          ),
        ),
      )[0],
    );
  const set = (value: number) =>
    ok(
      ok(
        ex.commit(
          ok(
            ex.prepare([
              {
                world: worldId(railWorld),
                edits: [
                  {
                    kind: "reusable",
                    command: railSet({ id: "count", value }),
                    grant: [railInstance],
                  },
                ],
              },
            ]),
          ),
        ),
      )[0],
    );
  mount();
  const before = ok(ex.export(worldId(railWorld)));
  set(0);
  const grown = set(1);
  const deleted = ok(railAnchor(grown, "marker", 0)).node;
  expect(deleted).toBe(nodeId('@reusable/["support",["track"],"serial",4]'));
  ok(ex.commit(ok(ex.prepareRestore(worldId(railWorld), before))));
  expect(ex.read(worldId(railWorld))!.document.reusables!.instances[0]!.nextMember).toBe(
    allocation(5),
  );
  set(2);
  const returned = set(3);
  expect(ok(railAnchor(returned, "marker", 2)).node).not.toBe(deleted);
});

test("intrinsically inconsistent allocation still rejects before the live floor", () => {
  const ex = ok(openRail());
  ok(
    ok(
      ex.commit(
        ok(
          ex.prepare([
            {
              world: worldId(railWorld),
              edits: [{ kind: "reusable", command: railMount, grant: [railInstance] }],
            },
          ]),
        ),
      ),
    )[0],
  );
  const text = ok(ex.export(worldId(railWorld)));
  const document = JSON.parse(text);
  document.reusables.instances[0].nextMember = 1;
  const result = ex.prepareRestore(worldId(railWorld), JSON.stringify(document));
  expect(result).toBeInstanceOf(WorldRejected);
  expect(result).toMatchObject({ reason: "reusable" });
  expect(ex.read(worldId(railWorld))!.document).toEqual(JSON.parse(text));
});
