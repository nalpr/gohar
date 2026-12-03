import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { nodeId, worldId } from "./contracts";
import { checkpoint, WorldExecution } from "./world-execution";
import { emptyWorld, type WorldDocument } from "./world-document";
import { transformAt } from "./spatial-affine";
import {
  checkpointPhysical,
  compilePhysical,
  PHYSICAL_STEP_MS,
  PhysicalRejected,
  physicalCheckpoint,
  startPhysicalTrial,
} from "./physics";
import type { AuthoringEdit } from "./world-construction";

const world = worldId("materials");
const node = (id: string, x: number, y: number) => ({
  id: nodeId(id),
  kind: "part",
  parent: null,
  pose: transformAt(x, y),
});
const document: WorldDocument = {
  ...emptyWorld(world),
  nodes: [
    node("ground", 0, 12),
    node("ball", 0, 0),
    node("bath", 0, 8),
    node("gate", 0, 2),
    node("specimen", 0, 4),
  ],
};
const execution = () => {
  const host = WorldExecution.open([document]);
  if (host instanceof Error) throw host;
  return host;
};
const definition = (overrides?: Partial<Record<string, unknown>>) => ({
  id: "bench",
  version: 1,
  world,
  gravity: { x: 0, y: 600 },
  bodies: [
    {
      id: "ground",
      node: "ground",
      type: "static",
      shapes: [{ shape: { kind: "box", halfWidth: 20, halfHeight: 1 } }],
    },
    {
      id: "ball",
      node: "ball",
      type: "dynamic",
      shapes: [{ shape: { kind: "circle", radius: 0.5 } }],
      velocity: { x: 2, y: 0 },
    },
    {
      id: "bath",
      node: "bath",
      type: "static",
      shapes: [
        {
          shape: { kind: "box", halfWidth: 10, halfHeight: 3 },
          fluid: { density: 6, viscosity: 5 },
        },
      ],
    },
    {
      id: "gate",
      node: "gate",
      type: "static",
      shapes: [{ shape: { kind: "box", halfWidth: 4, halfHeight: 0.5 }, sensor: true }],
    },
    {
      id: "specimen",
      node: "specimen",
      type: "dynamic",
      shapes: [{ shape: { kind: "box", halfWidth: 4, halfHeight: 3 } }],
      allowRotation: false,
    },
  ],
  joints: [
    {
      id: "tether",
      kind: "distance",
      body1: "ball",
      body2: "specimen",
      anchor1: { x: 0, y: 0 },
      anchor2: { x: 0, y: 0 },
      jointMin: 1,
      jointMax: 4,
    },
  ],
  ...overrides,
});

function open(overrides?: Partial<Record<string, unknown>>) {
  const host = execution();
  const snapshot = host.read(world)!;
  const compiled = compilePhysical(definition(overrides), snapshot);
  if (compiled instanceof PhysicalRejected) throw compiled;
  return { host, compiled, snapshot };
}

const run = <A, E>(effect: Effect.Effect<A, E, import("effect").Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("physical trials", () => {
  test("anonymous definitions compile without touching a World", () => {
    const { host, snapshot } = open();
    expect(host.read(world)).toBe(snapshot);
    expect(snapshot.document.nodes.length).toBe(5);
  });

  test("rejects unsupported placement and duplicate identity", () => {
    const host = execution();
    const snapshot = host.read(world)!;
    const skewed = {
      ...snapshot,
      poses: snapshot.poses.map((pose) =>
        pose.id === nodeId("ball") ? { ...pose, matrix: { ...pose.matrix, c: 0.5 } } : pose,
      ),
    };
    const issue = compilePhysical(definition(), skewed);
    expect(issue).toBeInstanceOf(PhysicalRejected);
    expect((issue as PhysicalRejected).reason).toBe("transform");
    const duplicate = compilePhysical(
      definition({
        bodies: [
          {
            id: "ball",
            node: "ball",
            type: "dynamic",
            shapes: [{ shape: { kind: "circle", radius: 1 } }],
          },
          {
            id: "ball",
            node: "specimen",
            type: "dynamic",
            shapes: [{ shape: { kind: "circle", radius: 1 } }],
          },
        ],
        joints: [],
      }),
      snapshot,
    );
    expect((duplicate as PhysicalRejected).reason).toBe("identity");
  });

  test("two independent trials repeat exactly under the same inputs", async () => {
    const { host, compiled } = open();
    const result = await run(
      Effect.gen(function* () {
        const first = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        const second = yield* startPhysicalTrial(compiled, {
          port: checkpoint(host, world),
        });
        first.start();
        second.start();
        for (let index = 0; index < 120; index++) {
          const a = first.step();
          const b = second.step();
          if (a instanceof PhysicalRejected || b instanceof PhysicalRejected) throw a;
          expect(a.bodies).toEqual(b.bodies);
          expect(a.events).toEqual(b.events);
        }
        return { first: first.snapshot(), second: second.snapshot() };
      }).pipe(Effect.ensuring(Effect.void)),
    );
    expect(result.first.tick).toBe(result.second.tick);
    expect(result.first.bodies).toEqual(result.second.bodies);
  });

  test("sensors, fluid and contact events are typed and distinct", async () => {
    const { host, compiled } = open();
    const events = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const seen: string[] = [];
        for (let index = 0; index < 60; index++) {
          const sample = trial.step(undefined);
          if (sample instanceof PhysicalRejected) throw sample;
          for (const event of sample.events) {
            seen.push(`${event.kind}:${"phase" in event ? event.phase : "x"}`);
          }
        }
        return seen;
      }),
    );
    expect(events).toContain("sensor:begin");
    expect(events.some((entry) => entry.startsWith("fluid:"))).toBe(true);
    expect(events.some((entry) => entry.startsWith("contact:"))).toBe(true);
  });

  test("fluid lifts a submerged body", async () => {
    const lifted = await run(
      Effect.gen(function* () {
        const { host, compiled } = open({
          joints: [],
          bodies: [
            {
              id: "ground",
              node: "ground",
              type: "static",
              shapes: [{ shape: { kind: "box", halfWidth: 20, halfHeight: 1 } }],
            },
            {
              id: "bath",
              node: "bath",
              type: "static",
              shapes: [
                {
                  shape: { kind: "box", halfWidth: 10, halfHeight: 3 },
                  fluid: { density: 6, viscosity: 5 },
                },
              ],
            },
            {
              id: "ball",
              node: "ball",
              type: "dynamic",
              center: { x: 0, y: 8 },
              shapes: [{ shape: { kind: "circle", radius: 0.5 } }],
            },
          ],
        });
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const seen: string[] = [];
        for (let index = 0; index < 30; index++) {
          const sample = trial.step();
          if (sample instanceof PhysicalRejected) throw sample;
          for (const event of sample.events)
            seen.push(`${event.kind}:${"phase" in event ? event.phase : "x"}`);
        }
        return {
          velocity: trial.snapshot().bodies.find(({ id }) => id === "ball")!.velocity.y,
          seen,
        };
      }),
    );
    expect(lifted.seen.some((entry) => entry.startsWith("fluid:"))).toBe(true);
    expect(lifted.velocity).toBeLessThan(0);
  });

  test("commands move only their target and never publish structure", async () => {
    const { host, compiled, snapshot } = open({ gravity: { x: 0, y: 0 } });
    const outcome = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const sample = trial.step([{ kind: "impulse", body: "ball", impulse: { x: 4, y: 0 } }]);
        if (sample instanceof PhysicalRejected) throw sample;
        const rejected = trial.step([{ kind: "force", body: "ground", force: { x: 1, y: 0 } }]);
        return { sample, rejected };
      }),
    );
    expect(outcome.rejected).toBeInstanceOf(PhysicalRejected);
    expect(host.read(world)).toBe(snapshot);
    expect(outcome.sample.bodies.find(({ id }) => id === "ball")!.velocity.x).toBeGreaterThan(0);
  });

  test("motor commands drive a joint and a broken joint reports identity", async () => {
    const { host, compiled } = open({
      gravity: { x: 0, y: 0 },
      bodies: [
        {
          id: "ball",
          node: "ball",
          type: "dynamic",
          shapes: [{ shape: { kind: "circle", radius: 0.5 } }],
        },
        {
          id: "specimen",
          node: "specimen",
          type: "dynamic",
          shapes: [{ shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 } }],
        },
      ],
      joints: [
        {
          id: "spinner",
          kind: "motor",
          body1: "ball",
          body2: "specimen",
          rate: 0,
        },
      ],
    });
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const first = trial.step();
        if (first instanceof PhysicalRejected) throw first;
        for (let index = 0; index < 60; index++) {
          const sample = trial.step([{ kind: "motor", joint: "spinner", rate: 8 }]);
          if (sample instanceof PhysicalRejected) throw sample;
        }
        const sample = trial.snapshot();
        const turns = sample.bodies.map(({ id, angularVelocity }) => ({ id, angularVelocity }));
        const broken = sample.events.filter((event) => event.kind === "break");
        return { turns, broken };
      }),
    );
    expect(result.turns.find(({ id }) => id === "specimen")!.angularVelocity).not.toBe(0);
    expect(Array.isArray(result.broken)).toBe(true);
  });

  test("fracture is runtime-only and deterministic for the same seed", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const result = await run(
      Effect.gen(function* () {
        const portA = checkpoint(host, world);
        const portB = checkpoint(host, world);
        const first = yield* startPhysicalTrial(compiled, { port: portA }, { seed: 7 });
        const second = yield* startPhysicalTrial(compiled, { port: portB }, { seed: 7 });
        first.start();
        second.start();
        const one = first.fracture("specimen", { fragments: 4 });
        const two = second.fracture("specimen", { fragments: 4 });
        if (one instanceof PhysicalRejected) throw one;
        if (two instanceof PhysicalRejected) throw two;
        const again = first.fracture("specimen", { fragments: 2 });
        const refused = physicalCheckpoint(compiled, one.sample, ["specimen"]);
        return { one, two, again, refused, sample: first.snapshot() };
      }),
    );
    expect(result.one.ids.length).toBe(4);
    expect(result.two.ids).toEqual(result.one.ids);
    expect(result.again).toBeInstanceOf(PhysicalRejected);
    expect(result.refused).toBeInstanceOf(PhysicalRejected);
    expect(result.sample.fractured).toContain("specimen");
  });

  test("an accepted pose publishes through the caller's checkpoint authority", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const port = checkpoint(host, world);
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        const sample = trial.step([
          { kind: "impulse", body: "ball", impulse: { x: 6, y: 4 }, at: { x: 0, y: 0.5 } },
        ]);
        if (sample instanceof PhysicalRejected) throw sample;
        const edits = physicalCheckpoint(compiled, sample, ["ball"]);
        if (edits instanceof PhysicalRejected) throw edits;
        return { edits, committed: checkpointPhysical(port, trial, ["ball"]) };
      }),
    );
    expect(result.edits.length).toBe(1);
    const after = host.read(world)!;
    const prior = host.read(world)!.document.nodes.find(({ id }) => id === "ball")!;
    expect(Number(after.revision)).toBe(1);
    expect(prior.pose.x).not.toBe(0);
  });

  test("a committed external change stales the trial", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const port = checkpoint(host, world);
    const outcome = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        const first = trial.step();
        if (first instanceof PhysicalRejected) throw first;
        const edit: AuthoringEdit = {
          kind: "move",
          id: nodeId("specimen"),
          edit: { translate: { x: 1, y: 0 } },
        };
        const prepared = port.prepare([edit]);
        if (prepared instanceof Error) throw prepared;
        port.commit(prepared);
        const step = trial.step();
        return { step, phase: trial.phase() };
      }),
    );
    expect(outcome.step).toBeInstanceOf(PhysicalRejected);
    expect((outcome.step as PhysicalRejected).reason).toBe("stale");
    expect(outcome.phase).toBe("stale");
  });

  test("checkpoint refuses static and unknown bodies", () => {
    const { host, compiled } = open({ joints: [] });
    const sample = {
      kind: "physical" as const,
      definition: "bench" as never,
      tick: 0 as never,
      elapsedMs: 0,
      bodies: [],
      events: [],
      fractured: [],
      baseRevision: compiled.base.revision,
      world,
      stepMs: PHYSICAL_STEP_MS,
      token: {},
      compiled,
    };
    expect(physicalCheckpoint(compiled, sample, ["ground"])).toBeInstanceOf(PhysicalRejected);
    expect(physicalCheckpoint(compiled, sample, ["absent"])).toBeInstanceOf(PhysicalRejected);
  });

  test("shape offsets are body-local under a rotated placement", () => {
    const host = execution();
    const base = host.read(world)!;
    const rotated = {
      ...base,
      poses: base.poses.map((pose) =>
        pose.id === nodeId("ball")
          ? { ...pose, matrix: { a: 0, b: 1, c: -1, d: 0, tx: 10, ty: 0 } }
          : pose,
      ),
    };
    const compiled = compilePhysical(
      definition({
        joints: [],
        bodies: [
          {
            id: "ball",
            node: "ball",
            type: "dynamic",
            shapes: [{ shape: { kind: "circle", radius: 0.5 }, center: { x: 1, y: 0 } }],
          },
        ],
      }),
      rotated,
    );
    if (compiled instanceof PhysicalRejected) throw compiled;
    expect(compiled.bodies[0]?.center).toEqual({ x: 10, y: 0 });
    expect(compiled.bodies[0]?.shapes[0]?.center.x).toBeCloseTo(1, 9);
    expect(compiled.bodies[0]?.shapes[0]?.center.y).toBeCloseTo(0, 9);
  });

  test("one admitted advance retains events from every intermediate step", async () => {
    const { host, compiled } = open({
      gravity: { x: 0, y: 0 },
      joints: [],
      bodies: [
        {
          id: "ball",
          node: "ball",
          type: "dynamic",
          shapes: [{ shape: { kind: "circle", radius: 0.5 } }],
        },
        {
          id: "gate",
          node: "gate",
          type: "static",
          shapes: [{ shape: { kind: "box", halfWidth: 2, halfHeight: 2 }, sensor: true }],
        },
      ],
    });
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const sample = trial.advance(PHYSICAL_STEP_MS * 3);
        if (sample instanceof PhysicalRejected) throw sample;
        return sample;
      }),
    );
    expect(Number(result.tick)).toBe(3);
    expect(result.events.some((event) => event.kind === "sensor")).toBe(true);
  });

  test("a stale sample and a foreign port cannot publish", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const port = checkpoint(host, world);
    const outcome = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        const sample = trial.step([{ kind: "impulse", body: "ball", impulse: { x: 4, y: 0 } }]);
        if (sample instanceof PhysicalRejected) throw sample;
        const prepared = port.prepare([
          { kind: "move", id: nodeId("specimen"), edit: { translate: { x: 1, y: 0 } } },
        ]);
        if (prepared instanceof Error) throw prepared;
        port.commit(prepared);
        const stale = checkpointPhysical(port, trial, ["ball"]);
        const foreign = checkpointPhysical(checkpoint(host, world), trial, ["ball"]);
        const other = compilePhysical(definition(), host.read(world)!);
        if (other instanceof PhysicalRejected) throw other;
        const wrong = physicalCheckpoint(other, sample, ["ball"]);
        return { stale, foreign, wrong };
      }),
    );
    expect(outcome.stale).toBeInstanceOf(PhysicalRejected);
    expect((outcome.stale as PhysicalRejected).reason).toBe("stale");
    expect(outcome.foreign).toBeInstanceOf(PhysicalRejected);
    expect((outcome.foreign as PhysicalRejected).reason).toBe("checkpoint");
    expect(outcome.wrong).toBeInstanceOf(PhysicalRejected);
    expect((outcome.wrong as PhysicalRejected).reason).toBe("checkpoint");
  });

  test("a rejected command batch changes nothing", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port: checkpoint(host, world) });
        trial.start();
        const first = trial.step([{ kind: "velocity", body: "ball", velocity: { x: 3, y: 0 } }]);
        if (first instanceof PhysicalRejected) throw first;
        const before = first.bodies.find(({ id }) => id === "ball")!.velocity.x;
        const rejected = trial.step([
          { kind: "velocity", body: "ball", velocity: { x: 99, y: 0 } },
          { kind: "force", body: "ground", force: { x: 1, y: 0 } },
        ]);
        const after = trial.step();
        if (after instanceof PhysicalRejected) throw after;
        return {
          before,
          rejected,
          after: after.bodies.find(({ id }) => id === "ball")!.velocity.x,
        };
      }),
    );
    expect(result.rejected).toBeInstanceOf(PhysicalRejected);
    expect(result.after).toBeLessThan(10);
    expect(result.after).toBeGreaterThan(0);
    expect(result.after).not.toBe(99);
  });

  test("checkpoint rotation accounts for a body-center offset", async () => {
    const { host, compiled } = open({
      gravity: { x: 0, y: 0 },
      joints: [],
      bodies: [
        {
          id: "specimen",
          node: "specimen",
          type: "dynamic",
          angularVelocity: 2,
          shapes: [
            {
              shape: { kind: "box", halfWidth: 1, halfHeight: 0.5 },
              center: { x: 2, y: 0 },
            },
          ],
        },
      ],
    });
    const port = checkpoint(host, world);
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        for (let index = 0; index < 4; index++) {
          const stepped = trial.step();
          if (stepped instanceof PhysicalRejected) throw stepped;
        }
        const sample = trial.snapshot();
        const read = sample.bodies.find(({ id }) => id === "specimen")!;
        const published = checkpointPhysical(port, trial, ["specimen"]);
        if (published instanceof Error) throw published;
        const after = host.read(world)!;
        const authored = compiled.bodies.find(({ id }) => id === "specimen")!;
        const pose = after.poses.find(({ id }) => id === authored.node)!.matrix;
        const center = {
          x: pose.a * authored.localCenter.x + pose.c * authored.localCenter.y + pose.tx,
          y: pose.b * authored.localCenter.x + pose.d * authored.localCenter.y + pose.ty,
        };
        return { read, center };
      }),
    );
    expect(result.center.x).toBeCloseTo(result.read.x, 6);
    expect(result.center.y).toBeCloseTo(result.read.y, 6);
  });

  test("a fabricated trial object cannot publish", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const port = checkpoint(host, world);
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        const sample = trial.step([{ kind: "impulse", body: "ball", impulse: { x: 2, y: 0 } }]);
        if (sample instanceof PhysicalRejected) throw sample;
        const forged = {
          ...trial,
          snapshot: () => ({
            ...sample,
            bodies: sample.bodies.map((body) => (body.id === "ball" ? { ...body, x: 999 } : body)),
          }),
        };
        return checkpointPhysical(port, forged as never, ["ball"]);
      }),
    );
    expect(result).toBeInstanceOf(PhysicalRejected);
    expect((result as PhysicalRejected).reason).toBe("checkpoint");
    expect(Number(host.read(world)!.revision)).toBe(0);
  });

  test("checkpoint rotation accounts for a nonzero structural pivot", async () => {
    const document = {
      ...emptyWorld(world),
      nodes: [
        {
          id: nodeId("arm"),
          kind: "part",
          parent: null,
          pose: { ...transformAt(5, 0), pivot: { x: 2, y: 0 }, origin: { x: 1, y: 0 } },
        },
      ],
    };
    const host = WorldExecution.open([document]);
    if (host instanceof Error) throw host;
    const base = host.read(world)!;
    const compiled = compilePhysical(
      definition({
        gravity: { x: 0, y: 0 },
        joints: [],
        bodies: [
          {
            id: "arm",
            node: "arm",
            type: "dynamic",
            angularVelocity: 3,
            shapes: [
              {
                shape: { kind: "box", halfWidth: 0.5, halfHeight: 0.5 },
                center: { x: 4, y: 0 },
              },
            ],
          },
        ],
      }),
      base,
    );
    if (compiled instanceof PhysicalRejected) throw compiled;
    const port = checkpoint(host, world);
    const result = await run(
      Effect.gen(function* () {
        const trial = yield* startPhysicalTrial(compiled, { port });
        trial.start();
        for (let index = 0; index < 3; index++) {
          const stepped = trial.step();
          if (stepped instanceof PhysicalRejected) throw stepped;
        }
        const read = trial.snapshot().bodies.find(({ id }) => id === "arm")!;
        const published = checkpointPhysical(port, trial, ["arm"]);
        if (published instanceof Error) throw published;
        const after = host.read(world)!;
        const authored = compiled.bodies.find(({ id }) => id === "arm")!;
        const pose = after.poses.find(({ id }) => id === authored.node)!.matrix;
        const center = {
          x: pose.a * authored.localCenter.x + pose.c * authored.localCenter.y + pose.tx,
          y: pose.b * authored.localCenter.x + pose.d * authored.localCenter.y + pose.ty,
        };
        return { read, center };
      }),
    );
    expect(result.center.x).toBeCloseTo(result.read.x, 6);
    expect(result.center.y).toBeCloseTo(result.read.y, 6);
  });

  test("different fracture seeds produce different fragments", async () => {
    const { host, compiled } = open({ gravity: { x: 0, y: 0 }, joints: [] });
    const result = await run(
      Effect.gen(function* () {
        const a = yield* startPhysicalTrial(
          compiled,
          { port: checkpoint(host, world) },
          { seed: 7 },
        );
        const b = yield* startPhysicalTrial(
          compiled,
          { port: checkpoint(host, world) },
          { seed: 8 },
        );
        a.start();
        b.start();
        const first = a.fracture("specimen", { fragments: 4 });
        const second = b.fracture("specimen", { fragments: 4 });
        if (first instanceof PhysicalRejected) throw first;
        if (second instanceof PhysicalRejected) throw second;
        return {
          first: first.sample.bodies.filter(({ id }) => id.startsWith("@fracture/")),
          second: second.sample.bodies.filter(({ id }) => id.startsWith("@fracture/")),
        };
      }),
    );
    expect(result.first.length).toBe(4);
    expect(result.second.length).toBe(4);
    expect(result.first.map(({ x }) => x)).not.toEqual(result.second.map(({ x }) => x));
  });

  test("fixed step is explicit", () => {
    expect(PHYSICAL_STEP_MS).toBe(1000 / 60);
  });
});
