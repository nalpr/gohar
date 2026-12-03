import { Data, Schema } from "effect";
import { NodeId, WorldId } from "./contracts";
import { PointSchema } from "./spatial-affine";
import { applyAffine, type Affine, type Point } from "./spatial-affine";
import type { Construction } from "./world-construction";

// The query backend uses f32. These bounds keep the contact tolerance above its coordinate ULP.
export const CollisionLimits = Object.freeze({
  coordinate: 8192,
  minimumHalfExtent: 1 / 32,
  contactTolerance: 1 / 256,
  colliders: 256,
});
const CosineTolerance = 1e-7;
const positive = Schema.Finite.check(Schema.isGreaterThan(0));
const category = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0xffff }));
const mask = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffff }));
export const CollisionFilterSchema = Schema.Struct({ category, mask });
export type CollisionFilter = typeof CollisionFilterSchema.Type;
const Shape = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("circle"), radius: positive }),
  Schema.Struct({ kind: Schema.Literal("box"), halfWidth: positive, halfHeight: positive }),
]);
const Space = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("world") }),
  Schema.Struct({ kind: Schema.Literal("node"), node: NodeId }),
]);
const Collider = Schema.Struct({
  id: Schema.NonEmptyString,
  space: Space,
  center: PointSchema,
  rotation: Schema.optionalKey(Schema.Finite),
  shape: Shape,
  participation: Schema.Literals(["block", "query"]),
  ...CollisionFilterSchema.fields,
});
export const ColliderDefinitionSchema = Schema.Struct({
  world: WorldId,
  version: Schema.Literal(1),
  colliders: Schema.Array(Collider).check(Schema.isMaxLength(CollisionLimits.colliders)),
});
export type ColliderDefinition = typeof ColliderDefinitionSchema.Type;
const Compiled = Symbol("compiled-colliders");
export type CompiledColliders = ColliderDefinition & { readonly [Compiled]: true };

export class CollisionRejected extends Data.TaggedError("CollisionRejected")<{
  readonly reason:
    | "definition"
    | "identity"
    | "world"
    | "transform"
    | "range"
    | "query"
    | "backend";
  readonly collider?: string;
  readonly detail?: string;
}> {}

export type PlacedCollider = Readonly<{
  id: string;
  node: NodeId | null;
  center: Point;
  rotation: number;
  shape: typeof Shape.Type;
  participation: (typeof Collider.Type)["participation"];
}> &
  CollisionFilter;

const decode = Schema.decodeUnknownResult(ColliderDefinitionSchema);
const fullTurn = 2 * Math.PI;

export function compileColliders(input: unknown): CompiledColliders | CollisionRejected {
  const decoded = decode(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return new CollisionRejected({ reason: "definition" });
  const { world, version, colliders } = decoded.success;
  const ids = new Set<string>();
  for (const { id } of colliders) {
    if (ids.has(id)) return new CollisionRejected({ reason: "identity", collider: id });
    ids.add(id);
  }
  return Object.freeze({
    [Compiled]: true as const,
    world,
    version,
    colliders: Object.freeze(
      colliders
        .map((item) =>
          Object.freeze({
            ...item,
            shape: Object.freeze({ ...item.shape }),
            center: Object.freeze({ ...item.center }),
            space: Object.freeze({ ...item.space }),
          }),
        )
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    ),
  });
}

/** Supported placement: rotation and positive uniform scale, no shear or reflection. */
export function similarityOf({ a, b, c, d }: Affine) {
  const scale = Math.hypot(a, b);
  if (!Number.isFinite(scale) || scale === 0) return;
  // The second column must be the first column turned +90°, with the same magnitude.
  if (!(Math.hypot(c / scale + b / scale, d / scale - a / scale) <= CosineTolerance)) return;
  return { scale, angle: Math.atan2(b, a) };
}

export function collisionPointInRange({ x, y }: Point) {
  return Math.abs(x) <= CollisionLimits.coordinate && Math.abs(y) <= CollisionLimits.coordinate;
}

/** The same range applies to resolved shapes and translated sweep endpoints. */
export function colliderInRange({ shape, rotation, center }: PlacedCollider) {
  if (shape.kind === "circle") {
    return (
      shape.radius >= CollisionLimits.minimumHalfExtent &&
      Math.abs(center.x) + shape.radius <= CollisionLimits.coordinate &&
      Math.abs(center.y) + shape.radius <= CollisionLimits.coordinate
    );
  }
  const c = Math.abs(Math.cos(rotation));
  const s = Math.abs(Math.sin(rotation));
  return (
    shape.halfWidth >= CollisionLimits.minimumHalfExtent &&
    shape.halfHeight >= CollisionLimits.minimumHalfExtent &&
    Math.abs(center.x) + c * shape.halfWidth + s * shape.halfHeight <= CollisionLimits.coordinate &&
    Math.abs(center.y) + s * shape.halfWidth + c * shape.halfHeight <= CollisionLimits.coordinate
  );
}

/** Bind authored geometry to one construction view; a new view never mutates an older placement. */
export function resolveColliders(
  definition: CompiledColliders,
  view: Construction,
): readonly PlacedCollider[] | CollisionRejected {
  if (definition.world !== view.document.id) return new CollisionRejected({ reason: "world" });
  const poses = new Map(view.poses.map(({ id, matrix }) => [id, matrix]));
  const colliders: PlacedCollider[] = [];
  for (const item of definition.colliders) {
    const node = item.space.kind === "node" ? item.space.node : null;
    let center = item.center;
    let rotation = (item.rotation ?? 0) % fullTurn;
    let scale = 1;
    if (node !== null) {
      const frame = poses.get(node);
      if (!frame)
        return new CollisionRejected({ reason: "identity", collider: item.id, detail: node });
      const transform = similarityOf(frame);
      if (!transform) return new CollisionRejected({ reason: "transform", collider: item.id });
      center = applyAffine(frame, center);
      rotation += transform.angle;
      scale = transform.scale;
    }
    const shape = item.shape;
    const placed = {
      id: item.id,
      node,
      center,
      rotation: rotation % fullTurn,
      shape:
        shape.kind === "circle"
          ? { kind: shape.kind, radius: shape.radius * scale }
          : {
              kind: shape.kind,
              halfWidth: shape.halfWidth * scale,
              halfHeight: shape.halfHeight * scale,
            },
      participation: item.participation,
      category: item.category,
      mask: item.mask,
    };
    if (!colliderInRange(placed))
      return new CollisionRejected({ reason: "range", collider: item.id });
    colliders.push(
      Object.freeze({
        ...placed,
        center: Object.freeze(center),
        shape: Object.freeze(placed.shape),
      }),
    );
  }
  return Object.freeze(colliders);
}

export function allowsCollision(a: CollisionFilter, b: CollisionFilter) {
  return (a.category & b.mask) !== 0 && (b.category & a.mask) !== 0;
}
