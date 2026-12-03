import { expect, test } from "bun:test";
import { Authoring, grant } from "./authoring";
import { areaId, nodeId, relationshipId, worldId } from "./contracts";
import { RelationshipParticipants } from "./relationship-participants";
import { captureSelection, resolveSelection, selectionId } from "./selection";
import type { SemanticTarget } from "./semantic-query";
import { identityAffine, transformAt, zero } from "./spatial-affine";
import { emptyWorld, WorldRejected, type WorldDocument } from "./world-document";
import { checkpoint, WorldExecution } from "./world-execution";

const rig = worldId("rig");
const feed = worldId("feed");
const roster = selectionId("inside guide");
const row = relationshipId("ordered row");
const intake = areaId("intake");
const point = (x: number) => ({ x, y: 0 });
const node = (id: string, x: number, kind = "tab") => ({
  id: nodeId(id),
  kind,
  parent: null,
  pose: transformAt(x, 0),
});
const member = (world: typeof rig, id: string): SemanticTarget => ({
  kind: "node",
  world,
  id: nodeId(id),
});
const anchor = (id: string) => ({ node: nodeId(id), scope: nodeId(id), point: zero });
const rosterReference = {
  kind: "named",
  reference: { target: { kind: "selection", world: feed, id: roster } },
} as const;

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}

function documents() {
  const feeder: WorldDocument = {
    ...emptyWorld(feed),
    nodes: [node("one", -10, "marker"), node("two", 10, "marker"), node("three", 60, "marker")],
    areas: [
      {
        id: intake,
        label: "Feeder intake",
        shape: { kind: "rect", x: 0, y: 0, width: 80, height: 20 },
        edge: "inclusive",
        intensity: 1,
      },
    ],
    selections: [
      {
        id: roster,
        query: {
          where: {
            kind: "intersection",
            terms: [
              { kind: "type", name: "marker" },
              {
                kind: "within",
                operand: {
                  kind: "target",
                  reference: { target: { kind: "area", world: feed, id: intake } },
                },
              },
            ],
          },
          order: { kind: "authored" },
        },
      },
    ],
  };
  const assembly: WorldDocument = {
    ...emptyWorld(rig),
    nodes: [node("left", 0), node("middle", 10), node("right", 20)],
    edges: [
      {
        id: row,
        kind: "distribution",
        anchors: [anchor("left"), anchor("middle")],
        axis: { kind: "world", coordinate: "x" },
        spacing: { kind: "fixed", gaps: 10 },
      },
    ],
    relationshipParticipants: [
      new RelationshipParticipants({
        relationship: row,
        selection: { world: feed, id: roster },
        bindings: [
          { target: member(feed, "one"), anchor: anchor("left") },
          { target: member(feed, "two"), anchor: anchor("middle") },
          { target: member(feed, "three"), anchor: anchor("right") },
        ],
      }),
    ],
  };
  return { feeder, assembly };
}

const permission = grant(rig, ["left", "middle", "right"], ["relationship-participants"]);
function edgeMembers(execution: WorldExecution) {
  const edge = execution.read(rig)?.document.edges[0];
  if (edge?.kind === "distribution") return edge.anchors.map(({ node }) => node);
  return [];
}

test("live membership retains the last valid edge, then atomically revalidates under its own grant", async () => {
  const { feeder, assembly } = documents();
  const execution = ok(
    WorldExecution.open([feeder, assembly], { relationshipGrants: [permission] }),
  );
  const auth = new Authoring(execution);
  const { authoring, review } = auth.reviewed(grant(feed, ["two", "three"]));
  const base = execution.read(feed)!;
  const initialOwner = execution.read(rig)!;
  expect(initialOwner.participantStatus?.[0]?.failure).toBeUndefined();
  const hand = review(base);
  const candidate = ok(
    authoring.stageEdits(
      [{ kind: "move", id: nodeId("two"), edit: { translate: point(100) } }],
      base,
    ),
  );
  expect(candidate.worlds.map(({ world }) => world)).toContain(rig);
  expect(execution.read(rig)).toBe(initialOwner);
  const rejectedMembership = ok(hand.preview(() => candidate)!);
  expect(hand.confirm(rejectedMembership)).toBeUndefined();
  expect(edgeMembers(execution)).toEqual([nodeId("left"), nodeId("middle")]);
  expect(execution.read(rig)?.participantStatus?.[0]).toMatchObject({
    relationship: row,
    attempted: [member(feed, "one")],
    failure: { reason: "dependency" },
  });

  const deliveries: string[] = [];
  const stop = execution.reader.observe(feed, () =>
    deliveries.push(edgeMembers(execution).join("/")),
  );
  const recovery = auth.automation(grant(feed, ["three"]));
  ok(
    recovery.apply(
      [{ kind: "move", id: nodeId("three"), edit: { translate: point(-40) } }],
      execution.read(feed)!,
    ),
  );
  await Promise.resolve();
  stop();
  expect(deliveries).toEqual(["left/right"]);
  expect(execution.read(rig)?.participantStatus?.[0]?.failure).toBeUndefined();
  expect(execution.read(rig)?.document.edges[0]?.id).toBe(row);
  const restored = ok(
    WorldExecution.open([
      JSON.parse(ok(execution.export(feed))),
      JSON.parse(ok(execution.export(rig))),
    ]),
  );
  expect(edgeMembers(restored)).toEqual([nodeId("left"), nodeId("right")]);
});

test("unauthorized membership is a conflict; checkpoints cannot publish another World", () => {
  const { feeder, assembly } = documents();
  const execution = ok(
    WorldExecution.open([feeder, assembly], {
      relationshipGrants: [grant(rig, ["left", "middle"], ["relationship-participants"])],
    }),
  );
  const moves = [{ kind: "move", id: nodeId("three"), edit: { translate: point(-40) } }] as const;
  const before = execution.read(feed);
  expect(checkpoint(execution, feed).prepare(moves)).toMatchObject({ reason: "proposal" });
  expect(execution.read(feed)).toBe(before);
  ok(new Authoring(execution).automation(grant(feed, ["three"])).apply(moves, before!));
  expect(edgeMembers(execution)).toEqual([nodeId("left"), nodeId("middle")]);
  expect(execution.read(rig)?.participantStatus?.[0]?.failure).toMatchObject({
    reason: "authority",
    detail: "right",
  });
});

test("an enforced participant cannot be deleted unless the edge is explicitly revised or unlinked", () => {
  const { feeder, assembly } = documents();
  const execution = ok(WorldExecution.open([feeder, assembly]));
  const auth = new Authoring(execution).automation(permission);
  const base = execution.read(rig)!;
  const remove = { kind: "delete", id: nodeId("middle") } as const;
  expect(auth.apply([remove], base)).toMatchObject({ reason: "dependency" });
  expect(execution.read(rig)).toBe(base);
  const updated = ok(auth.apply([{ kind: "unlink", id: row }, remove], base));
  expect(updated.document.edges).toEqual([]);
  expect(updated.document.relationshipParticipants).toBeUndefined();
});

test("dormant participant roles still require permission when removing the binding", () => {
  const { feeder, assembly } = documents();
  const execution = ok(WorldExecution.open([feeder, assembly]));
  const auth = new Authoring(execution).automation(
    grant(rig, ["left", "middle"], ["relationship-participants"]),
  );
  const base = execution.read(rig)!;
  for (const edit of [
    { kind: "unbind-participants", id: row },
    { kind: "unlink", id: row },
  ] as const)
    expect(auth.apply([edit], base)).toMatchObject({ reason: "authority", detail: "right" });
});

test("a membership solve cannot move a pinned collective driver", () => {
  const { feeder, assembly } = documents();
  const execution = ok(
    WorldExecution.open([feeder, assembly], { relationshipGrants: [permission] }),
  );
  const token = ok(
    execution.prepare([
      {
        world: feed,
        edits: [{ kind: "move", id: nodeId("three"), edit: { translate: point(-40) } }],
      },
      {
        world: rig,
        edits: [
          {
            kind: "transform-collective",
            drivers: [nodeId("left"), nodeId("right")],
            intent: { kind: "scale", factor: 2 },
            pivot: zero,
            mapping: identityAffine,
          },
        ],
      },
    ]),
  );
  ok(execution.commit(token));
  expect(edgeMembers(execution)).toEqual([nodeId("left"), nodeId("middle")]);
  expect(execution.read(rig)?.poses.find(({ id }) => id === nodeId("right"))?.matrix.tx).toBe(40);
  expect(execution.read(rig)?.participantStatus?.[0]?.failure).toMatchObject({
    reason: "relationship",
    blockers: [{ kind: "relationship", id: row }],
  });
});

test("a feasible live revision solves with the collective driver pinned", () => {
  const { feeder, assembly } = documents();
  const selected = (id: string) => ({ target: member(feed, id) });
  const world = ok(
    WorldExecution.open(
      [
        { ...feeder, selections: [{ id: roster, members: [selected("one"), selected("two")] }] },
        assembly,
      ],
      { relationshipGrants: [permission] },
    ),
  );
  const authoring = new Authoring(world).automationWorlds([
    grant(feed, [], ["selections"]),
    permission,
  ]);
  const bases = [world.read(feed)!, world.read(rig)!];
  ok(
    authoring.apply(
      [
        {
          world: feed,
          edits: [
            {
              kind: "put-selection",
              selection: {
                id: roster,
                members: [selected("one"), selected("three")],
              },
            },
          ],
        },
        {
          world: rig,
          edits: [
            {
              kind: "transform-collective",
              drivers: [nodeId("left")],
              intent: { kind: "translate", delta: point(1) },
              pivot: zero,
              mapping: identityAffine,
            },
          ],
        },
      ],
      bases,
    ),
  );
  expect(edgeMembers(world)).toEqual([nodeId("left"), nodeId("right")]);
  expect(world.read(rig)?.poses.map(({ id, matrix }) => [id, matrix.tx])).toEqual([
    [nodeId("left"), 1],
    [nodeId("middle"), 11],
    [nodeId("right"), 11],
  ]);
  expect(world.read(rig)?.participantStatus?.[0]?.failure).toBeUndefined();
});

test("deleting an unrelated named anchor cannot retire a participant node role", () => {
  const { feeder, assembly } = documents();
  const world = ok(
    WorldExecution.open([
      feeder,
      {
        ...assembly,
        anchors: [{ id: "left", ...anchor("right") }],
      },
    ]),
  );
  const author = new Authoring(world).automation(permissionWithSelections());
  const next = ok(author.apply([{ kind: "delete-anchor", id: "left" }], world.read(rig)!));
  expect(next.document.relationshipParticipants?.[0]?.bindings[0]?.invalidated).toBeUndefined();
  expect(next.participantStatus?.[0]?.failure).toBeUndefined();
});

function permissionWithSelections() {
  return grant(rig, permission.nodes, ["relationship-participants", "selections"]);
}

test("deletion invalidates exact references across Worlds, before same-name recreation and after export", () => {
  const target = member(rig, "original");
  const source: WorldDocument = {
    ...emptyWorld(feed),
    selections: [
      { id: roster, members: [{ target }] },
      { id: selectionId("follow"), members: [{ target, binding: "name" }] },
    ],
  };
  const assembly = { ...emptyWorld(rig), nodes: [node("original", 3)] };
  const world = ok(WorldExecution.open([source, assembly]));
  const historical = ok(world.export(feed));
  const views = (execution: WorldExecution) => ({
    worlds: [execution.read(feed)!, execution.read(rig)!],
  });
  const captured = captureSelection(views(world), [target]);
  const app = new Authoring(world);
  const local = grant(rig, ["original"]);
  const exact = app.automation(local);
  ok(
    app
      .automationWorlds([local, grant(feed, [], ["selections"])])
      .apply(
        [{ world: rig, edits: [{ kind: "delete", id: nodeId("original") }] }],
        [world.read(rig)!, world.read(feed)!],
      ),
  );
  ok(exact.apply([{ kind: "place", node: node("original", 8) }], world.read(rig)!));
  ok(world.commit(ok(world.prepareRestore(feed, historical))));
  expect(captured.resolve(views(world)).issues[0]).toMatchObject({ kind: "invalidated" });
  const fresh = ok(
    WorldExecution.open([JSON.parse(ok(world.export(feed))), JSON.parse(ok(world.export(rig)))]),
  );
  const named = resolveSelection(views(fresh), rosterReference);
  expect(named.members).toEqual([]);
  expect(named.issues[0]).toMatchObject({ kind: "invalidated" });
  expect(
    resolveSelection(views(fresh), {
      kind: "named",
      reference: { target: { kind: "selection", world: feed, id: selectionId("follow") } },
    }).members,
  ).toEqual([target]);
  expect(captured.resolve(views(fresh)).members).toEqual([]);
  const forged = JSON.parse(historical);
  forged.selections[0].referenceEpoch = 1_000_000;
  ok(world.commit(ok(world.prepareRestore(feed, JSON.stringify(forged)))));
  expect(resolveSelection(views(world), rosterReference).members).toEqual([]);
  const write = new Authoring(world).automation(grant(feed, [], ["selections"]));
  ok(
    write.apply(
      [
        {
          kind: "put-selection",
          selection: { id: roster, members: [{ target }] },
        },
      ],
      world.read(feed)!,
    ),
  );
  const rebound = ok(world.export(feed));
  ok(world.commit(ok(world.prepareRestore(feed, rebound))));
  expect(resolveSelection(views(world), rosterReference).members).toEqual([target]);
});

test("a path anchor cannot reuse a deleted authored anchor in the same draft", () => {
  const base = {
    ...emptyWorld(rig),
    nodes: [node("left", 0), node("right", 10)],
    anchors: [{ id: "stop", ...anchor("left") }],
  };
  const execution = ok(WorldExecution.open([base]));
  const edits = [
    { kind: "delete-anchor", id: "stop" },
    {
      kind: "path",
      path: {
        frame: nodeId("right"),
        spec: { start: zero, segments: [{ kind: "line", to: point(10) }] },
        anchors: [{ id: nodeId("stop"), at: { kind: "distance", value: 1 }, policy: "reject" }],
      },
    },
  ] as const;
  for (const ordered of [edits, edits.toReversed()])
    expect(execution.prepare([{ world: rig, edits: ordered }])).toMatchObject({
      reason: "identity",
      detail: "stop",
    });
});

test("historical restore retires a reused anchor's current incarnation in every World", () => {
  const stop = nodeId("stop");
  const target = { kind: "anchor", world: rig, id: stop } as const;
  const world = ok(
    WorldExecution.open([
      {
        ...emptyWorld(rig),
        nodes: [node("rail", 10)],
        anchors: [{ id: stop, ...anchor("rail") }],
      },
      emptyWorld(feed),
    ]),
  );
  const historical = ok(world.export(rig));
  const app = new Authoring(world);
  const rigEdit = app.automation(grant(rig, ["rail", stop], ["selections"]));
  ok(rigEdit.apply([{ kind: "delete-anchor", id: stop }], world.read(rig)!));
  ok(
    rigEdit.apply(
      [
        {
          kind: "path",
          path: {
            frame: nodeId("rail"),
            spec: { start: zero, segments: [{ kind: "line", to: point(10) }] },
            anchors: [{ id: stop, at: { kind: "distance", value: 7 }, policy: "reject" }],
          },
        },
      ],
      world.read(rig)!,
    ),
  );
  ok(
    app.automation(grant(feed, [], ["selections"])).apply(
      [
        {
          kind: "put-selection",
          selection: { id: roster, members: [{ target }] },
        },
      ],
      world.read(feed)!,
    ),
  );
  const view = () => ({ worlds: [world.read(rig)!, world.read(feed)!] });
  const captured = captureSelection(view(), [target]);
  const bundle = ok(world.prepareRestore(rig, historical));
  expect(captured.resolve(view()).members).toEqual([target]);
  expect(bundle.worlds).toEqual([rig, feed]);
  ok(world.commit(bundle));
  expect(captured.resolve(view())).toEqual({
    members: [],
    issues: [{ kind: "invalidated", dependency: target }],
  });
  expect(resolveSelection(view(), rosterReference)).toEqual(captured.resolve(view()));
});

test("preflight reports implicit read revisions and refuses changed consequences before preview", () => {
  const guide = worldId("unlisted-guide");
  const { feeder, assembly } = documents();
  const tip = nodeId("tip");
  const guideId = nodeId("guide-mark");
  const guideMark = member(guide, guideId);
  const binding = assembly.relationshipParticipants![0]!;
  const world = ok(
    WorldExecution.open(
      [
        {
          ...feeder,
          nodes: [...feeder.nodes, node(tip, 0)],
          selections: [
            {
              id: roster,
              worlds: [feed, guide],
              mappings: [feed, guide].map((world) => ({ world, matrix: identityAffine })),
              query: {
                where: {
                  kind: "union",
                  terms: [
                    { kind: "identity", reference: { target: member(feed, "one") } },
                    { kind: "identity", reference: { target: member(feed, "two") } },
                    {
                      kind: "intersection",
                      terms: [
                        { kind: "world", world: guide },
                        {
                          kind: "near",
                          distance: 10,
                          operand: { kind: "target", reference: { target: member(feed, tip) } },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        },
        {
          ...assembly,
          relationshipParticipants: [
            new RelationshipParticipants({
              ...binding,
              bindings: [
                ...binding.bindings.slice(0, 2),
                { target: guideMark, anchor: anchor("right") },
              ],
            }),
          ],
        },
        {
          ...emptyWorld(guide),
          nodes: [node(guideMark.id, 105)],
        },
      ],
      { relationshipGrants: [permission] },
    ),
  );
  const app = new Authoring(world);
  const port = app.reviewedWorlds([grant(feed, [tip])]);
  const bases = [world.read(feed)!];
  const changes = [
    { world: feed, edits: [{ kind: "move", id: tip, edit: { translate: point(100) } }] },
  ] as const;
  const checked = port.preflight(changes, bases);
  if (checked.kind !== "feasible") throw checked.cause;
  expect(
    checked.worlds.find(({ world }) => world === rig)?.view.participantStatus?.[0]?.attempted,
  ).toContainEqual(guideMark);
  expect(checked.sources).toContainEqual({ world: guide, revision: world.read(guide)!.revision });
  expect(checked.worlds.some(({ world }) => world === guide)).toBe(false);
  ok(
    app
      .automation(grant(guide, [guideId]))
      .apply([{ kind: "move", id: guideId, edit: { translate: point(45) } }], world.read(guide)!),
  );
  const review = port.review(bases);
  expect(review.preview(changes, checked.sources)).toMatchObject({ world: guide, reason: "stale" });
  expect(world.read(feed)).toBe(bases[0]);
  const refreshed = port.preflight(changes, bases);
  if (refreshed.kind !== "feasible") throw refreshed.cause;
  expect(refreshed.worlds.some(({ world }) => world === rig)).toBe(false);
  expect(ok(review.preview(changes, refreshed.sources))?.sources).toEqual(refreshed.sources);
  review.cancel();
});

test("an absent saved exact member stays invalid when the name is first introduced", () => {
  const target = member(feed, "future");
  const world = ok(
    WorldExecution.open([
      {
        ...emptyWorld(feed),
        selections: [{ id: roster, members: [{ target }] }],
      },
    ]),
  );
  const author = new Authoring(world).automation(grant(feed, ["future"]));
  const stored = world.read(feed)!;
  expect(stored.document.selections?.[0]).toMatchObject({ members: [{ invalidated: true }] });
  const after = ok(author.apply([{ kind: "place", node: node("future", 1) }], stored));
  expect(resolveSelection({ worlds: [after] }, rosterReference)).toMatchObject({
    members: [],
    issues: [{ kind: "invalidated", dependency: target }],
  });
});

test("separately prepared reciprocal selections cannot install a cycle", () => {
  const selection = { id: roster, members: [] } as const;
  const execution = ok(
    WorldExecution.open([
      { ...emptyWorld(feed), selections: [selection] },
      { ...emptyWorld(rig), selections: [selection] },
    ]),
  );
  const connect = (world: typeof feed, other: typeof rig) =>
    execution.prepare([
      {
        world,
        edits: [
          {
            kind: "put-selection",
            selection: {
              id: roster,
              worlds: [world, other],
              query: {
                where: {
                  kind: "selection",
                  reference: { target: { kind: "selection", world: other, id: roster } },
                },
              },
            },
          },
        ],
      },
    ]);
  const first = ok(connect(feed, rig));
  const second = ok(connect(rig, feed));
  ok(execution.commit(first));
  expect(execution.commit(second)).toMatchObject({ reason: "stale" });
  expect(connect(rig, feed)).toMatchObject({
    reason: "dependency",
    detail: expect.stringContaining("cycle"),
  });
  expect(
    execution.prepare([
      {
        world: rig,
        edits: [
          { kind: "delete-selection", id: roster },
          { kind: "put-selection", selection },
        ],
      },
    ]),
  ).toMatchObject({ reason: "identity" });
});

test("recreating a deleted selection does not create a new dependency edge for a retired binding", () => {
  const { feeder, assembly } = documents();
  const execution = ok(
    WorldExecution.open([feeder, assembly], { relationshipGrants: [permission] }),
  );
  const app = new Authoring(execution);
  const feedGrant = grant(feed, [], ["selections"]);
  const change = app.automation(feedGrant);
  ok(
    app
      .automationWorlds([feedGrant, permission])
      .apply(
        [{ world: feed, edits: [{ kind: "delete-selection", id: roster }] }],
        [execution.read(feed)!, execution.read(rig)!],
      ),
  );
  ok(
    change.apply(
      [
        {
          kind: "put-selection",
          selection: {
            id: roster,
            worlds: [rig],
            query: {
              where: {
                kind: "near",
                operand: { kind: "point", world: rig, point: zero },
                distance: 50,
              },
            },
          },
        },
      ],
      execution.read(feed)!,
    ),
  );
  expect(edgeMembers(execution)).toEqual([nodeId("left"), nodeId("middle")]);
  expect(execution.read(rig)?.participantStatus?.[0]?.failure?.detail).toBe(
    "Participant selection was deleted",
  );
});

test("nested invalidation cannot acquire a cycle from a recreated name", () => {
  const { feeder, assembly } = documents();
  const inner = selectionId("inner");
  const source = {
    ...feeder,
    selections: [
      { ...feeder.selections![0]!, id: inner },
      {
        id: roster,
        query: {
          where: {
            kind: "selection",
            reference: { target: { kind: "selection", world: feed, id: inner } },
          },
        },
      },
    ],
  };
  const execution = ok(
    WorldExecution.open([source, assembly], { relationshipGrants: [permission] }),
  );
  const write = new Authoring(execution).automation(grant(feed, [], ["selections"]));
  ok(write.apply([{ kind: "delete-selection", id: inner }], execution.read(feed)!));
  ok(
    write.apply(
      [
        {
          kind: "put-selection",
          selection: {
            id: inner,
            worlds: [rig],
            query: {
              where: {
                kind: "near",
                operand: { kind: "point", world: rig, point: zero },
                distance: 50,
              },
            },
          },
        },
      ],
      execution.read(feed)!,
    ),
  );
  expect(edgeMembers(execution)).toEqual([nodeId("left"), nodeId("middle")]);
  expect(execution.read(rig)?.participantStatus?.[0]?.failure?.semanticIssues).toMatchObject([
    { kind: "invalidated" },
  ]);
});

test("rejects an implicit geometry/relationship cycle and mutually named queries at open", () => {
  const { feeder, assembly } = documents();
  const { relationship, bindings } = assembly.relationshipParticipants![0]!;
  expect(
    WorldExecution.open([
      {
        ...assembly,
        selections: [
          {
            id: roster,
            query: {
              where: {
                kind: "near",
                operand: { kind: "point", world: rig, point: zero },
                distance: 50,
              },
            },
          },
        ],
        relationshipParticipants: [
          new RelationshipParticipants({
            relationship,
            bindings,
            selection: { world: rig, id: roster },
          }),
        ],
      },
    ]),
  ).toMatchObject({ reason: "dependency", detail: expect.stringContaining("cycle") });

  const other = selectionId("other");
  expect(
    WorldExecution.open([
      {
        ...feeder,
        selections: [
          {
            id: roster,
            query: {
              where: {
                kind: "selection",
                reference: { target: { kind: "selection", world: feed, id: other } },
              },
            },
          },
          {
            id: other,
            query: {
              where: {
                kind: "selection",
                reference: { target: { kind: "selection", world: feed, id: roster } },
              },
            },
          },
        ],
      },
    ]),
  ).toMatchObject({ reason: "dependency", detail: expect.stringContaining("cycle") });
});
