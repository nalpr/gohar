// @effect-diagnostics unstableApiUsage:off
import { test } from "bun:test";
import { Arbitrary, Effect, Schema } from "effect";
import { makePath, PathRejected } from "./path-geometry";
import {
  appendAffine,
  applyAffine,
  invertAffine,
  localAffine,
  transformAt,
} from "./spatial-affine";

const coordinate = Schema.Int.check(Schema.isBetween({ minimum: -32, maximum: 32 }));
const point = Schema.Struct({ x: coordinate, y: coordinate });
const near = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;

test("bounded reflected and skewed affine composition and inversion obey point action", async () => {
  const input = Arbitrary.schema(Schema.Struct({ a: point, b: point, p: point, q: point }));
  const result = await Effect.runPromise(
    Arbitrary.checkEffect(
      input,
      ({ a, b, p, q }) => {
        const A = localAffine({
          ...transformAt(a.x, a.y),
          scale: { x: -1.2, y: 0.8 },
          rotation: q.x / 16,
        });
        const B = localAffine({ ...transformAt(b.x, b.y), skew: { x: 0.3, y: -0.2 }, pivot: q });
        const composed = appendAffine(A, B);
        const inverse = invertAffine(composed);
        const world = applyAffine(composed, p);
        return (
          !!inverse &&
          near(world, applyAffine(A, applyAffine(B, p))) &&
          near(applyAffine(inverse, world), p)
        );
      },
      { seed: "phase4-affine", runs: 120 },
    ),
  );
  if (result._tag !== "Passed") throw new Error(Arbitrary.formatCheckFailure(result));
});

test("uniform world metrics scale length while preserving arc proportion and unit tangents", async () => {
  const input = Arbitrary.schema(
    Schema.Struct({
      bend: coordinate,
      offset: point,
      percent: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 99 })),
    }),
  );
  const result = await Effect.runPromise(
    Arbitrary.checkEffect(
      input,
      ({ bend, offset, percent }) => {
        const geometry = makePath({
          start: { x: 0, y: 0 },
          segments: [{ kind: "quadratic", control: { x: 20, y: bend }, to: { x: 40, y: 0 } }],
        });
        if (geometry instanceof PathRejected) return false;
        const matrix = localAffine({
          ...transformAt(offset.x, offset.y),
          rotation: 0.7,
          scale: { x: 3, y: 3 },
        });
        const local = geometry.in({ kind: "local" });
        const world = geometry.in({ kind: "world", transform: matrix });
        if (local instanceof PathRejected || world instanceof PathRejected) return false;
        const a = local.sample({ kind: "proportion", value: percent / 100 }, "reject");
        const b = world.sample(
          { kind: "distance", value: (world.length * percent) / 100 },
          "reject",
        );
        return (
          !(a instanceof PathRejected || b instanceof PathRejected) &&
          Math.abs(world.length - local.length * 3) < 1e-6 &&
          near(applyAffine(matrix, a.position), b.position) &&
          Math.abs(Math.hypot(b.tangent.x, b.tangent.y) - 1) < 1e-10
        );
      },
      { seed: "phase4-path", runs: 120 },
    ),
  );
  if (result._tag !== "Passed") throw new Error(Arbitrary.formatCheckFailure(result));
});
