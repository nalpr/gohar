import { expect, test } from "bun:test";
import { nodeId, worldId } from "./contracts";
import { compileSignals, openSignalNetwork, signalPoint } from "./signal";
import { stageConstruction } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { transformAt } from "./spatial-affine";
import { WorldExecution } from "./world-execution";
import type { PhysicalSample } from "./physics";

const world = worldId("signal-proof");
const base = {
  ...emptyWorld(world),
  nodes: [
    { id: nodeId("source"), kind: "part", parent: null, pose: transformAt(0, 0) },
    { id: nodeId("sink"), kind: "part", parent: null, pose: transformAt(10, 0) },
    { id: nodeId("ball"), kind: "part", parent: null, pose: transformAt(3, 3) },
    { id: nodeId("wire"), kind: "part", parent: null, pose: transformAt(0, 0) },
  ],
  paths: [
    {
      frame: nodeId("wire"),
      spec: { start: { x: 0, y: 0 }, segments: [{ kind: "line" as const, to: { x: 10, y: 0 } }] },
      anchors: [
        {
          id: nodeId("end"),
          at: { kind: "proportion" as const, value: 1 },
          policy: "clamp" as const,
        },
      ],
    },
  ],
};
const definition = (overrides?: Partial<Record<string, unknown>>) => ({
  id: "signals",
  version: 1,
  world,
  ports: [
    { node: "source", name: "sensor", accepts: ["sensor"] },
    { node: "sink", name: "light", accepts: ["sensor"] },
    { node: "source", name: "query", accepts: ["query"] },
    { node: "sink", name: "board", accepts: ["query"] },
  ],
  routes: [
    {
      id: "pulse",
      from: { node: "source", port: "sensor" },
      to: { node: "sink", port: "light" },
      path: "wire",
      arrival: "end",
      payload: "sensor",
      policy: "departure-time",
      unitsPerSecond: 10,
    },
    {
      id: "look",
      from: { node: "source", port: "query" },
      to: { node: "sink", port: "board" },
      path: "wire",
      arrival: "end",
      payload: "query",
      policy: "departure-time",
      unitsPerSecond: 10,
    },
  ],
  bindings: [{ route: "pulse", on: "sensor", from: "ball" }],
  ...overrides,
});
const open = () => {
  const host = WorldExecution.open([base]);
  if (host instanceof Error) throw host;
  return host;
};

test("signals travel declared geometry and deliver once at their due time", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  const flight = network.send("pulse", { kind: "sensor", value: 1 }, 0);
  if (flight instanceof Error) throw flight;
  expect(flight.due).toBe(1000);
  expect(flight.geometry.distance).toBe(10);
  expect(network.advance(999).length).toBe(0);
  expect(network.inFlight().length).toBe(1);
  const point = signalPoint(flight, 500);
  expect(point?.x).toBeCloseTo(5, 6);
  expect(network.advance(1000).length).toBe(1);
  expect(network.state("pulse")).toMatchObject({ kind: "delivered" });
  expect(network.advance(2000).length).toBe(0);
});

test("one flight per route, validated payloads and no authored cycles", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  expect(network.send("absent", { kind: "pulse", value: 0 }, 0)).toMatchObject({
    reason: "identity",
  });
  expect(network.send("pulse", { kind: "sensor", value: 0, extra: 1 } as never, 0)).toMatchObject({
    reason: "payload",
  });
  expect(network.send("pulse", { kind: "sensor", value: 0 }, 0)).not.toBeInstanceOf(Error);
  expect(network.send("pulse", { kind: "sensor", value: 0 }, 10)).toMatchObject({ reason: "busy" });
  const cycle = compileSignals(
    definition({
      routes: [
        ...(definition().routes as readonly unknown[]),
        {
          id: "back",
          from: { node: "sink", port: "light" },
          to: { node: "source", port: "sensor" },
          path: "wire",
          arrival: "end",
          payload: "sensor",
          policy: "departure-time",
          unitsPerSecond: 10,
        },
      ],
    }),
    view,
  );
  expect(cycle).toMatchObject({ reason: "cycle" });
});

test("live geometry follows a committed path reshape while departure geometry does not", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(
    definition({
      routes: [
        { ...(definition().routes[0] as object), id: "fixed" },
        { ...(definition().routes[0] as object), id: "live", policy: "live" },
      ],
      bindings: [],
    }),
    view,
  );
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  const fixed = network.send("fixed", { kind: "sensor", value: 0 }, 0);
  const live = network.send("live", { kind: "sensor", value: 0 }, 0);
  if (fixed instanceof Error || live instanceof Error) throw fixed;
  expect(live.due).toBe(1000);
  const path = view.document.paths[0]!;
  const changed = stageConstruction(view.document, [
    {
      kind: "path",
      path: {
        ...path,
        spec: {
          start: { x: 0, y: 0 },
          segments: [{ kind: "line", to: { x: 20, y: 0 } }],
        },
      },
    },
  ]);
  if (changed instanceof WorldRejected) throw changed;
  const prepared = host.prepare([
    {
      world,
      edits: [
        {
          kind: "path",
          path: {
            ...path,
            spec: { start: { x: 0, y: 0 }, segments: [{ kind: "line", to: { x: 20, y: 0 } }] },
          },
        },
      ],
    },
  ]);
  if (prepared instanceof WorldRejected) throw prepared;
  const committed = host.commit(prepared);
  if (committed instanceof WorldRejected) throw committed;
  network.refresh(200);
  const [fixedNow, liveNow] = network.inFlight();
  expect(fixedNow?.due).toBe(1000);
  expect(liveNow?.due).toBe(2000);
  expect(liveNow?.geometry.revision).toBe(1);
});

test("physical events map through declared bindings", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  const sample: PhysicalSample = {
    kind: "physical",
    definition: "bench" as never,
    tick: 4 as never,
    elapsedMs: 66,
    bodies: [],
    events: [{ kind: "sensor", phase: "begin", a: "ball", b: "gate", tick: 4 as never }],
    fractured: [],
    baseRevision: undefined,
    world,
    stepMs: 1000 / 60,
    token: {},
    compiled: {} as never,
  };
  const outcome = network.ingest(sample, 0);
  expect(outcome.rejected.length).toBe(0);
  expect(network.inFlight().length).toBe(1);
  expect(network.inFlight()[0]?.payload.kind).toBe("sensor");
  const delivered = network.advance(1000);
  expect(delivered.length).toBe(1);
  expect(delivered[0]?.from).toEqual({ node: "source", port: "sensor" });
  expect(delivered[0]?.to).toEqual({ node: "sink", port: "light" });
});

test("batched physical events deliver like one step at a time", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const event = (tick: number) => ({
    kind: "sensor" as const,
    phase: "begin" as const,
    a: "ball",
    b: "gate",
    tick: tick as never,
  });
  const make = () => openSignalNetwork(compiled, host.reader, world);
  const perStep = make();
  perStep.send("pulse", { kind: "sensor", value: 0 }, 0);
  perStep.advance(1000);
  perStep.send("pulse", { kind: "sensor", value: 1 }, 2000);
  perStep.advance(3000);
  const batched = make();
  const sample: PhysicalSample = {
    kind: "physical",
    definition: "bench" as never,
    world,
    stepMs: 1000 / 60,
    tick: 120 as never,
    elapsedMs: 2000,
    bodies: [],
    events: [event(0), event(120)],
    fractured: [],
    baseRevision: undefined,
    token: {},
    compiled: {} as never,
  };
  const outcome = batched.ingest(sample, 2000);
  batched.advance(3000);
  expect(outcome.rejected.length).toBe(0);
  expect(batched.deliveries().length).toBe(2);
  expect(perStep.deliveries().map(({ route, arrived }) => [route, arrived])).toEqual(
    batched.deliveries().map(({ route, arrived }) => [route, arrived]),
  );
});

test("a bound source does not admit an unrelated event", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  const sample: PhysicalSample = {
    kind: "physical",
    definition: "bench" as never,
    tick: 2 as never,
    elapsedMs: 33,
    bodies: [],
    events: [{ kind: "sensor", phase: "begin", a: "other", b: "gate", tick: 2 as never }],
    fractured: [],
    baseRevision: undefined,
    world,
    stepMs: 1000 / 60,
    token: {},
    compiled: {} as never,
  };
  network.ingest(sample, 0);
  expect(network.inFlight().length).toBe(0);
});

test("an exact one-step deadline does not make the next batched event busy", () => {
  const host = open();
  const view = host.read(world)!;
  const base = definition();
  const compiled = compileSignals(
    definition({
      routes: [{ ...(base.routes[0] as object), id: "fast", unitsPerSecond: 600 }],
      bindings: [{ route: "fast", on: "sensor", from: "ball" }],
    }),
    view,
  );
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  const step = 1000 / 60;
  const event = (tick: number) => ({
    kind: "sensor" as const,
    phase: "begin" as const,
    a: "ball",
    b: "gate",
    tick: tick as never,
  });
  const sample: PhysicalSample = {
    kind: "physical",
    definition: "bench" as never,
    world,
    stepMs: step,
    tick: 1 as never,
    elapsedMs: step,
    bodies: [],
    events: [event(0), event(1)],
    fractured: [],
    baseRevision: undefined,
    token: {},
    compiled: {} as never,
  };
  const outcome = network.ingest(sample, step);
  expect(outcome.rejected.length).toBe(0);
  network.advance(step * 2);
  expect(network.deliveries().length).toBe(2);
});

test("query membership changes become ordered typed payloads", () => {
  const host = open();
  const view = host.read(world)!;
  const compiled = compileSignals(definition(), view);
  if (compiled instanceof Error) throw compiled;
  const network = openSignalNetwork(compiled, host.reader, world);
  expect(network.membership(["a"], ["a", "b"], "look", 0).length).toBe(0);
  expect(network.inFlight()[0]?.payload).toEqual({ kind: "query", value: 1, label: "b" });
  network.advance(1000);
  expect(network.membership(["a", "b"], ["a"], "look", 2000).length).toBe(0);
  expect(network.inFlight()[0]?.payload).toEqual({ kind: "query", value: 0, label: "b" });
});
