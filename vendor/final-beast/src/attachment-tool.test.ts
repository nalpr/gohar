import { nodeId, worldId, revision } from "./contracts";
import { grant } from "./authoring";
import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { hitAttachmentAnchor, openAttachmentTool, type AttachmentTargets } from "./attachment-tool";
import { Authoring } from "./authoring";
import { createObservationSessions } from "./observation-session";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint, type ConstructionEdit } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

const id = "nested-fixture";
const node = (id: string, x: number, y: number, parent: string | null = null) => ({
  id,
  parent,
  kind: "part",
  pose: transformAt(x, y),
});
const targets = [
  {
    kind: "anchor",
    id: "eye",
    anchor: { node: nodeId("eye"), scope: nodeId("beam"), point: { x: 2, y: 7 } },
    worldRadius: 4,
  },
  {
    kind: "anchor",
    id: "latch",
    anchor: { node: nodeId("latch"), scope: nodeId("latch"), point: { x: -3, y: 3 } },
    worldRadius: 4,
  },
] as const satisfies AttachmentTargets;
const pair = { moving: "eye", reference: "latch" };

function ok<T>(value: T): Exclude<T, Error | undefined>;
function ok(value: unknown) {
  if (value instanceof Error || value === undefined) throw value ?? Error("missing value");
  return value;
}
function fixture() {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(id),
        nodes: [node("beam", -30, 11), node("eye", 10, 17, "beam"), node("latch", 49, 5)],
      },
    ]),
  );
  const operations = new Authoring(execution);
  const read = () => ok(execution.read(worldId(id)));
  const base = read();
  const sessions = createObservationSessions(worldId(id));
  const permitted = grant(id, ["eye", "beam", "latch"]);
  const input = {
    base,
    read,
    ...operations.reviewed(permitted),
    targets,
    authorize: () => sessions.authorize(sessions.home.foreground, "interact"),
  };
  return { execution, operations, read, base, sessions, grant: permitted, input };
}

test("resolve declared offsets, preview a nested attachment and confirm the exact candidate", async () => {
  const { execution, read, base, input } = fixture();
  const revisions: number[] = [];
  const unsubscribe = execution.observe(worldId(id), ({ revision }) => revisions.push(revision));
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const tool = yield* openAttachmentTool(input);
        expect(tool.hit({ x: -18, y: 35 })).toMatchObject({
          kind: "anchor",
          target: { id: "eye" },
        });
        expect(tool.hit({ x: -20, y: 28 })).toEqual({ kind: "none" });
        expect(
          hitAttachmentAnchor([tool.targets[0]!, { ...tool.targets[0]!, id: "near" }], {
            x: -18,
            y: 35,
          }),
        ).toEqual({ kind: "ambiguous", ids: ["eye", "near"] });
        const ticket = ok(tool.preview(pair));
        expect(read()).toBe(base);
        expect(ticket.view.document.edges).toHaveLength(1);
        expect(constructionPoint(ticket.view, nodeId("eye"), targets[0].anchor.point)).toEqual({
          x: 46,
          y: 8,
        });
        expect(constructionPoint(ticket.view, nodeId("latch"), zero)).toEqual(
          constructionPoint(base, nodeId("latch"), zero),
        );
        expect(tool.confirm(ticket)).toBeUndefined();
        expect(read().document).toBe(ticket.view.document);
        expect(tool.confirm(ticket)).toMatchObject({ reason: "proposal" });
      }),
    ),
  );
  expect(revisions).toEqual([1]);
  unsubscribe();
});

test("invalid, superseded, stale, cancelled, unauthorized and scope-closed reviews never publish", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read, base, input, sessions } = fixture();
        const denied = yield* Effect.result(
          openAttachmentTool({
            ...input,
            authorize: () =>
              sessions.authorize(
                sessions.observations.secondary("inspect", { x: 0, y: 0, zoom: 1 })!,
                "interact",
              ),
          }),
        );
        expect(denied).toMatchObject({
          _tag: "Failure",
          failure: { reason: "authority", detail: "read-only" },
        });
        const separatelyDenied = yield* openAttachmentTool({
          ...input,
          ...new Authoring(execution).reviewed(grant(id, ["eye", "latch"])),
        });
        expect(separatelyDenied.preview(pair)).toMatchObject({
          reason: "authority",
          detail: "beam",
        });
        const tool = yield* openAttachmentTool(input);
        expect(tool.preview({ ...pair, reference: "missing" })).toMatchObject({
          reason: "identity",
          detail: "missing",
        });
        const earlier = ok(tool.preview(pair));
        ok(tool.preview(pair));
        expect(tool.confirm(earlier)).toMatchObject({ reason: "proposal" });
        const cancelled = yield* openAttachmentTool(input);
        const cancelledTicket = ok(cancelled.preview(pair));
        cancelled.cancel();
        expect(cancelled.confirm(cancelledTicket)).toMatchObject({ reason: "proposal" });
        const scope = yield* Scope.fork(yield* Effect.scope);
        const soonClosed = yield* Scope.provide(openAttachmentTool(input), scope);
        const closedTicket = ok(soonClosed.preview(pair));
        yield* Scope.close(scope, Exit.void);
        expect(soonClosed.confirm(closedTicket)).toMatchObject({ reason: "proposal" });
        const losingVisit = yield* openAttachmentTool(input);
        const visitTicket = ok(losingVisit.preview(pair));
        sessions.suspend();
        expect(losingVisit.confirm(visitTicket)).toMatchObject({
          reason: "authority",
          detail: "inactive",
        });
        sessions.resume(sessions.home);
        expect(read()).toBe(base);
        const fresh = yield* openAttachmentTool(input);
        const stale = ok(fresh.preview(pair));
        const change: ConstructionEdit = {
          kind: "move",
          id: nodeId("beam"),
          edit: { translate: { x: 1, y: 0 } },
        };
        ok(execution.commit(ok(execution.prepare([{ world: worldId(id), edits: [change] }]))));
        expect(fresh.confirm(stale)).toMatchObject({ reason: "stale" });
        expect(read().document.edges).toEqual([]);
        expect(read().revision).toBe(revision(1));
      }),
    ),
  );
});

test("structural scope includes stationary participants on unlink, and never accepts malformed edits", () => {
  const { operations, base, grant: permitted, read } = fixture();
  expect(
    operations.stageStructural({ world: id, edits: [{ kind: "typo" }] }, permitted, base),
  ).toMatchObject({ reason: "operation" });
  const staged = ok(
    operations.stageStructural(
      {
        world: id,
        edits: [
          {
            kind: "attach",
            a: targets[0].anchor,
            b: targets[1].anchor,
          },
        ],
      },
      permitted,
      base,
    ),
  );
  const linked = ok(operations.commit(staged));
  const unlink = { world: id, edits: [{ kind: "unlink", id: linked.document.edges[0]!.id }] };
  expect(operations.stageStructural(unlink, grant(id, ["beam", "eye"]), linked)).toMatchObject({
    reason: "authority",
    detail: "latch",
  });
  const removed = ok(operations.commit(ok(operations.stageStructural(unlink, permitted, linked))));
  expect(removed.poses).toEqual(linked.poses);
  expect(removed.document.edges).toEqual([]);
  expect(read()).toBe(removed);
  expect(operations.stageStructural(unlink, permitted, linked)).toBeInstanceOf(WorldRejected);
});
