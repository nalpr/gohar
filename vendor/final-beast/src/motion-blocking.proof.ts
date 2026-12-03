import { nodeId, relationshipId, worldId } from "./contracts";
import { Effect } from "effect";
import { compileColliders } from "./collision-geometry";
import type { CollisionQueries } from "./collision-query";
import { compileMotionSimulation, motionBinding } from "./motion";
import { MotionCollisionRejected } from "./motion-blocking";
import { startSimulationSession } from "./simulation";
import { transformAt } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { emptyWorld, type WorldDocument } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A): Exclude<A, Error>;
function ok(value: unknown) {
  if (value instanceof Error) throw value;
  if (value === undefined) throw new Error("Missing proof value");
  return value;
}

function check(condition: unknown, diagnostic: string): asserts condition {
  if (!condition) throw new Error(diagnostic);
}

const point = (x: number, y = 0) => ({ x, y });
const origin = point(0);
const near = (a: number, b: number) => Math.abs(a - b) < 1e-7;
const anchor = (node: string, at = origin) => ({
  node: nodeId(node),
  scope: nodeId(node),
  point: at,
});
const node = (id: string, x: number, y: number, parent: string | null = null) => ({
  id: nodeId(id),
  kind: "part",
  parent: parent === null ? null : nodeId(parent),
  pose: transformAt(x, y),
});
const world = worldId("assembly");
const fixture: WorldDocument = {
  ...emptyWorld(world),
  nodes: [
    node("driver", 0, 0),
    node("child", 0, 1, "driver"),
    node("carrier", 0, 3),
    node("a", 0, 6),
    node("b", 2, 6),
    node("c", 4, 6),
  ],
  paths: [
    {
      frame: nodeId("driver"),
      spec: { start: origin, segments: [{ kind: "line", to: point(4) }] },
      anchors: [
        { id: nodeId("derived"), at: { kind: "proportion", value: 0.5 }, policy: "reject" },
      ],
    },
  ],
  edges: [
    {
      id: relationshipId("carry"),
      kind: "attachment",
      a: anchor("driver", point(0, 3)),
      b: anchor("carrier"),
    },
    {
      id: relationshipId("carrier-axis"),
      kind: "alignment",
      a: anchor("carrier"),
      b: anchor("a"),
      axis: { kind: "local", coordinate: "x", frame: nodeId("driver") },
    },
    {
      id: relationshipId("member-gaps"),
      kind: "distribution",
      anchors: [anchor("a"), anchor("b"), anchor("c")],
      axis: { kind: "world", coordinate: "x" },
      spacing: { kind: "fixed", gaps: 2 },
    },
  ],
};
const collider = (id: string, node: string) => ({
  id,
  space: { kind: "node", node },
  center: origin,
  shape: { kind: "circle", radius: 0.5 },
  participation: "block",
  category: 1,
  mask: 1,
});
const fixed = (id: string, center: { x: number; y: number }) => ({
  id,
  space: { kind: "world" },
  center,
  shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.4 },
  participation: "block",
  category: 1,
  mask: 1,
});
const simulation = { id: "translation", version: 1, fixedStepMs: 20, maxStepsPerAdvance: 3 };
const motion = {
  id: "driver",
  version: 1,
  participants: [
    { node: "driver", space: { kind: "world" }, velocity: point(500), acceleration: origin },
  ],
};

export function proveBlockingMotion(queries: CollisionQueries) {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const execution = ok(WorldExecution.open([fixture]));
        const before = execution.read(worldId(world))!;
        const colliders = ok(
          compileColliders({
            world,
            version: 1,
            colliders: [
              collider("driver", "driver"),
              collider("child", "child"),
              collider("end", "c"),
              fixed("wall", point(8.05, 6)),
              { ...fixed("visible-to-queries", point(1, 0)), participation: "query" },
              { ...fixed("excluded", point(2, 0)), mask: 0 },
            ],
          }),
        );
        const endSweeps: number[] = [];
        const inspectedQueries: CollisionQueries = {
          scene(definition, view) {
            const scene = queries.scene(definition, view);
            if (scene instanceof Error) return scene;
            return {
              ...scene,
              sweep(a, b, da, db) {
                if (a === "end" && b === "wall") endSweeps.push(da.x);
                return scene.sweep(a, b, da, db);
              },
            };
          },
        };
        const blocking = { queries: inspectedQueries, colliders };
        const compiled = ok(compileMotionSimulation(simulation, motion, before, blocking));
        const session = yield* startSimulationSession(compiled, motionBinding(execution, world));
        session.start();
        const stepped = ok(session.step());
        const outcome = stepped.state.outcomes[0];
        check(
          outcome?.obstruction?.a === "end" && outcome.obstruction.b === "wall",
          "Clear driver still blocks when the solver-propagated end reaches the thin wall",
        );
        check(near(outcome.requested.x, 10), "Integrate requested velocity exactly once");
        const dx = outcome.resolved.x;
        check(
          dx > 3.48 && dx < 3.5 && near(outcome.residual.x, 10 - dx),
          "Report the clipped move",
        );
        check(
          endSweeps.length === 2 && near(endSweeps[0]!, 10) && near(endSweeps[1]!, dx),
          "Sweep the original and verify the actual restaged alternative",
        );
        check(
          stepped.state.bodies["driver"]?.velocity.x === 500,
          "Blocking does not rewrite intent velocity",
        );
        const at = (id: string) =>
          constructionPoint(stepped.state.construction, nodeId(id), origin)!;
        check(near(at("carrier").x, dx) && at("carrier").y === 3, "Preserve attachment");
        check(near(at("a").x, at("carrier").x) && at("a").y === 6, "Preserve live alignment");
        check(
          near(at("b").x - at("a").x, 2) && near(at("c").x - at("b").x, 2),
          "Preserve distribution",
        );
        check(near(at("child").x, dx) && at("child").y === 1, "Preserve descendant inheritance");
        check(near(at("derived").x, dx + 2), "Moving the path frame carries its derived anchor");
        check(
          execution.read(worldId(world)) === before,
          "A collision-checked step is not a commit",
        );
        const checkpoint = ok(session.commit())[0];
        check(checkpoint?.revision === 1, "Explicit revision-checked checkpoint publishes once");
        check(
          near(constructionPoint(checkpoint, nodeId("derived"), origin)!.x, dx + 2),
          "Checkpoint preserves solved path poses",
        );

        const invalidMotion = {
          ...motion,
          participants: [...motion.participants, { ...motion.participants[0], node: "b" }],
        };
        const multi = compileMotionSimulation(simulation, invalidMotion, checkpoint, blocking);
        check(
          multi instanceof MotionCollisionRejected && multi.issue.kind === "driver-count",
          "Reject a second driver",
        );
        const overlapping = ok(
          compileColliders({
            world,
            version: 1,
            colliders: [collider("end", "c"), fixed("overlap", point(at("c").x, 6))],
          }),
        );
        const stuck = yield* startSimulationSession(
          ok(
            compileMotionSimulation(simulation, motion, checkpoint, {
              queries,
              colliders: overlapping,
            }),
          ),
          motionBinding(execution, world),
        );
        stuck.start();
        const saved = stuck.snapshot();
        const observed = stuck.observe();
        const failure = stuck.step([{ node: nodeId("driver"), velocity: point(-500) }]);
        check(
          failure instanceof MotionCollisionRejected &&
            failure.issue.kind === "initial-overlap" &&
            failure.issue.hit.a === "end" &&
            failure.issue.hit.b === "overlap",
          "No automatic depenetration when a constrained blocking member starts overlapped",
        );
        const rejected = stuck.snapshot();
        check(
          rejected.tick === saved.tick &&
            rejected.state === saved.state &&
            stuck.observe() === observed &&
            execution.read(worldId(world)) === checkpoint,
          "Reject atomically: no tick, motion intents, runtime candidate, pose, or revision changes",
        );
        return {
          clipped: dx,
          obstruction: ["end", "wall"],
          committedRevision: checkpoint.revision,
        };
      }),
    ),
  );
}
