import { nodeId, worldId } from "./contracts";
import { Effect } from "effect";
import { compileColliders } from "./collision-geometry";
import type { CollisionQueries } from "./collision-query";
import { projectLens } from "./lens";
import { compileMotionSimulation, motionBinding } from "./motion";
import { createObservationSessions } from "./observation-session";
import { startSimulationSession } from "./simulation";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { emptyWorld } from "./world-document";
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

/** Independent consumer: a nested moving footprint and two views of the same runtime. */
export function proveCollisionObservation(queries: CollisionQueries) {
  const world = "anonymous";
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const execution = ok(
          WorldExecution.open([
            {
              ...emptyWorld(world),
              nodes: [
                {
                  id: "carrier",
                  kind: "frame",
                  parent: null,
                  pose: {
                    ...transformAt(0, 0),
                    rotation: Math.PI / 2,
                    scale: { x: 2, y: 2 },
                  },
                },
                {
                  id: "axes",
                  kind: "frame",
                  parent: null,
                  pose: { ...transformAt(0, 0), rotation: Math.PI / 2 },
                },
                { id: "leaf", kind: "marker", parent: "carrier", pose: transformAt(1, 0) },
              ],
            },
          ]),
        );
        const committed = () => execution.read(worldId(world))!;
        const filter = { category: 1, mask: 1 };
        const colliders = ok(
          compileColliders({
            world,
            version: 1,
            colliders: [
              {
                id: "footprint",
                space: { kind: "node", node: "leaf" },
                center: zero,
                shape: { kind: "circle", radius: 0.25 },
                participation: "block",
                ...filter,
              },
              {
                id: "boundary",
                space: { kind: "world" },
                center: { x: 4.05, y: 2 },
                shape: { kind: "box", halfWidth: 0.05, halfHeight: 0.4 },
                participation: "block",
                ...filter,
              },
              {
                id: "probe",
                space: { kind: "world" },
                center: { x: 3.2, y: 2 },
                shape: { kind: "circle", radius: 0.25 },
                participation: "query",
                ...filter,
              },
            ],
          }),
        );
        const program = ok(
          compileMotionSimulation(
            { id: "step", version: 1, fixedStepMs: 20, maxStepsPerAdvance: 2 },
            {
              id: "move",
              version: 1,
              participants: [
                {
                  node: "carrier",
                  space: { kind: "frame", frame: "axes" },
                  velocity: { x: 0, y: -500 },
                  acceleration: zero,
                },
              ],
            },
            committed(),
            { colliders, queries },
          ),
        );
        const session = yield* startSimulationSession(
          program,
          motionBinding(execution, worldId(world)),
        );
        const lenses = createObservationSessions(worldId(world));
        const release = lenses.observations.bind(worldId(world), {
          read: session.observe,
          targets: (view) => [
            {
              id: "leaf",
              label: "Leaf",
              at: constructionPoint(view, nodeId("leaf"), zero)!,
              radius: 1,
            },
          ],
        });
        yield* Effect.addFinalizer(() => Effect.sync(release));
        const foreground = lenses.observations.foreground();
        const secondary = lenses.observations.secondary("read-only", { x: 1, y: 2, zoom: 2 })!;
        const initialScene = ok(queries.scene(colliders, committed()));
        check(
          ok(initialScene.overlaps("footprint")).length === 0,
          "Committed footprint is still at its origin",
        );
        session.start();
        const stepped = ok(session.step());
        const response = stepped.state.outcomes[0]!;
        check(
          response.obstruction?.a === "boundary" && response.obstruction.b === "footprint",
          "Inherited collider blocks frame-space motion of a parent that has no collider",
        );
        const runtime = session.observe()!;
        check(runtime === foreground.readWorld(), "Foreground reads the runtime sample");
        check(runtime === secondary.readWorld(), "Both Lenses share the exact accepted candidate");
        check(runtime.tick === 1 && session.snapshot().tick === 1, "One runtime step");
        const liveScene = ok(queries.scene(colliders, runtime));
        const livePair = ok(liveScene.overlaps("footprint"));
        check(
          livePair.length === 1 && livePair[0]?.b === "probe",
          "Runtime-only query reports the sensor but no penetrating blocker",
        );
        check(
          ok(initialScene.overlaps("footprint")).length === 0,
          "A newer read does not mutate the prior scene",
        );
        const leaf = constructionPoint(runtime, nodeId("leaf"), zero)!;
        const viewport = { width: 400, height: 300 };
        secondary.inspect(projectLens(secondary.read(), viewport, leaf), viewport);
        check(
          secondary.snapshot().selected === "leaf",
          "The secondary can inspect the moved marker",
        );
        check(
          lenses.authorize(secondary, "interact")?.reason === "read-only",
          "Secondary cannot edit",
        );
        check(
          session.snapshot().tick === 1 && committed().revision === 0,
          "Reads never step or publish",
        );
        const published = ok(session.commit());
        check(published.length === 1 && committed().revision === 1, "Only a checkpoint publishes");
        const nowCommitted = ok(queries.scene(colliders, committed()));
        check(
          JSON.stringify(ok(nowCommitted.overlaps("footprint"))) === JSON.stringify(livePair),
          "The checkpoint's ordinary World view agrees with the runtime query",
        );
        return { tick: runtime.tick, checkpoint: committed().revision, response: leaf.x };
      }),
    ),
  );
}
