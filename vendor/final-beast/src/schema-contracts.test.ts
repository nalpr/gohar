// @effect-diagnostics unstableApiUsage:off
import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { TestSchema } from "effect/testing";
import { OperationDefinitionSchema, OperationValuesSchema, grant } from "./authoring";
import { AreaSchema } from "./areas";
import { spanDocument } from "./span-fixture";
import { DefinitionRef } from "./contracts";
import { openRail, railInstance, railMount, railWorld } from "./reusable-rail.proof";
import { PointSchema, AffineSchema } from "./spatial-affine";
import { emptyWorld, readWorld, WorldDocumentSchema, WorldRejected } from "./world-document";

test("World documents round-trip through their authored codec", async () => {
  const asserts = new TestSchema.Asserts(WorldDocumentSchema);
  await Effect.runPromise(asserts.verifyRoundTripEffect({ seed: 7, runs: 20 }));
  const document = spanDocument();
  await asserts.decoding().succeed(document, document);
  const invalid = Schema.decodeUnknownResult(WorldDocumentSchema)({
    ...document,
    version: 1,
  } as unknown);
  expect(invalid._tag).toBe("Failure");
  expect(emptyWorld("empty").nodes).toEqual([]);
});

test("semantic schemas generate finite values and reject malformed input", async () => {
  new TestSchema.Asserts(PointSchema).arbitrary().verifyGeneration({ seed: 3, runs: 30 });
  new TestSchema.Asserts(AffineSchema).arbitrary().verifyGeneration({ seed: 4, runs: 30 });
  const area = new TestSchema.Asserts(AreaSchema);
  await area.decoding().succeed({
    id: "sun",
    label: "SUN",
    shape: { kind: "ellipse", x: 0, y: 0, rx: 2, ry: 3 },
    intensity: 0.7,
    edge: "inclusive",
  });
  const invalid = Schema.decodeUnknownResult(AreaSchema)({
    id: "sun",
    label: "SUN",
    shape: { kind: "ellipse", x: 0, y: 0, rx: Number.NaN, ry: 3 },
    intensity: 0.7,
    edge: "inclusive",
  } as unknown);
  expect(invalid._tag).toBe("Failure");
});

test("operation contracts round-trip and preserve grant brands", async () => {
  const definition = new TestSchema.Asserts(OperationDefinitionSchema);
  await Effect.runPromise(definition.verifyRoundTripEffect({ seed: 9, runs: 20 }));
  const invalid = Schema.decodeUnknownResult(OperationDefinitionSchema)({
    id: "",
    version: 1,
    steps: [],
  } as unknown);
  expect(invalid._tag).toBe("Failure");
  const values = new TestSchema.Asserts(OperationValuesSchema);
  await values.decoding().succeed({
    world: "test-span",
    targets: { frame: "beam" },
    points: { end: { x: 2, y: 0 } },
  });
  expect(grant("test-span", ["beam"]).nodes).toHaveLength(1);
});

test("v2 reusable references decode to schema classes but encode as ordinary records", () => {
  const execution = openRail();
  if (execution instanceof WorldRejected) throw execution;
  const prepared = execution.prepare([
    { world: railWorld, edits: [{ kind: "reusable", command: railMount, grant: [railInstance] }] },
  ]);
  if (prepared instanceof WorldRejected) throw prepared;
  const result = execution.commit(prepared);
  if (result instanceof WorldRejected) throw result;
  const encoded = execution.export(railWorld);
  if (encoded instanceof WorldRejected) throw encoded;
  const original = JSON.parse(encoded);
  const reference = original.reusables.instances[0].definition;
  expect(reference).toEqual({ id: "rail-support", version: 1 });
  expect(original.version).toBe(2);
  expect(original).not.toHaveProperty("revision");
  const read = readWorld(encoded);
  if (read instanceof WorldRejected) throw read;
  expect(read.reusables?.instances[0]?.definition).toBeInstanceOf(DefinitionRef);
  expect(Schema.encodeSync(WorldDocumentSchema)(read)).toEqual(original);
});
