import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Authoring, grant } from "./authoring";
import { spanDocument } from "./span-fixture";
import {
  definitionVersion,
  entranceId,
  instanceId,
  nodeId,
  reusableRootNode,
  revision,
  worldId,
} from "./contracts";
import { authoredPathRun } from "./path-run";
import {
  openRail,
  railAnchor,
  railInstance,
  railMount,
  railSet,
  railWorld,
} from "./reusable-rail.proof";
import { constructionPoint, type AuthoringEdit } from "./world-construction";
import { transformAt, zero } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}

test("a node-only grant cannot change Area policy; a World permission cannot move a node", () => {
  const document = spanDocument();
  const execution = ok(WorldExecution.open([document]));
  const issuer = new Authoring(execution);
  const base = execution.read(document.id)!;
  const policy = [{ kind: "area-policy", policy: "capped-sum" }] as const;
  const nodeOnly = issuer.reviewed(grant(document.id, []));
  expect(nodeOnly.authoring.stageEdits(policy, base)).toMatchObject({
    reason: "authority",
    detail: "World permission: area-policy",
  });
  const worldOnly = issuer.automation(grant(document.id, [], ["area-policy"]));
  expect(worldOnly.apply([{ kind: "move", id: nodeId("beam"), edit: {} }], base)).toMatchObject({
    reason: "authority",
    detail: "beam",
  });
  expect(execution.read(document.id)).toBe(base);
  expect(ok(worldOnly.apply(policy, base)).document.areaPolicy).toBe("capped-sum");
});

test("reader, staging, review and automation are separate frozen runtime capabilities", async () => {
  const document = spanDocument();
  const execution = ok(WorldExecution.open([document]));
  const issuer = new Authoring(execution);
  const nodes = [nodeId("beam")];
  const permits = { world: document.id, nodes };
  const { authoring, review } = issuer.reviewed(permits);
  const foreign = issuer.reviewed(grant(document.id, nodes));
  const automation = issuer.automation(grant(document.id, nodes));
  const reader = execution.reader;
  expect(Object.keys(reader).sort()).toEqual(["export", "observe", "read"]);
  expect(Object.keys(authoring).sort()).toEqual(["compile", "stageEdits", "stageStructural"]);
  expect(Object.keys(automation).sort()).toEqual(["apply", "perform"]);
  expect([reader, authoring, automation].every(Object.isFrozen)).toBe(true);
  expect(Object.hasOwn(issuer, "execution")).toBe(false);

  const base = reader.read(document.id)!;
  nodes.push(nodeId("lamp"), nodeId("station"));
  expect(
    authoring.stageEdits([{ kind: "line-end", frame: nodeId("beam"), end: { x: 20, y: 0 } }], base),
  ).toMatchObject({ reason: "authority", detail: "station" });
  const candidate = ok(
    authoring.stageEdits([{ kind: "move", id: nodeId("beam"), edit: {} }], base),
  );
  expect(Object.keys(candidate).sort()).toEqual(["invocation", "preview", "steps", "worlds"]);
  expect(foreign.review(base).preview(() => candidate)).toMatchObject({ reason: "proposal" });
  expect(issuer.commit(candidate)).toMatchObject({ reason: "proposal" });
  expect(
    Reflect.apply(authoring.stageEdits, undefined, [
      [{ kind: "move", id: nodeId("lamp"), edit: {} }],
      base,
      grant(document.id, ["beam", "lamp"]),
    ]),
  ).toMatchObject({ reason: "authority", detail: "lamp" });
  const otherExecution = ok(WorldExecution.open([document]));
  expect(
    authoring.stageEdits(
      [{ kind: "move", id: nodeId("beam"), edit: {} }],
      otherExecution.read(document.id)!,
    ),
  ).toMatchObject({ reason: "stale" });
  const owner = review(base);
  expect(owner.preview(() => ({ ...candidate }))).toMatchObject({ reason: "proposal" });
  const ticket = ok(owner.preview(() => candidate))!;
  expect(review(base).preview(() => candidate)).toMatchObject({ reason: "proposal" });
  expect(reader.read(document.id)).toBe(base);
  expect(automation.apply([candidate as unknown as AuthoringEdit], base)).toMatchObject({
    reason: "operation",
  });
  expect(await Effect.runPromise(Effect.flip(automation.perform(candidate, {})))).toMatchObject({
    reason: "operation",
  });
  expect(owner.confirm(ticket)).toBeUndefined();
  expect(owner.confirm(ticket)).toMatchObject({ reason: "proposal" });
  expect(reader.read(document.id)?.revision).toBe(revision(1));
});

test("pose-preserving reparenting still requires the old parent and preserves its data on denial", () => {
  const world = worldId("hierarchy");
  const previous = nodeId("previous");
  const next = nodeId("next");
  const child = nodeId("child");
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [
          { id: previous, kind: "group", parent: null, pose: transformAt(30, 0) },
          { id: next, kind: "group", parent: null, pose: transformAt(0, 0) },
          { id: child, kind: "node", parent: previous, pose: transformAt(5, 0) },
        ],
      },
    ]),
  );
  const issuer = new Authoring(execution);
  const base = execution.read(world)!;
  const edit = [{ kind: "reparent", id: child, parent: next }] as const;
  expect(issuer.automation(grant(world, [child, next])).apply(edit, base)).toMatchObject({
    reason: "authority",
    detail: "previous",
  });
  expect(execution.read(world)).toBe(base);
  const accepted = ok(issuer.automation(grant(world, [child, previous, next])).apply(edit, base));
  expect(accepted.document.nodes.find(({ id }) => id === child)?.parent).toBe(next);
  expect(constructionPoint(accepted, child, zero)).toEqual(constructionPoint(base, child, zero));
});

test("metadata-only entrance admission needs both the World right and its stationary object", () => {
  const world = worldId("host");
  const destination = worldId("destination");
  const object = nodeId("gate");
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [{ id: object, kind: "sign", parent: null, pose: transformAt(2, 8) }],
      },
      emptyWorld(destination),
    ]),
  );
  const base = execution.read(world)!;
  const issuer = new Authoring(execution);
  const edits = [
    {
      kind: "entrance",
      entrance: {
        id: entranceId("gate-entry"),
        object,
        destination,
        focus: zero,
        point: zero,
        zoom: 1,
        radius: 20,
        apertureRadius: 10,
      },
    },
  ] as const;
  expect(issuer.automation(grant(world, [object])).apply(edits, base)).toMatchObject({
    reason: "authority",
    detail: "World permission: entrances",
  });
  expect(issuer.automation(grant(world, [], ["entrances"])).apply(edits, base)).toMatchObject({
    reason: "authority",
    detail: "gate",
  });
  const accepted = ok(issuer.automation(grant(world, [object], ["entrances"])).apply(edits, base));
  expect(accepted.poses).toEqual(base.poses);
  expect(accepted.document.entrances).toEqual([edits[0].entrance]);
});

test("arrangement binding covers local axes and never skips stationary references", () => {
  const world = worldId("local");
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: ["left", "right", "axis", "reference"].map((id, i) => ({
          id,
          parent: null,
          kind: "node",
          pose: transformAt(i * 10, 0),
        })),
      },
    ]),
  );
  const base = execution.read(world)!;
  const issuer = new Authoring(execution);
  const step = {
    kind: "arrange",
    distribution: {
      anchors: [{ node: "first" }, { node: "last" }],
      axis: { kind: "local", coordinate: "x", frame: "line" },
      spacing: { kind: "fixed", gaps: 10 },
    },
    alignments: [],
    references: [{ node: "first" }, { node: "fixed" }],
    persist: { distribution: false },
  } as const;
  const definition = { id: "arrangement", version: 1, steps: [step] };
  const values = {
    world,
    targets: { first: "left", last: "right", line: "axis", fixed: "reference" },
    points: {},
  };
  const compile = (nodes: readonly string[]) =>
    ok(issuer.reviewed(grant(world, nodes)).authoring.compile(definition));
  expect(compile(["left", "right", "reference"]).stage(values, base)).toMatchObject({
    reason: "authority",
    detail: "axis",
  });
  expect(compile(["left", "right", "axis"]).stage(values, base)).toMatchObject({
    reason: "authority",
    detail: "reference",
  });
  const full = compile(["left", "right", "axis", "reference"]);
  expect(full.stage(values, base)).not.toBeInstanceOf(WorldRejected);
  expect(
    full.stage({ ...values, targets: { ...values.targets, last: "left" } }, base),
  ).toMatchObject({ reason: "operation", detail: "Distribution anchors must be distinct" });
});

test("registration and version-only path-run effects require library admission", () => {
  const document = spanDocument();
  const world = document.id;
  const execution = ok(WorldExecution.open([document]));
  const source = execution.read(world)!;
  const issuer = new Authoring(execution);
  const path = document.paths[0]!;
  const definition = authoredPathRun("metadata-only", path.spec, { min: 1, max: 40 });
  if (definition instanceof Error) throw definition;
  const instance = {
    id: instanceId("live"),
    frame: path.frame,
    definition: definition.id,
    link: "live" as const,
    resolved: definition.version,
  };
  const nodes = [path.frame, ...path.anchors.map(({ id }) => id)];
  const localOnly = issuer.automation(grant(world, nodes));
  const editor = issuer.automation(grant(world, nodes, ["path-run-library"]));
  const edit = [{ kind: "path-run", definition, instance }] as const;
  expect(localOnly.apply(edit, source)).toMatchObject({
    reason: "authority",
    detail: "World permission: path-run-library",
  });
  const admitted = ok(editor.apply(edit, source));
  const version = definitionVersion(2);
  const next = [
    {
      kind: "path-run",
      definition: { ...definition, version },
      instance: { ...instance, resolved: version },
    },
  ] as const;
  expect(localOnly.apply(next, admitted)).toMatchObject({
    reason: "authority",
    detail: "World permission: path-run-library",
  });
  const updated = ok(editor.apply(next, admitted));
  expect(updated.poses).toEqual(source.poses);
  expect(updated.document.pathRuns?.instances[0]?.resolved).toBe(version);
});

test("reusable ownership is independent of the root node and cannot authorize an external follower", () => {
  const execution = ok(openRail());
  const issuer = new Authoring(execution);
  const base = execution.read(railWorld)!;
  const root = reusableRootNode(railInstance);
  const mount = [{ kind: "reusable", command: railMount }] as const;
  const apply = (nodes: readonly string[], instances = [railInstance]) =>
    issuer.automation(grant(railWorld, nodes, ["reusable-library"], instances));
  expect(apply([root], []).apply(mount, base)).toMatchObject({
    reason: "authority",
    detail: "Reusable instance: support",
  });
  expect(apply([]).apply(mount, base)).toMatchObject({ reason: "authority", detail: "support" });
  expect(
    issuer.automation(grant(railWorld, [root], [], [railInstance])).apply(mount, base),
  ).toMatchObject({ reason: "authority", detail: "World permission: reusable-library" });
  const mounted = ok(apply([root]).apply(mount, base));
  const tip = railAnchor(mounted, "tip");
  if (!tip || tip instanceof Error) throw tip;
  const follower = nodeId("stop");
  const attach = ok(
    execution.prepare([
      {
        world: railWorld,
        edits: [
          {
            kind: "attach",
            a: { node: follower, scope: follower, point: zero },
            b: tip,
          },
        ],
      },
    ]),
  );
  const linked = ok(execution.commit(attach))[0]!;
  const change = [{ kind: "reusable", command: railSet({ id: "span", value: 90 }) }] as const;
  expect(apply([root]).apply(change, linked)).toMatchObject({ reason: "authority" });
  expect(execution.read(railWorld)).toBe(linked);
  const moved = ok(apply([root, follower]).apply(change, linked));
  expect(constructionPoint(moved, follower, zero)).toEqual({ x: 100, y: 20 });
});
