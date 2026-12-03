import { nodeId } from "./contracts";
import { expect, test } from "bun:test";
import { compileColliders, resolveColliders } from "./collision-geometry";
import { transformAt } from "./spatial-affine";
import { stageConstruction } from "./world-construction";
import { emptyWorld } from "./world-document";

function ok<A>(value: A): Exclude<A, Error>;
function ok(value: unknown) {
  if (value instanceof Error) throw value;
  return value;
}

const center = { x: 0, y: 0 };
const ball = {
  id: "circle",
  space: { kind: "node", node: "child" },
  center: { x: 3, y: 0 },
  shape: { kind: "circle", radius: 1 },
  participation: "block",
  category: 1,
  mask: 2,
} as const;
const fixed = {
  id: "box",
  space: { kind: "world" },
  center: { x: 10, y: 20 },
  rotation: Math.PI / 4,
  shape: { kind: "box", halfWidth: 1, halfHeight: 2 },
  participation: "query",
  category: 2,
  mask: 1,
} as const;
const fixture = (scaleX: number, scaleY = scaleX, kind = "arbitrary-appearance") =>
  ok(
    stageConstruction({
      ...emptyWorld("w"),
      nodes: [
        {
          id: nodeId("root"),
          kind: "group",
          parent: null,
          pose: { ...transformAt(4, 5), rotation: Math.PI / 2, scale: { x: scaleX, y: scaleY } },
        },
        { id: nodeId("child"), kind, parent: nodeId("root"), pose: transformAt(2, 0) },
      ],
    }),
  );

test("one authored collider scene resolves World and nested node poses without appearance", () => {
  const compiled = ok(compileColliders({ world: "w", version: 1, colliders: [ball, fixed] }));
  const scene = ok(resolveColliders(compiled, fixture(2)));
  expect(scene.map(({ id }) => id)).toEqual(["box", "circle"]);
  expect(scene[0]).toMatchObject({
    id: "box",
    center: { x: 10, y: 20 },
    rotation: Math.PI / 4,
    participation: "query",
  });
  expect(scene[1]?.center.x).toBeCloseTo(4);
  expect(scene[1]?.center.y).toBeCloseTo(15);
  expect(scene[1]?.shape).toEqual({ kind: "circle", radius: 2 });
  expect(scene[1]?.node).toBe(nodeId("child"));
  expect(ok(resolveColliders(compiled, fixture(2, 2, "other-appearance")))).toEqual(scene);
});

test("collider definitions and projected geometry reject invalid or unsupported input", () => {
  const compile = (colliders: unknown) => compileColliders({ world: "w", version: 1, colliders });
  expect(compile([ball, ball])).toMatchObject({ reason: "identity", collider: "circle" });
  expect(compile([{ ...ball, shape: { kind: "circle", radius: 0 } }])).toMatchObject({
    reason: "definition",
  });
  expect(compile([{ ...ball, center: { x: Infinity, y: 0 } }])).toMatchObject({
    reason: "definition",
  });
  expect(compile([{ ...ball, category: 0 }])).toMatchObject({ reason: "definition" });
  expect(compile([{ ...ball, mass: 2 }])).toMatchObject({ reason: "definition" });
  const compiled = ok(compile([ball, fixed]));
  expect(resolveColliders(compiled, fixture(2, 3))).toMatchObject({ reason: "transform" });
  expect(resolveColliders(compiled, fixture(-2, 2))).toMatchObject({ reason: "transform" });
  expect(resolveColliders(compiled, ok(stageConstruction(emptyWorld("x"))))).toMatchObject({
    reason: "world",
  });
  expect(resolveColliders(compiled, ok(stageConstruction(emptyWorld("w"))))).toMatchObject({
    reason: "identity",
    collider: "circle",
  });
  const zeroScale = ok(compile([{ ...ball, center }]));
  expect(resolveColliders(zeroScale, fixture(0.001))).toMatchObject({ reason: "range" });
  const outOfRange = ok(compile([{ ...fixed, center: { x: 8192, y: 0 } }]));
  expect(resolveColliders(outOfRange, fixture(1))).toMatchObject({ reason: "range" });
});
