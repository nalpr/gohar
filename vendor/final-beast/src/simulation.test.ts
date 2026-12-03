import { runtimeTick, worldId, nodeId, revision } from "./contracts";
import { expect, test } from "bun:test";
import { Deferred, Effect, Fiber } from "effect";
import {
  compileSimulation,
  SimulationRejected,
  startSimulationSession,
  type SimulationBinding,
} from "./simulation";
import { transformAt } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution, checkpoint } from "./world-execution";

const world = worldId("simulation");
const definition = {
  id: "counter",
  version: 1,
  fixedStepMs: 20,
  maxStepsPerAdvance: 3,
} as const;

function ok<A>(value: A | WorldRejected | SimulationRejected): A {
  if (value instanceof WorldRejected || value instanceof SimulationRejected) throw value;
  return value;
}

function binding(execution: WorldExecution): SimulationBinding<{ moves: number }> {
  const port = checkpoint(execution, worldId(world));
  return {
    port,
    prepare: (state) =>
      port.prepare([
        {
          kind: "move",
          id: nodeId("body"),
          edit: { translate: { x: state.moves * 2, y: 0 } },
        },
      ]),
  };
}

function counterWorld() {
  return ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [{ id: "body", kind: "body", parent: null, pose: transformAt(0, 0) }],
      },
    ]),
  );
}

test("overrun admits no time; a rejected substep keeps only the successful prefix and fractional tail", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const execution = counterWorld();
        const calls: number[] = [];
        const compiled = ok(
          compileSimulation(definition, {
            initial: () => ({ moves: 0 }),
            step: (state: { moves: number }, rejectAt: number | undefined, tick: number) => {
              calls.push(tick);
              return rejectAt === tick
                ? new SimulationRejected({ reason: "state" })
                : { moves: state.moves + 1 };
            },
          }),
        );
        const session = yield* startSimulationSession(compiled, binding(execution));
        session.start();
        expect(session.advance(10)).toMatchObject({ tick: 0 });
        expect(session.advance(100)).toMatchObject({ reason: "overrun" });
        expect(calls).toEqual([]);
        expect(session.advance(10)).toMatchObject({ tick: 1, elapsedMs: 20 });
        expect(session.advance(65, 2)).toMatchObject({ reason: "state" });
        expect(session.snapshot()).toMatchObject({ tick: 2, elapsedMs: 40, state: { moves: 2 } });
        expect(execution.read(worldId(world))?.revision).toBe(revision(0));
        expect(session.advance(0)).toMatchObject({ tick: 2 });
        expect(calls).toEqual([0, 1, 2]);
        expect(session.pause()).toMatchObject({ phase: "paused" });
        expect(session.advance(99)).toMatchObject({ reason: "lifecycle" });
        expect(session.resume()).toMatchObject({ phase: "running" });
        expect(session.advance(15)).toMatchObject({ tick: 3 });
        expect(calls).toEqual([0, 1, 2, 2]);
        expect(session.advance(40, 3)).toMatchObject({ reason: "state" });
        expect(session.advance(0)).toMatchObject({ tick: 3 });
        expect(session.advance(20)).toMatchObject({ tick: 4 });
        expect(calls).toEqual([0, 1, 2, 2, 3, 3]);
      }),
    ),
  );
});

test("stop, dispose, scope exit and interruption retire the session and release one subscription", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const compiled = ok(
        compileSimulation(definition, {
          initial: () => ({ moves: 0 }),
          step: (state: { moves: number }) => ({ moves: state.moves + 1 }),
        }),
      );
      for (const exit of ["stop", "dispose", "scope", "interrupt"] as const) {
        const execution = counterWorld();
        const observe = execution.observe.bind(execution);
        let active = 0;
        let releases = 0;
        let notices = 0;
        execution.observe = (id, receive) => {
          active++;
          const release = observe(id, (snapshot) => {
            notices++;
            receive(snapshot);
          });
          return () => {
            active--;
            releases++;
            release();
          };
        };
        const port = binding(execution);
        let prepares = 0;
        const open = startSimulationSession(compiled, {
          ...port,
          prepare: (state, base) => {
            prepares++;
            return port.prepare(state, base);
          },
        });
        const assertClosed = (session: Effect.Success<typeof open>, revision: number) => {
          expect(session.snapshot()).toMatchObject({ phase: "stopped", tick: 0 });
          for (const action of [
            () => session.start(),
            () => session.pause(),
            () => session.resume(),
            () => session.step(),
            () => session.advance(20),
            () => session.commit(),
          ]) {
            expect(action()).toMatchObject({ reason: "lifecycle", detail: "stopped" });
          }
          expect(prepares).toBe(0);
          expect(Number(execution.read(world)?.revision)).toBe(revision);
          expect([active, releases]).toEqual([0, 1]);
        };
        const publish = () =>
          ok(execution.commit(ok(port.prepare({ moves: 1 }, execution.read(worldId(world))!))));
        if (exit === "interrupt") {
          const ready = yield* Deferred.make<Effect.Success<typeof open>>();
          const fiber = yield* Effect.forkChild(
            Effect.scoped(
              Effect.gen(function* () {
                const session = yield* open;
                session.start();
                yield* Deferred.succeed(ready, session);
                return yield* Effect.never;
              }),
            ),
          );
          const session = yield* Deferred.await(ready);
          yield* Fiber.interrupt(fiber);
          assertClosed(session, 0);
          publish();
        } else {
          const session = yield* Effect.scoped(
            Effect.gen(function* () {
              const session = yield* open;
              session.start();
              if (exit === "dispose") session.pause();
              publish(); // Already queued when teardown removes the callback.
              if (exit === "stop") expect(session.stop()).toMatchObject({ phase: "stopped" });
              if (exit === "dispose") {
                session.dispose();
                session.dispose();
              }
              if (exit !== "scope") assertClosed(session, 1);
              return session;
            }),
          );
          assertClosed(session, 1);
        }
        yield* Effect.promise(() => Promise.resolve());
        expect(notices).toBe(0);
      }
    }),
  );
});

test("older own checkpoint notifications cannot stale a newer base but an external commit still does", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const execution = counterWorld();
        const port = binding(execution);
        const compiled = ok(
          compileSimulation(definition, {
            initial: () => ({ moves: 1 }),
            step: (state: { moves: number }) => ({ moves: state.moves + 1 }),
          }),
        );
        const session = yield* startSimulationSession(compiled, port);
        session.start();
        expect(ok(session.commit())[0]?.revision).toBe(revision(1));
        expect(ok(session.commit())[0]?.revision).toBe(revision(2));
        yield* Effect.promise(() => Promise.resolve());
        expect(session.snapshot()).toMatchObject({ phase: "running", baseRevision: 2 });
        ok(execution.commit(ok(port.prepare({ moves: 1 }, execution.read(worldId(world))!))));
        expect(session.step()).toMatchObject({ reason: "stale" });
        expect(session.commit()).toMatchObject({ reason: "stale" });
        expect(session.snapshot()).toMatchObject({ phase: "stale", tick: 0, baseRevision: 2 });
        expect(execution.read(worldId(world))?.revision).toBe(revision(3));
      }),
    ),
  );
});

test("a session advances by exact fixed steps and keeps time out of the program", async () => {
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
        const program = {
          initial: () => ({ moves: 0 }),
          step: (state: { moves: number }, input: number | undefined) => ({
            moves: state.moves + (input ?? 1),
          }),
        };
        const compiled = ok(compileSimulation(definition, program));
        const session = yield* startSimulationSession(compiled, binding(execution), {});
        expect(session.snapshot().phase).toBe("ready");
        expect(session.snapshot().tick).toBe(runtimeTick(0));
        expect(session.step()).toMatchObject({ reason: "lifecycle" });
        expect(session.start()).toMatchObject({ phase: "running" });
        expect(session.start()).toMatchObject({ reason: "lifecycle" });
        expect(session.step()).toMatchObject({ tick: 1 });
        const advanced = session.advance(50);
        expect(advanced).toMatchObject({ tick: 3, elapsedMs: 60 });
        expect(session.snapshot().tick).toBe(runtimeTick(3));
        expect(session.pause()).toMatchObject({ phase: "paused" });
        expect(session.step()).toMatchObject({ reason: "lifecycle" });
        expect(session.advance(20)).toMatchObject({ reason: "lifecycle" });
        expect(session.resume()).toMatchObject({ phase: "running" });
        expect(session.advance(10)).toMatchObject({ tick: 4 });
        expect(session.advance(10)).toMatchObject({ tick: 4 });
        expect(session.advance(10)).toMatchObject({ tick: 5 });
        session.stop();
        expect(session.snapshot().phase).toBe("stopped");
        expect(session.step()).toMatchObject({ reason: "lifecycle" });
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));
        session.dispose();
      }),
    ),
  );
});

test("sessions reject overrun, preserve runtime state across commit, and go stale on external edits", async () => {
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
        const program = {
          initial: () => ({ moves: 0 }),
          step: (state: { moves: number }) => ({ moves: state.moves + 1 }),
        };
        const compiled = ok(compileSimulation(definition, program));
        const session = yield* startSimulationSession(compiled, binding(execution), {});
        session.start();
        expect(session.advance(100)).toMatchObject({ reason: "overrun" });
        expect(session.snapshot().tick).toBe(runtimeTick(0));
        session.step();
        expect(execution.read(worldId(world))!.revision).toBe(revision(0));
        const committed = session.commit();
        expect(committed).toHaveLength(1);
        expect(execution.read(worldId(world))!.revision).toBe(revision(1));
        expect(session.snapshot().baseRevision).toBe(revision(1));
        session.step();
        const external = ok(
          execution.prepare([
            {
              world,
              edits: [{ kind: "move", id: nodeId("body"), edit: { translate: { x: 50, y: 0 } } }],
            },
          ]),
        );
        ok(execution.commit(external));
        yield* Effect.promise(() => Promise.resolve());
        const before = execution.read(worldId(world));
        expect(session.snapshot().phase).toBe("stale");
        expect(session.step()).toMatchObject({ reason: "stale" });
        expect(session.snapshot().phase).toBe("stale");
        expect(execution.read(worldId(world))).toBe(before);
        expect(session.commit()).toMatchObject({ reason: "stale" });
        session.dispose();
      }),
    ),
  );
});

test("invalid authored definitions and runtime configuration are rejected before a session opens", async () => {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [{ id: "body", kind: "body", parent: null, pose: transformAt(0, 0) }],
      },
    ]),
  );
  const program = {
    initial: () => ({ moves: 0 }),
    step: (state: { moves: number }) => state,
  };
  expect(compileSimulation({ ...definition, fixedStepMs: 0 }, program)).toBeInstanceOf(
    SimulationRejected,
  );
  const compiled = ok(compileSimulation(definition, program));
  const failure = await Effect.runPromise(
    Effect.scoped(
      Effect.flip(startSimulationSession(compiled, binding(execution), { seed: "bad" })),
    ),
  );
  expect(failure).toBeInstanceOf(SimulationRejected);
  expect(failure.reason).toBe("config");
  expect(execution.read(worldId(world))!.revision).toBe(revision(0));
});

test("independent sessions share a base revision but not runtime time", async () => {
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
        const program = {
          initial: () => ({ moves: 0 }),
          step: (state: { moves: number }) => ({ moves: state.moves + 1 }),
        };
        const compiled = ok(compileSimulation(definition, program));
        const a = yield* startSimulationSession(compiled, binding(execution), {});
        const b = yield* startSimulationSession(compiled, binding(execution), {});
        a.start();
        b.start();
        a.step();
        expect(a.snapshot().tick).toBe(runtimeTick(1));
        expect(b.snapshot().tick).toBe(runtimeTick(0));
        expect(a.snapshot().state).toEqual({ moves: 1 });
        expect(b.snapshot().state).toEqual({ moves: 0 });
        const committed = a.commit();
        expect(committed).toHaveLength(1);
        expect(b.snapshot().phase).toBe("running");
        expect(b.step()).toMatchObject({ reason: "stale" });
        expect(b.snapshot().phase).toBe("stale");
        a.dispose();
        b.dispose();
      }),
    ),
  );
});

test("a checkpoint port cannot publish another lineage's prepared transaction", () => {
  const execution = ok(
    WorldExecution.open([
      {
        ...emptyWorld(world),
        nodes: [{ id: nodeId("body"), kind: "body", parent: null, pose: transformAt(0, 0) }],
      },
      {
        ...emptyWorld("other"),
        nodes: [{ id: nodeId("body"), kind: "body", parent: null, pose: transformAt(0, 0) }],
      },
    ]),
  );
  const first = checkpoint(execution, worldId(world));
  const second = checkpoint(execution, worldId("other"));
  const foreign = ok(
    second.prepare([{ kind: "move", id: nodeId("body"), edit: { translate: { x: 4, y: 0 } } }]),
  );
  expect(first.commit(foreign)).toMatchObject({ reason: "proposal" });
  expect(Number(execution.read(worldId("other"))!.revision)).toBe(0);
});
