import { Schema } from "effect";
import {
  DefinitionRef,
  DefinitionId,
  DefinitionVersion,
  InstanceId,
  NodeId,
  definitionId,
  definitionVersion,
} from "./contracts";
import { makePath, PathRejected, PathSpecSchema, type PathSpec } from "./path-geometry";
import type { Point } from "./spatial-affine";

export const PathRunDefinitionSchema = Schema.Struct({
  ...DefinitionRef.fields,
  shape: PathSpecSchema,
  extent: Schema.Struct({ min: Schema.Finite, max: Schema.Finite, default: Schema.Finite }),
});
export const PathRunInstanceSchema = Schema.Struct({
  id: InstanceId,
  frame: NodeId,
  definition: DefinitionId,
  link: Schema.Literals(["live", "pinned"]),
  resolved: DefinitionVersion,
  extent: Schema.optionalKey(Schema.Finite),
});
export const PathRunsSchema = Schema.Struct({
  definitions: Schema.Array(PathRunDefinitionSchema),
  instances: Schema.Array(PathRunInstanceSchema),
});
export type PathRunDefinition = typeof PathRunDefinitionSchema.Type;
export type PathRunInstance = typeof PathRunInstanceSchema.Type;
export type PathRuns = typeof PathRunsSchema.Type;

export const runKey = (id: string, version: number) => JSON.stringify([id, version]);
const samePoint = (a: Point, b: Point) => a.x === b.x && a.y === b.y;
export const sameShape = (a: PathSpec, b: PathSpec) =>
  Boolean(a.closed) === Boolean(b.closed) &&
  samePoint(a.start, b.start) &&
  a.segments.length === b.segments.length &&
  a.segments.every((segment, i) => {
    const peer = b.segments[i]!;
    if (!samePoint(segment.to, peer.to)) return false;
    if (segment.kind === "line") return peer.kind === "line";
    if (segment.kind === "quadratic")
      return peer.kind === "quadratic" && samePoint(segment.control, peer.control);
    return (
      peer.kind === "cubic" &&
      samePoint(segment.first, peer.first) &&
      samePoint(segment.second, peer.second)
    );
  });
export const sameDefinition = (a: PathRunDefinition, b: PathRunDefinition) =>
  a.id === b.id &&
  a.version === b.version &&
  a.extent.min === b.extent.min &&
  a.extent.max === b.extent.max &&
  a.extent.default === b.extent.default &&
  sameShape(a.shape, b.shape);
export const sameTopology = (a: PathSpec, b: PathSpec) =>
  !a.closed &&
  !b.closed &&
  a.segments.length === b.segments.length &&
  a.segments.every(({ kind }, i) => kind === b.segments[i]!.kind);

export function authoredPathRun(
  id: string,
  shape: PathSpec,
  bounds: Readonly<{ min: number; max: number }>,
): PathRunDefinition | PathRejected {
  const path = makePath(shape);
  if (path instanceof PathRejected) return path;
  const local = path.in({ kind: "local" });
  if (local instanceof PathRejected) return local;
  if (path.spec.closed) return new PathRejected({ reason: "policy" });
  if (!(bounds.min > 0 && local.length >= bounds.min && local.length <= bounds.max))
    return new PathRejected({ reason: "range" });
  return {
    id: definitionId(id),
    version: definitionVersion(1),
    shape: path.spec,
    extent: { ...bounds, default: local.length },
  };
}

/** Fit a real authored open path to arc length, in frame-local units, without changing its shape. */
export function compilePathRun(definition: PathRunDefinition, extent = definition.extent.default) {
  const { min, max, default: authored } = definition.extent;
  if (definition.shape.closed) return new PathRejected({ reason: "policy" });
  if (
    ![min, max, authored, extent].every(Number.isFinite) ||
    !(min > 0 && min <= authored && authored <= max && min <= extent && extent <= max)
  )
    return new PathRejected({ reason: "range" });
  const geometry = makePath(definition.shape);
  if (geometry instanceof PathRejected) return geometry;
  const metric = geometry.in({ kind: "local" });
  if (metric instanceof PathRejected) return metric;
  if (metric.length === extent) return geometry.spec;
  const { start } = geometry.spec;
  const scale = extent / metric.length;
  if (!(scale > 0 && Number.isFinite(scale))) return new PathRejected({ reason: "number" });
  const fit = (p: Point) => ({
    x: start.x + (p.x - start.x) * scale,
    y: start.y + (p.y - start.y) * scale,
  });
  return {
    start,
    closed: false,
    segments: geometry.spec.segments.map((segment) => {
      const to = fit(segment.to);
      switch (segment.kind) {
        case "line":
          return { kind: segment.kind, to };
        case "quadratic":
          return { kind: segment.kind, to, control: fit(segment.control) };
        case "cubic":
          return { kind: segment.kind, to, first: fit(segment.first), second: fit(segment.second) };
      }
    }),
  } satisfies PathSpec;
}
