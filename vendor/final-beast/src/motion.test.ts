import { runtimeTick, worldId, nodeId, revision, relationshipId } from "./contracts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { compileMotion, compileMotionSimulation, motionBinding } from "./motion";
import { SimulationRejected, startSimulationSession } from "./simulation";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { emptyWorld, WorldRejected, type WorldDocument } from "./world-document";
import { WorldExecution } from "./world-execution";

const world = worldId("motion-world");
const definition = {
  id: "motion",
  version: 1,
  fixedStepMs: 100,
  maxStepsPerAdvance: 10,
} as const;

function ok<A>(value: A | WorldRejected | SimulationRejected): A {
  if (value instanceof WorldRejected || value instanceof SimulationRejected) throw value;
  return value;
}

function source(document: unknown) {
  const execution = ok(WorldExecution.open([document]));
  return { execution, read: () => execution.read(worldId(world))! };
}

function bodyDocument(extra: Partial<WorldDocument> = {}): WorldDocument {
  return {
    ...emptyWorld(world),
    nodes: [{ id: nodeId("body"), kind: "body", parent: null, pose: transformAt(0, 0) }],
    ...extra,
  };
}

test("world motion integrates velocity and acceleration by fixed steps without committing", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source(bodyDocument());
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "body",
                  space: { kind: "world" },
                  velocity: { x: 10, y: 0 },
                  acceleration: { x: 20, y: 0 },
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const first = ok(session.step());
        expect(constructionPoint(first.state.construction, nodeId("body"), zero)!.x).toBeCloseTo(
          1.2,
          10,
        );
        expect(constructionPoint(first.state.construction, nodeId("body"), zero)!.y).toBe(0);
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));
        expect(first.state.outcomes[0]).toMatchObject({ node: "body", adjusted: false });
        const second = ok(session.step());
        expect(constructionPoint(second.state.construction, nodeId("body"), zero)).toEqual({
          x: 2.6000000000000005,
          y: 0,
        });
        expect(second.state.tick).toBe(runtimeTick(2));
        expect(String(session.observe()?.document.id)).toBe(world);
        expect(session.observe()?.tick).toBe(runtimeTick(2));
        session.dispose();
      }),
    ),
  );
});

test("frame-space motion follows the frame's linear transform and clamps speed", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source({
          ...emptyWorld(world),
          nodes: [
            {
              id: nodeId("frame"),
              kind: "frame",
              parent: null,
              pose: { ...transformAt(100, 0), rotation: Math.PI / 2 },
            },
            { id: nodeId("body"), kind: "body", parent: nodeId("frame"), pose: transformAt(0, 0) },
          ],
        });
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "body",
                  space: { kind: "frame", frame: "frame" },
                  velocity: { x: 100, y: 0 },
                  acceleration: zero,
                  maxSpeed: 10,
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const first = ok(session.step());
        expect(constructionPoint(first.state.construction, nodeId("body"), zero)).toEqual({
          x: 100,
          y: 1,
        });
        session.dispose();
      }),
    ),
  );
});

test("motion rejects missing and derived targets before a step", async () => {
  const document = {
    ...emptyWorld(world),
    nodes: [
      { id: "frame", kind: "frame", parent: null, pose: transformAt(0, 0) },
      { id: "body", kind: "body", parent: null, pose: transformAt(0, 0) },
    ],
    paths: [
      {
        frame: "frame",
        spec: { start: { x: 0, y: 0 }, segments: [{ kind: "line", to: { x: 100, y: 0 } }] },
        anchors: [{ id: "frame:anchor", at: { kind: "proportion", value: 0.5 }, policy: "reject" }],
      },
    ],
  } as const;
  const { execution, read } = source(document);
  const base = read();
  const rejected = (input: unknown) => {
    const result = compileMotion(input, base);
    expect(result).toBeInstanceOf(SimulationRejected);
    return (result as SimulationRejected).reason;
  };
  expect(
    rejected({
      id: "missing",
      version: 1,
      participants: [
        { node: "nope", space: { kind: "world" }, velocity: zero, acceleration: zero },
      ],
    }),
  ).toBe("node");
  expect(
    rejected({
      id: "derived",
      version: 1,
      participants: [
        { node: "frame:anchor", space: { kind: "world" }, velocity: zero, acceleration: zero },
      ],
    }),
  ).toBe("space");
  expect(
    rejected({
      id: "foreign",
      version: 1,
      participants: [
        {
          node: "body",
          space: { kind: "frame", frame: "nope" },
          velocity: zero,
          acceleration: zero,
        },
      ],
    }),
  ).toBe("space");
  expect(execution.read(worldId(world))).toBe(base);
});

test("a motion checkpoint commits atomically and an external edit makes the session stale", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source(bodyDocument());
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "body",
                  space: { kind: "world" },
                  velocity: { x: 10, y: 0 },
                  acceleration: zero,
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const stepped = ok(session.step());
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));
        const committed = session.commit();
        expect(committed).toHaveLength(1);
        expect(execution.read(worldId(world))!.revision).toBe(revision(1));
        expect(constructionPoint(execution.read(worldId(world))!, nodeId("body"), zero)).toEqual({
          x: 1,
          y: 0,
        });
        expect(stepped.state.construction.document).toEqual(
          execution.read(worldId(world))!.document,
        );

        const external = ok(
          execution.prepare([
            {
              world,
              edits: [{ kind: "move", id: nodeId("body"), edit: { translate: { x: 40, y: 0 } } }],
            },
          ]),
        );
        ok(execution.commit(external));
        const before = execution.read(worldId(world))!;
        expect(session.step()).toMatchObject({ reason: "stale" });
        expect(session.snapshot().phase).toBe("stale");
        expect(execution.read(worldId(world))).toBe(before);
        session.dispose();
      }),
    ),
  );
});

test("constraint motion preserves the authoritative relation and resolves its pose", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source({
          ...emptyWorld(world),
          nodes: [
            { id: nodeId("body"), kind: "body", parent: null, pose: transformAt(0, 0) },
            { id: nodeId("anchor"), kind: "anchor", parent: null, pose: transformAt(50, 0) },
          ],
          edges: [
            {
              id: relationshipId("body-anchor"),
              kind: "attachment",
              a: { node: nodeId("body"), scope: nodeId("body"), point: zero },
              b: { node: nodeId("anchor"), scope: nodeId("anchor"), point: { x: -50, y: 0 } },
            },
          ],
        });
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "body",
                  space: { kind: "world" },
                  velocity: { x: 10, y: 0 },
                  acceleration: zero,
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const stepped = ok(session.step());
        const body = constructionPoint(stepped.state.construction, nodeId("body"), zero)!;
        const anchor = constructionPoint(stepped.state.construction, nodeId("anchor"), {
          x: -50,
          y: 0,
        })!;
        expect(anchor).toEqual(body);
        expect(
          constructionPoint(stepped.state.construction, nodeId("anchor"), zero)!.x,
        ).toBeCloseTo(51, 10);
        expect(stepped.state.outcomes[0]).toMatchObject({ node: "body" });
        const committed = session.commit();
        expect(committed).toHaveLength(1);
        expect(
          constructionPoint(execution.read(worldId(world))!, nodeId("anchor"), { x: -50, y: 0 }),
        ).toEqual(constructionPoint(execution.read(worldId(world))!, nodeId("body"), zero));
        session.dispose();
      }),
    ),
  );
});

test("motion preserves a recorded distribution across an assembly", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source({
          ...emptyWorld(world),
          nodes: [
            { id: nodeId("a"), kind: "marker", parent: null, pose: transformAt(0, 0) },
            { id: nodeId("b"), kind: "marker", parent: null, pose: transformAt(50, 0) },
            { id: nodeId("c"), kind: "marker", parent: null, pose: transformAt(100, 0) },
          ],
          edges: [
            {
              id: relationshipId("assembly-gaps"),
              kind: "distribution",
              anchors: [
                { node: nodeId("a"), scope: nodeId("a"), point: zero },
                { node: nodeId("b"), scope: nodeId("b"), point: zero },
                { node: nodeId("c"), scope: nodeId("c"), point: zero },
              ],
              axis: { kind: "world", coordinate: "x" },
              spacing: { kind: "equal" },
            },
          ],
        });
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "a",
                  space: { kind: "world" },
                  velocity: { x: 10, y: 0 },
                  acceleration: zero,
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const stepped = ok(session.step());
        const a = constructionPoint(stepped.state.construction, nodeId("a"), zero)!.x;
        const b = constructionPoint(stepped.state.construction, nodeId("b"), zero)!.x;
        const c = constructionPoint(stepped.state.construction, nodeId("c"), zero)!.x;
        expect(b - a).toBeCloseTo(c - b, 8);
        expect(a).toBeCloseTo(1, 8);
        session.dispose();
      }),
    ),
  );
});

test("moving a path frame carries its derived anchor without making the anchor movable", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const { execution, read } = source({
          ...emptyWorld(world),
          nodes: [{ id: nodeId("frame"), kind: "frame", parent: null, pose: transformAt(0, 0) }],
          paths: [
            {
              frame: nodeId("frame"),
              spec: {
                start: { x: 0, y: 0 },
                segments: [{ kind: "line", to: { x: 100, y: 0 } }],
              },
              anchors: [
                {
                  id: nodeId("frame:anchor"),
                  at: { kind: "proportion", value: 0.5 },
                  policy: "reject",
                },
              ],
            },
          ],
        });
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "motion",
              version: 1,
              participants: [
                {
                  node: "frame",
                  space: { kind: "world" },
                  velocity: { x: 10, y: 0 },
                  acceleration: zero,
                },
              ],
            },
            read(),
          ),
        );
        const session = yield* startSimulationSession(
          compiled,
          motionBinding(execution, world),
          {},
        );
        session.start();
        const stepped = ok(session.step());
        expect(constructionPoint(stepped.state.construction, nodeId("frame:anchor"), zero)).toEqual(
          {
            x: 51,
            y: 0,
          },
        );
        const committed = session.commit();
        expect(committed).toHaveLength(1);
        expect(
          constructionPoint(execution.read(worldId(world))!, nodeId("frame:anchor"), zero),
        ).toEqual({
          x: 51,
          y: 0,
        });
        session.dispose();
      }),
    ),
  );
});
