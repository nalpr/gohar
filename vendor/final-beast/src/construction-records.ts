import { Schema } from "effect";
import { NodeId, RelationshipId } from "./contracts";
import { PathAtSchema, PathPolicySchema, PathSpecSchema } from "./path-geometry";
import { PointSchema } from "./spatial-affine";

export const SpatialId = Schema.NonEmptyString;
export const SpatialPosition = Schema.Struct({
  x: Schema.Finite,
  y: Schema.Finite,
  rotation: Schema.Finite,
  scale: PointSchema,
  skew: PointSchema,
  pivot: PointSchema,
  origin: PointSchema,
});
export const axisSchema = <S extends Schema.Constraint>(frame: S) =>
  Schema.Union([
    Schema.Struct({ kind: Schema.Literal("world"), coordinate: Schema.Literals(["x", "y"]) }),
    Schema.Struct({
      kind: Schema.Literal("local"),
      coordinate: Schema.Literals(["x", "y"]),
      frame,
    }),
  ]);
export const AxisSchema = axisSchema(NodeId);
export const SpatialAnchor = Schema.Struct({
  node: NodeId,
  scope: NodeId,
  point: PointSchema,
});
export const SpacingSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("equal") }),
  Schema.Struct({
    kind: Schema.Literal("fixed"),
    gaps: Schema.Union([Schema.Finite, Schema.Array(Schema.Finite)]),
  }),
]);
export const ArrangementSchema = Schema.Struct({
  alignments: Schema.Array(Schema.Struct({ a: SpatialAnchor, b: SpatialAnchor, axis: AxisSchema })),
  distribution: Schema.Struct({
    anchors: Schema.Array(SpatialAnchor),
    axis: AxisSchema,
    spacing: SpacingSchema,
  }),
  references: Schema.Array(SpatialAnchor),
  persist: Schema.optionalKey(
    Schema.Struct({
      alignments: Schema.optionalKey(Schema.Boolean),
      distribution: Schema.optionalKey(Schema.Boolean),
    }),
  ),
});
export const SpatialEdge = Schema.Union([
  Schema.Struct({
    id: RelationshipId,
    kind: Schema.Literal("attachment"),
    a: SpatialAnchor,
    b: SpatialAnchor,
  }),
  Schema.Struct({
    id: RelationshipId,
    kind: Schema.Literal("alignment"),
    a: SpatialAnchor,
    b: SpatialAnchor,
    axis: AxisSchema,
  }),
  Schema.Struct({
    id: RelationshipId,
    kind: Schema.Literal("distribution"),
    anchors: Schema.Array(SpatialAnchor),
    axis: AxisSchema,
    spacing: SpacingSchema,
  }),
]);
export const structuralEdits = [
  Schema.Struct({ kind: Schema.Literal("attach"), a: SpatialAnchor, b: SpatialAnchor }),
  Schema.Struct({ kind: Schema.Literal("delete"), id: NodeId }),
  Schema.Struct({
    kind: Schema.Literal("unlink"),
    id: RelationshipId,
    retain: Schema.optionalKey(Schema.Array(NodeId)),
  }),
  Schema.Struct({
    kind: Schema.Literal("revise-relationship"),
    edge: SpatialEdge,
    retain: Schema.optionalKey(Schema.Array(NodeId)),
  }),
  Schema.Struct({ kind: Schema.Literal("reset-placement"), id: NodeId }),
] as const;
export const StructuralEditSchema = Schema.Union(structuralEdits);
export type StructuralEdit = typeof StructuralEditSchema.Type;
export const SpatialNode = Schema.Struct({
  id: NodeId,
  kind: SpatialId,
  parent: Schema.NullOr(NodeId),
  pose: SpatialPosition,
});
export const SpatialPath = Schema.Struct({
  frame: NodeId,
  spec: PathSpecSchema,
  anchors: Schema.Array(Schema.Struct({ id: NodeId, at: PathAtSchema, policy: PathPolicySchema })),
});
export const ConstructionRecords = Schema.Struct({
  // Ordered siblings use the order of this list.
  nodes: Schema.Array(SpatialNode),
  edges: Schema.Array(SpatialEdge),
  paths: Schema.Array(SpatialPath),
});
