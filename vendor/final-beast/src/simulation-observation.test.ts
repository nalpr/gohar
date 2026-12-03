import { nodeId, runtimeTick, worldId, revision } from "./contracts";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Container } from "pixi.js";
import { projectLens, type Lens } from "./lens";
import { compileMotionSimulation, motionBinding } from "./motion";
import { startSimulationSession, SimulationRejected } from "./simulation";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";
import { WorldNavigation, type WorldScene } from "./world-navigation";

const world = "runtime-observation";
const definition = {
  id: "runtime-motion",
  version: 1,
  fixedStepMs: 100,
  maxStepsPerAdvance: 8,
} as const;

function ok<A>(value: A | WorldRejected | SimulationRejected): A {
  if (value instanceof WorldRejected || value instanceof SimulationRejected) throw value;
  return value;
}

test("two Lenses read the same runtime simulation without stepping or committing it", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const execution = ok(
          WorldExecution.open([
            {
              ...emptyWorld(world),
              nodes: [{ id: "body", kind: "body", parent: null, pose: transformAt(0, 0) }],
            },
          ]),
        );
        const read = () => execution.read(worldId(world))!;
        const compiled = ok(
          compileMotionSimulation(
            definition,
            {
              id: "runtime-motion",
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
          motionBinding(execution, worldId(world)),
          {},
        );
        session.start();
        const viewport = { width: 400, height: 240 };
        let lens: Lens = { x: 0, y: 0, zoom: 1 };
        const camera = {
          read: () => lens,
          write: (value: Lens) => {
            lens = value;
          },
          viewport: () => viewport,
          zoomRange: { min: 0.1, max: 8 },
        };
        let taps = 0;
        const scene: WorldScene = {
          id: world,
          view: () => ({ container: new Container(), sync: () => {} }),
          tick: () => {},
          tap: () => {
            taps++;
          },
        };
        const nav = new WorldNavigation(camera, scene, []);
        const unbind = nav.observations.bind(worldId(world), {
          read: session.observe,
          targets: (observed) =>
            observed.document.nodes.map(({ id }) => ({
              id,
              label: id,
              at: constructionPoint(observed, id, zero)!,
              radius: 8,
            })),
        });
        const foreground = nav.observations.foreground();
        const secondary = nav.observations.secondary("overview", { x: 0, y: 0, zoom: 1 })!;

        expect(foreground.readWorld()).toBe(secondary.readWorld());
        expect(foreground.readWorld()).toMatchObject({ kind: "runtime", tick: 0 });
        expect(foreground.readWorld()).not.toHaveProperty("revision");
        const before = session.snapshot().tick;
        expect(foreground.readWorld()).toBe(secondary.readWorld());
        expect(session.snapshot().tick).toBe(before);
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));

        const first = ok(session.step());
        const runtime = session.observe();
        expect(runtime).toBeDefined();
        expect(foreground.readWorld()).toBe(runtime);
        expect(secondary.readWorld()).toBe(runtime);
        expect(runtime!.tick).toBe(runtimeTick(1));
        expect(session.snapshot().tick).toBe(runtimeTick(1));
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));
        expect(constructionPoint(first.state.construction, nodeId("body"), zero)!.x).toBeCloseTo(
          1,
          10,
        );

        expect(nav.authorize(secondary, "interact")).toMatchObject({ reason: "read-only" });
        expect(nav.tap(secondary, { x: 200, y: 120 })).toMatchObject({ reason: "read-only" });
        expect(taps).toBe(0);
        secondary.inspect(projectLens(lens, viewport, { x: 1, y: 0 }), viewport);
        expect(secondary.snapshot().selected).toBe("body");
        expect(foreground.readWorld()).toBe(secondary.readWorld());
        expect(session.snapshot().tick).toBe(runtimeTick(1));
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));

        const committed = session.commit();
        expect(committed).toHaveLength(1);
        expect(execution.read(worldId(world))!.revision).toBe(revision(1));
        expect(foreground.readWorld()).toBe(runtime);
        expect(secondary.readWorld()).toBe(runtime);
        const next = ok(session.step());
        expect(next.state.tick).toBe(runtimeTick(2));
        expect(foreground.readWorld()).toBe(session.observe());
        expect(secondary.readWorld()).toBe(session.observe());
        expect(execution.read(worldId(world))!.revision).toBe(revision(1));
        unbind();
        nav.root.destroy({ children: true });
        session.dispose();
      }),
    ),
  );
});
