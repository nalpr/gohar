import { expect, test } from "bun:test";
import { Authoring, grant, type AuthoringWorldChange } from "./authoring";
import { captureCollective, captureSemanticCollective } from "./collective-transform";
import { allocation, areaId, nodeId, relationshipId, revision, worldId } from "./contracts";
import { readSemanticView, type SemanticTarget } from "./semantic-query";
import { captureSelection, selectionId } from "./selection";
import type { CollectiveEdit, CollectiveIntent } from "./collective-intent";
import { appendAffine, identityAffine, sameAffine, transformAt, zero } from "./spatial-affine";
import { openCollectiveTool } from "./spatial-tool";
import type { AuthoringEdit, Construction } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}

const part = (name: string, x: number, y: number, parent = "") => ({
  id: nodeId(name),
  kind: "part",
  parent: (parent && nodeId(parent)) || null,
  pose: transformAt(x, y),
});
const anchor = (name: string) => ({ node: nodeId(name), scope: nodeId(name), point: zero });
const shift = (tx: number, ty = 0) => ({ ...identityAffine, tx, ty });
const matrix = (view: Construction, name: string) =>
  view.poses.find(({ id }) => id === name)!.matrix;
const left = worldId("left");
const right = worldId("right");
const readOnly = worldId("reference");
const gesture = (
  drivers: readonly [string, ...string[]],
  intent: CollectiveIntent,
  pivot = zero,
): CollectiveEdit => ({
  kind: "transform-collective",
  drivers: [nodeId(drivers[0]), ...drivers.slice(1).map(nodeId)],
  intent,
  pivot,
  mapping: identityAffine,
});

test("collective drivers pin simultaneously, move an unselected follower, and reject inconsistent pins", () => {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(left),
        nodes: [part("a", 0, 0), part("b", 0, 10), part("follower", 0, 20)],
        nextRelation: allocation(3),
        edges: [
          {
            kind: "alignment",
            id: relationshipId("@relation/1"),
            a: anchor("a"),
            b: anchor("b"),
            axis: { kind: "world", coordinate: "x" },
          },
          {
            kind: "alignment",
            id: relationshipId("@relation/2"),
            a: anchor("b"),
            b: anchor("follower"),
            axis: { kind: "world", coordinate: "x" },
          },
        ],
      },
    ]),
  );
  const app = new Authoring(execution);
  const base = execution.read(left)!;
  const raw = [
    {
      kind: "transform-collective",
      drivers: [{ id: nodeId("a"), transform: { ...identityAffine, a: 2 } }],
    },
  ] as unknown as readonly AuthoringEdit[];
  expect(app.automation(grant(left, ["a"])).apply(raw, base)).toMatchObject({
    reason: "operation",
  });
  expect(execution.read(left)).toBe(base);
  const declined = app.reviewedWorlds([grant(left, ["a", "b"])]).review([base]);
  const edits = [
    {
      world: left,
      edits: [gesture(["a", "b"], { kind: "translate", delta: { x: 15, y: 0 } })],
    },
  ] satisfies readonly AuthoringWorldChange[];
  expect(declined.preview(edits)).toMatchObject({
    reason: "authority",
    world: left,
    detail: "follower",
  });
  const review = app.reviewedWorlds([grant(left, ["a", "b", "follower"])]).review([base]);
  const ticket = ok(review.preview(edits))!;
  expect(execution.read(left)).toBe(base);
  const { view, footprint } = ticket.worlds[0]!;
  expect(sameAffine(matrix(view, "b"), shift(15, 10))).toBe(true);
  expect(matrix(view, "follower")).toEqual(shift(15, 20));
  expect(footprint[0]).toMatchObject({ direct: ["a", "b"], changed: ["a", "b", "follower"] });
  expect(
    review.preview([
      {
        world: left,
        edits: [gesture(["a", "b"], { kind: "rotate", radians: Math.PI / 2 })],
      },
    ]),
  ).toMatchObject({
    reason: "relationship",
    detail: "conflict",
    blockers: [{ kind: "relationship", id: relationshipId("@relation/1") }],
  });
  expect(review.confirm(ticket)).toMatchObject({ reason: "proposal" });
  expect(execution.read(left)).toBe(base);
});

test("a pinned World matrix is converted exactly through reflected and nonuniform parents", () => {
  const child = {
    ...part("child", 4, 6, "parent"),
    pose: {
      ...transformAt(4, 6),
      rotation: 0.15,
      scale: { x: -1.5, y: 2 },
      skew: { x: 0.1, y: 0.2 },
      origin: { x: 2, y: 5 },
      pivot: { x: 1, y: 3 },
    },
  };
  const parent = {
    ...part("parent", 20, 30),
    pose: { ...transformAt(20, 30), rotation: 0.3, scale: { x: 2, y: 0.5 } },
  };
  const execution = ok(WorldExecution.open([{ ...emptyWorld(left), nodes: [parent, child] }]));
  const app = new Authoring(execution).automationWorlds([grant(left, ["parent", "child"])]);
  let base = execution.read(left)!;
  const translated = appendAffine(shift(10, 5), matrix(base, "child"));
  const first = ok(
    app.apply(
      [
        {
          world: left,
          edits: [gesture(["child"], { kind: "translate", delta: { x: 10, y: 5 } })],
        },
      ],
      [base],
    ),
  )[0]!;
  expect(sameAffine(matrix(first, "child"), translated)).toBe(true);
  expect(first.document.nodes[1]!.pose).toMatchObject({
    rotation: child.pose.rotation,
    scale: child.pose.scale,
    skew: child.pose.skew,
    pivot: child.pose.pivot,
    origin: child.pose.origin,
  });
  base = first;
  const turn = { a: 0, b: 1, c: -1, d: 0, tx: 3, ty: 2 };
  const desiredParent = appendAffine(turn, matrix(base, "parent"));
  const desiredChild = appendAffine(turn, translated);
  const second = ok(
    app.apply(
      [
        {
          world: left,
          edits: [
            gesture(
              ["child", "parent"],
              { kind: "rotate", radians: Math.PI / 2 },
              { x: 0.5, y: 2.5 },
            ),
          ],
        },
      ],
      [base],
    ),
  )[0]!;
  expect(sameAffine(matrix(second, "parent"), desiredParent)).toBe(true);
  expect(sameAffine(matrix(second, "child"), desiredChild)).toBe(true);
  expect(second.document.nodes[1]!.pose).toMatchObject({
    pivot: child.pose.pivot,
    origin: child.pose.origin,
  });
  expect(second.document.nodes[1]!.pose.skew).toEqual(child.pose.skew);
});

test("semantic handles normalize in selection order and map a common pivot through distinct Worlds", async () => {
  const execution = ok(
    WorldExecution.open([
      { ...emptyWorld(left), nodes: [part("a", 0, 0), part("child", 3, 4, "a"), part("c", 20, 0)] },
      { ...emptyWorld(right), nodes: [part("a", 0, 0)] },
      emptyWorld(readOnly),
    ]),
  );
  const authoring = new Authoring(execution).reviewedWorlds([
    grant(left, ["a", "child", "c"]),
    grant(right, ["a"]),
  ]);
  const bases = [execution.read(left)!, execution.read(right)!, execution.read(readOnly)!];
  const scopes = [
    { world: left, id: nodeId("child") },
    { world: right, id: nodeId("a") },
    { world: left, id: nodeId("a") },
    { world: left, id: nodeId("c") },
    { world: right, id: nodeId("a") },
  ];
  const worldToFrame = new Map([
    [left, identityAffine],
    [right, { ...shift(100), a: 2 }],
  ]);
  expect(captureCollective(bases, scopes)).toMatchObject({ reason: "operation" });
  const capture = ok(captureCollective(bases, scopes, worldToFrame));
  expect(capture.drivers.map(({ world, id }) => [world, id])).toEqual([
    [right, nodeId("a")],
    [left, nodeId("a")],
    [left, nodeId("c")],
  ]);
  expect(capture.centroid.x).toBeCloseTo(40, 10);
  const tool = ok(openCollectiveTool({ authoring, bases, scopes, worldToFrame }));
  expect(tool.handles().map(({ kind }) => kind)).toEqual(["translate", "rotate", "scale"]);
  worldToFrame.set(right, shift(999)); // A live mapping change cannot alter the captured basis.
  const first = ok(tool.preview({ kind: "translate", delta: { x: 8, y: 0 } }))!;
  expect(matrix(first.worlds[1]!.view, "a").tx).toBeCloseTo(4, 10);
  expect(tool.adjustPivot({ kind: "relative", offset: { x: -2, y: 5 } })).toMatchObject({ y: 5 });
  expect(tool.handles()[1]!.pivot.x).toBeCloseTo(38, 10);
  const scaled = ok(tool.preview({ kind: "scale", factor: 2 }))!;
  expect(matrix(scaled.worlds[0]!.view, "c").tx).toBeCloseTo(2, 10);
  expect(matrix(scaled.worlds[0]!.view, "c").ty).toBeCloseTo(-5, 10);
  expect(tool.adjustPivot({ kind: "fixed", at: zero })).toEqual(zero);
  const rotated = ok(tool.preview({ kind: "rotate", radians: Math.PI / 2 }))!;
  expect(matrix(rotated.worlds[0]!.view, "c").ty).toBeCloseTo(20, 10);
  expect(
    sameAffine(matrix(rotated.worlds[1]!.view, "a"), {
      a: 0,
      b: 2,
      c: -0.5,
      d: 0,
      tx: -50,
      ty: 100,
    }),
  ).toBe(true);
  expect(rotated.worlds[2]).toEqual({
    world: readOnly,
    revision: bases[2]!.revision,
    view: bases[2]!,
    footprint: [],
  });
  expect(rotated.worlds[0]!.footprint[0]).toMatchObject({
    direct: ["a", "c"],
    changed: ["a", "child", "c"],
  });
  expect(execution.read(left)).toBe(bases[0]);
  const seen: unknown[] = [];
  execution.observe(left, (snapshot) => {
    seen.push([snapshot.revision, execution.read(right)!.revision]);
  });
  await Promise.resolve();
  expect(seen).toEqual([]);
  expect(tool.confirm(rotated)).toBeUndefined();
  expect(execution.read(left)!.revision).toBe(revision(1));
  expect(execution.read(right)!.revision).toBe(revision(1));
  expect(execution.read(readOnly)).toBe(bases[2]);
  expect(tool.confirm(first)).toMatchObject({ reason: "proposal" });
  await Promise.resolve();
  expect(seen).toEqual([[revision(1), revision(1)]]);
});

test("independent fixed grants, exact tickets and observed bases protect atomic publication", async () => {
  const execution = ok(
    WorldExecution.open([
      { ...emptyWorld(left), nodes: [part("same", 0, 0)] },
      { ...emptyWorld(right), nodes: [part("same", 0, 0)] },
      emptyWorld(readOnly),
    ]),
  );
  const app = new Authoring(execution);
  const bases = [execution.read(left)!, execution.read(right)!, execution.read(readOnly)!];
  const changes = [left, right].map((world) => ({
    world,
    edits: [{ kind: "move", id: nodeId("same"), edit: { translate: { x: 1, y: 0 } } }],
  })) satisfies readonly AuthoringWorldChange[];
  const mutable = [nodeId("other")];
  const restricted = app.automationWorlds([
    grant(left, ["same"]),
    { world: right, nodes: mutable },
  ]);
  mutable.push(nodeId("same"));
  expect(restricted.apply(changes, bases)).toMatchObject({
    world: right,
    reason: "authority",
    detail: "same",
  });
  expect(execution.read(left)).toBe(bases[0]);
  const worldPermission = app.automationWorlds([
    grant(left, ["same"], ["area-policy"]),
    grant(right, ["same"]),
  ]);
  expect(
    worldPermission.apply(
      [changes[0]!, { world: right, edits: [{ kind: "area-policy", policy: "capped-sum" }] }],
      bases,
    ),
  ).toMatchObject({
    world: right,
    reason: "authority",
    detail: "World permission: area-policy",
  });
  expect(execution.read(left)).toBe(bases[0]);

  const grants = [grant(left, ["same"]), grant(right, ["same"])];
  const first = app.reviewedWorlds(grants).review(bases);
  const second = app.reviewedWorlds(grants).review(bases);
  const foreign = ok(first.preview(changes))!;
  const current = ok(second.preview(changes))!;
  expect(Object.keys(current)).toEqual(["worlds", "sources"]);
  expect(second.confirm(foreign)).toMatchObject({ reason: "proposal" });
  expect(second.confirm(current)).toMatchObject({ reason: "proposal" });
  expect(execution.read(right)).toBe(bases[1]);
  await Promise.resolve();
  expect(first.cancel()).toBe(true);
  expect(first.confirm(foreign)).toMatchObject({ reason: "proposal" });
  expect(execution.read(left)).toBe(bases[0]);

  const stale = app.reviewedWorlds(grants).review(bases);
  const staleTicket = ok(stale.preview(changes))!;
  ok(
    execution.commit(
      ok(
        execution.prepare([
          { world: readOnly, edits: [{ kind: "area-policy", policy: "capped-sum" }] },
        ]),
      ),
    ),
  );
  expect(stale.confirm(staleTicket)).toMatchObject({ world: readOnly, reason: "stale" });
  expect(execution.read(left)).toBe(bases[0]);
  expect(execution.read(right)).toBe(bases[1]);
});

test("semantic capture requires exact evaluated bases and explicit roles for heterogeneous references", () => {
  const frame = nodeId("frame");
  const wheel = nodeId("wheel");
  const register = { kind: "anchor", world: left, id: "register" } as const;
  const area = { kind: "area", world: left, id: areaId("working-area") } as const;
  const path = { kind: "path", world: left, id: frame } as const;
  const edge = { kind: "relationship", world: left, id: relationshipId("alignment") } as const;
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(left),
        nodes: [part("frame", 0, 0), part("inside", 0, 5, "frame")],
        anchors: [{ id: register.id, node: nodeId("inside"), scope: frame, point: zero }],
        paths: [
          {
            frame,
            spec: { start: zero, segments: [{ kind: "line", to: { x: 20, y: 0 } }] },
            anchors: [],
          },
        ],
        areas: [
          {
            id: area.id,
            label: "Working area",
            edge: "exclusive",
            intensity: 1,
            shape: { kind: "rect", x: 0, y: 0, width: 2, height: 2 },
          },
        ],
        edges: [
          {
            kind: "alignment",
            id: edge.id,
            a: anchor("frame"),
            b: anchor("inside"),
            axis: { kind: "world", coordinate: "x" },
          },
        ],
      },
      { ...emptyWorld(right), nodes: [part("wheel", 3, 0)] },
    ]),
  );
  const bases = [execution.read(left)!, execution.read(right)!];
  const evaluated = readSemanticView(execution.reader, {
    worlds: [left, right],
    mappings: [
      { world: left, matrix: identityAffine },
      { world: right, matrix: shift(7) },
    ],
  });
  const members: SemanticTarget[] = [
    register,
    { kind: "node", world: right, id: wheel },
    { kind: "node", world: left, id: nodeId("inside") },
    area,
    path,
    edge,
  ];
  const result = captureSelection(evaluated, members).resolve(evaluated);
  const policy = { referenceKinds: ["anchor", "area", "relationship"] } as const;
  expect(captureSemanticCollective(result, evaluated, bases)).toMatchObject({
    reason: "operation",
    detail: "No collective reference role for anchor: register",
  });
  const capture = ok(captureSemanticCollective(result, evaluated, bases, policy));
  expect(capture.drivers.map(({ world, id }) => ({ world, id }))).toEqual([
    { world: right, id: wheel },
    { world: left, id: frame },
  ]);
  expect(capture.references).toEqual([register, area, edge]);
  expect(capture.centroid).toEqual({ x: 5, y: 0 });
  const authoring = new Authoring(execution).reviewedWorlds([
    grant(left, ["frame", "inside"]),
    grant(right, ["wheel"]),
  ]);
  const tool = ok(openCollectiveTool({ authoring, capture }));
  expect(ok(tool.preview({ kind: "translate", delta: { x: 0, y: 2 } }))?.worlds).toHaveLength(2);
  expect(tool.cancel()).toBe(true);
  expect(
    captureSemanticCollective(
      captureSelection(evaluated, [{ kind: "path", world: left, id: wheel }]).resolve(evaluated),
      evaluated,
      bases,
      policy,
    ),
  ).toMatchObject({ reason: "operation", world: left });
  expect(
    captureSemanticCollective(
      captureSelection(evaluated, [area]).resolve(evaluated),
      evaluated,
      bases,
      policy,
    ),
  ).toMatchObject({
    reason: "operation",
    detail: "Select at least one driver",
  });
  expect(
    captureSemanticCollective(
      { members: [{ kind: "path", world: right, id: wheel }], issues: [] },
      evaluated,
      bases,
      policy,
    ),
  ).toMatchObject({ reason: "stale", detail: "Selection evaluation differs" });
  ok(
    execution.commit(
      ok(
        execution.prepare([
          { world: right, edits: [{ kind: "area-policy", policy: "capped-sum" }] },
        ]),
      ),
    ),
  );
  expect(
    captureSemanticCollective(result, evaluated, [bases[0]!, execution.read(right)!], policy),
  ).toMatchObject({ reason: "stale", world: right });
  const newer = { ...evaluated, worlds: [bases[0]!, execution.read(right)!] };
  expect(captureSemanticCollective(result, newer, newer.worlds, policy)).toMatchObject({
    reason: "stale",
    detail: "Selection evaluation differs",
  });
  expect(openCollectiveTool({ authoring, capture })).toMatchObject({
    reason: "stale",
    world: right,
  });
});

test("foreign authored invalidation needs a grant and base, and is inspected before atomic publication", () => {
  const id = nodeId("target");
  const execution = ok(
    WorldExecution.open([
      { ...emptyWorld(left), nodes: [part("target", 0, 0)] },
      {
        ...emptyWorld(right),
        selections: [
          { id: selectionId("saved"), members: [{ target: { kind: "node", world: left, id } }] },
        ],
      },
    ]),
  );
  const app = new Authoring(execution);
  const base = execution.read(left)!;
  const secondary = execution.read(right)!;
  const permission = grant(left, [id]);
  const edits = [{ kind: "delete", id }] as const;
  const changes = [{ world: left, edits }];
  const foreign = grant(right, [], ["selections"]);
  expect(app.automation(permission).apply(edits, base)).toMatchObject({
    world: right,
    reason: "authority",
    denied: { kind: "world" },
  });
  expect(app.automationWorlds([permission, foreign]).preview(changes, [base])).toMatchObject({
    world: right,
    reason: "stale",
  });
  const previews = ok(
    app.automationWorlds([permission, foreign]).preview(changes, [base, secondary]),
  );
  expect(previews.map(({ world }) => world)).toEqual([left, right]);
  expect(previews[1]!.footprint).toMatchObject([{ automatic: "selection-invalidation" }]);
  expect(previews[1]!.view.document.selections?.[0]).toMatchObject({
    members: [{ invalidated: true }],
  });
  expect(execution.read(right)).toBe(secondary);
  const lease = app.reviewedWorlds([permission, foreign]).review([base, secondary]);
  const ticket = ok(lease.preview(changes))!;
  expect(
    ticket.worlds.map(({ world, view, footprint }) => ({
      world,
      document: view.document,
      footprint,
    })),
  ).toEqual(
    previews.map(({ world, view, footprint }) => ({ world, document: view.document, footprint })),
  );
  ok(
    execution.commit(
      ok(
        execution.prepare([
          { world: right, edits: [{ kind: "area-policy", policy: "capped-sum" }] },
        ]),
      ),
    ),
  );
  expect(lease.confirm(ticket)).toMatchObject({ reason: "stale", world: right });
  expect(lease.confirm(ticket)).toMatchObject({ reason: "proposal" });
  expect(execution.read(left)).toBe(base);
});
