import { Schema } from "effect";
import { NodeId } from "./contracts";
import {
  AffineSchema,
  appendAffine,
  identityAffine,
  invertAffine,
  PointSchema,
  type Affine,
  type Point,
} from "./spatial-affine";

export const CollectiveIntentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("translate"), delta: PointSchema }),
  Schema.Struct({ kind: Schema.Literal("rotate"), radians: Schema.Finite }),
  Schema.Struct({
    kind: Schema.Literal("scale"),
    factor: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
]);
export type CollectiveIntent = typeof CollectiveIntentSchema.Type;

export const CollectiveEditSchema = Schema.Struct({
  kind: Schema.Literal("transform-collective"),
  drivers: Schema.NonEmptyArray(NodeId),
  intent: CollectiveIntentSchema,
  pivot: PointSchema,
  /** Maps this World's coordinates to the frame in which the intent was authored. */
  mapping: AffineSchema,
});
export type CollectiveEdit = typeof CollectiveEditSchema.Type;

function aroundPivot(intent: CollectiveIntent, pivot: Point): Affine {
  if (intent.kind === "translate")
    return { ...identityAffine, tx: intent.delta.x, ty: intent.delta.y };
  if (intent.kind === "scale")
    return {
      a: intent.factor,
      b: 0,
      c: 0,
      d: intent.factor,
      tx: (1 - intent.factor) * pivot.x,
      ty: (1 - intent.factor) * pivot.y,
    };
  const c = Math.cos(intent.radians);
  const s = Math.sin(intent.radians);
  return {
    a: c,
    b: s,
    c: -s,
    d: c,
    tx: (1 - c) * pivot.x + s * pivot.y,
    ty: (1 - c) * pivot.y - s * pivot.x,
  };
}

export function collectiveDisplacement({ mapping, pivot, intent }: CollectiveEdit) {
  const inverse = invertAffine(mapping);
  if (!inverse) return;
  const displacement = appendAffine(inverse, appendAffine(aroundPivot(intent, pivot), mapping));
  if (invertAffine(displacement)) return displacement;
}
