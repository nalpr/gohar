import { nodeId, worldId, revision } from "./contracts";
import { grant } from "./authoring";
import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Authoring } from "./authoring";
import { spanDocument } from "./span-fixture";
import { zero } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}
const deckDefinition = {
  id: "test.deck",
  version: 1,
  steps: [
    { kind: "line-end", frame: "deck", end: "out" },
    { kind: "line-end", frame: "deck", end: "back" },
  ],
} as const;

test("a scoped operation cannot move a dependent even if a later step moves it back", () => {
  const world = ok(WorldExecution.open([spanDocument()]));
  const before = world.read(worldId("test-span"))!;
  const operations = new Authoring(world);
  const command = {
    world: "test-span",
    targets: { deck: "beam" },
    points: { out: { x: 22, y: 0 }, back: { x: 10, y: 0 } },
  };
  const denied = operations.begin(
    deckDefinition,
    grant(command.world, ["beam", "station"]),
    command,
  );
  expect(denied).toBeInstanceOf(WorldRejected);
  expect(denied).toMatchObject({ reason: "authority", detail: "lamp" });
  expect(world.read(worldId(command.world))).toBe(before);

  const permitted = grant(command.world, ["beam", "station", "lamp"]);
  const candidate = ok(operations.begin(deckDefinition, permitted, command));
  expect(candidate.steps).toHaveLength(2);
  for (const step of candidate.steps) expect(step.indirect).toEqual([nodeId("lamp")]);
  expect(constructionPoint(candidate.preview, nodeId("lamp"), zero)).toEqual({ x: 5, y: 0 });
  expect(world.read(worldId(command.world))).toBe(before);
  expect(ok(operations.commit(candidate)).revision).toBe(revision(1));
  expect(operations.commit(candidate)).toMatchObject({ reason: "proposal" });
});

test("one-stage binding captures values and a stale candidate publishes nothing", async () => {
  const world = ok(WorldExecution.open([spanDocument()]));
  const operations = new Authoring(world);
  const definition = {
    id: "test.deck",
    version: 1,
    steps: [{ kind: "line-end", frame: "deck", end: "to" }],
  } as const;
  const command = {
    world: "test-span",
    targets: { deck: "beam" },
    points: { to: { x: 22, y: 0 } },
  };
  const permitted = grant(command.world, ["beam", "station", "lamp", "missing"]);
  const before = world.read(worldId(command.world));
  const broken = {
    ...definition,
    steps: [...definition.steps, { kind: "line-end", frame: "later", end: "to" }],
  };
  expect(
    await Effect.runPromise(
      Effect.flip(
        operations.execute(ok(operations.compile(broken, permitted)), {
          ...command,
          targets: { ...command.targets, later: "missing" },
        }),
      ),
    ),
  ).toMatchObject({ reason: "path" });
  expect(world.read(worldId(command.world))).toBe(before);

  const stale = ok(operations.begin(definition, permitted, command));
  expect(constructionPoint(stale.preview, nodeId("lamp"), zero)).toEqual({ x: 11, y: 0 });
  await Effect.runPromise(
    operations.execute(ok(operations.compile(definition, permitted)), {
      ...command,
      points: { to: { x: 10, y: 0 } },
    }),
  );
  expect(operations.commit(stale)).toMatchObject({ reason: "stale" });
  expect(constructionPoint(world.read(worldId(command.world))!, nodeId("lamp"), zero)).toEqual({
    x: 5,
    y: 0,
  });
});
