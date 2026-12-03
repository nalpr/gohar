import { Schema } from "effect";
import type { AuthoringWorldChange } from "./authoring";
import { CollectiveIntentSchema, type CollectiveIntent } from "./collective-intent";
import type { NodeId, WorldId } from "./contracts";
import {
  resolveSemanticTarget,
  semanticResultMatches,
  semanticTargetKey,
  type SemanticResult,
  type SemanticTarget,
  type SemanticView,
} from "./semantic-query";
import {
  applyAffine,
  identityAffine,
  invertAffine,
  PointSchema,
  zero,
  type Affine,
  type Point,
} from "./spatial-affine";
import { WorldRejected } from "./world-document";
import type { WorldSnapshot } from "./world-execution";

export type CollectiveScope = Readonly<{ world: WorldId; id: NodeId }>;

export const CollectivePivotSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("relative"), offset: PointSchema }),
  Schema.Struct({ kind: Schema.Literal("fixed"), at: PointSchema }),
]);
export type CollectivePivot = typeof CollectivePivotSchema.Type;
export const defaultCollectivePivot = Object.freeze({ kind: "relative", offset: zero } as const);

export { CollectiveIntentSchema, type CollectiveIntent };
const decodeIntent = Schema.decodeUnknownResult(CollectiveIntentSchema);
const decodePivot = Schema.decodeUnknownResult(CollectivePivotSchema);
const options = { onExcessProperty: "error" } as const;

type CapturedDriver = CollectiveScope & Readonly<{ base: Affine; toFrame: Affine }>;
export type CollectiveCapture = Readonly<{
  bases: readonly WorldSnapshot[];
  drivers: readonly CapturedDriver[];
  centroid: Point;
}>;
export type CollectiveReference = Extract<
  SemanticTarget,
  { kind: "anchor" | "area" | "relationship" }
>;
export type SemanticCollectiveCapture = CollectiveCapture &
  Readonly<{ references: readonly CollectiveReference[] }>;

/** Use the exact committed views from evaluation; only declared driver roles contribute to the pivot. */
export function captureSemanticCollective(
  result: SemanticResult,
  evaluated: SemanticView,
  bases: readonly WorldSnapshot[],
  policy: Readonly<{ referenceKinds?: readonly CollectiveReference["kind"][] }> = {},
): SemanticCollectiveCapture | WorldRejected {
  const issue = result.issues[0];
  if (issue) {
    if ("dependency" in issue)
      return new WorldRejected({
        world: issue.dependency.world,
        reason: "operation",
        detail: `${issue.kind}: ${issue.dependency.kind} ${issue.dependency.id}`,
        semanticIssues: result.issues,
      });
    let world = "";
    if ("world" in issue) world = issue.world;
    else if (issue.target) world = issue.target.world;
    return new WorldRejected({
      world,
      reason: "operation",
      detail: issue.kind,
      semanticIssues: result.issues,
    });
  }
  const missing = evaluated.missingWorlds?.[0];
  if (missing)
    return new WorldRejected({
      world: missing,
      reason: "stale",
      detail: "Missing evaluated World",
    });
  if (!semanticResultMatches(result, evaluated))
    return new WorldRejected({
      world: "",
      reason: "stale",
      detail: "Selection evaluation differs",
    });
  const remaining = new Map(bases.map((base) => [base.document.id, base]));
  if (remaining.size !== bases.length)
    return new WorldRejected({ world: "", reason: "proposal", detail: "Duplicate World base" });
  for (const world of evaluated.worlds) {
    const id = world.document.id;
    const exact = remaining.get(id);
    if (exact !== world || exact.kind !== "committed")
      return new WorldRejected({
        world: id,
        reason: "stale",
        detail: "Evaluated World base differs",
      });
    remaining.delete(id);
  }
  for (const world of remaining.keys())
    return new WorldRejected({ world, reason: "stale", detail: "World base was not evaluated" });

  let mappings: Map<WorldId, Affine> | undefined;
  if (evaluated.mappings?.length) {
    mappings = new Map();
    for (const { world, matrix } of evaluated.mappings) {
      if (mappings.has(world) || !invertAffine(matrix))
        return new WorldRejected({
          world,
          reason: "operation",
          detail: "Invalid World frame mapping",
        });
      mappings.set(world, matrix);
    }
  }
  const scopes: CollectiveScope[] = [];
  const references = new Map<string, CollectiveReference>();
  for (const target of result.members) {
    const resolved = resolveSemanticTarget(evaluated, target);
    if (!resolved)
      return new WorldRejected({
        world: target.world,
        reason: "stale",
        detail: `Missing ${target.kind}: ${target.id}`,
      });
    if (resolved.kind === "node") {
      scopes.push({ world: target.world, id: resolved.record.id });
    } else if (resolved.kind === "path") {
      scopes.push({ world: target.world, id: resolved.record.frame });
    } else {
      if (!policy.referenceKinds?.includes(resolved.kind))
        return new WorldRejected({
          world: target.world,
          reason: "operation",
          detail: `No collective reference role for ${target.kind}: ${target.id}`,
        });
      const reference = resolved.target;
      references.set(semanticTargetKey(reference), Object.freeze({ ...reference }));
    }
  }
  const captured = captureCollective(bases, scopes, mappings);
  if (captured instanceof WorldRejected) return captured;
  return Object.freeze({ ...captured, references: Object.freeze([...references.values()]) });
}

/** Normalize effective drivers without sorting, merging Worlds, or changing selection. */
export function captureCollective(
  bases: readonly WorldSnapshot[],
  scopes: readonly CollectiveScope[],
  worldToFrame?: ReadonlyMap<WorldId, Affine>,
): CollectiveCapture | WorldRejected {
  const worlds = new Map(bases.map((base) => [base.document.id, base]));
  if (worlds.size !== bases.length)
    return new WorldRejected({ world: "", reason: "proposal", detail: "Duplicate World base" });
  if (!scopes.length)
    return new WorldRejected({
      world: "",
      reason: "operation",
      detail: "Select at least one driver",
    });
  const nodes = new Map(
    [...worlds].map(([world, base]) => [
      world,
      new Map(base.document.nodes.map(({ id, parent }) => [id, parent])),
    ]),
  );
  const matrices = new Map(
    [...worlds].map(([world, base]) => [
      world,
      new Map(base.poses.map(({ id, matrix }) => [id, matrix])),
    ]),
  );
  const selected = new Map<WorldId, Set<NodeId>>();
  const ordered: CollectiveScope[] = [];
  for (const { world, id } of scopes) {
    const known = selected.get(world) ?? new Set<NodeId>();
    if (!nodes.get(world)?.has(id) || !matrices.get(world)?.has(id))
      return new WorldRejected({ world, reason: "operation", detail: `Unknown driver: ${id}` });
    if (known.has(id)) continue;
    selected.set(world, known);
    known.add(id);
    ordered.push({ world, id });
  }
  const drivers: CapturedDriver[] = [];
  const mappings = new Map<WorldId, Affine>();
  for (const { world, id } of ordered) {
    const parents = nodes.get(world)!;
    const included = selected.get(world)!;
    let nested = false;
    for (let parent = parents.get(id); parent; parent = parents.get(parent)) {
      if (included.has(parent)) {
        nested = true;
        break;
      }
    }
    if (nested) continue;
    let mapping = mappings.get(world);
    if (!mapping) {
      let toFrame = identityAffine;
      if (worldToFrame || selected.size > 1) {
        const supplied = worldToFrame?.get(world);
        if (!supplied)
          return new WorldRejected({
            world,
            reason: "operation",
            detail: "Missing World frame mapping",
          });
        toFrame = Object.freeze({ ...supplied });
      }
      if (!invertAffine(toFrame))
        return new WorldRejected({
          world,
          reason: "operation",
          detail: "Singular World frame mapping",
        });
      mapping = toFrame;
      mappings.set(world, mapping);
    }
    const base = Object.freeze({ ...matrices.get(world)!.get(id)! });
    drivers.push(Object.freeze({ world, id, base, toFrame: mapping }));
  }
  let x = 0;
  let y = 0;
  for (const { world, toFrame, base } of drivers) {
    const point = applyAffine(toFrame, { x: base.tx, y: base.ty });
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y))
      return new WorldRejected({ world, reason: "operation", detail: "Invalid driver origin" });
    x += point.x / drivers.length;
    y += point.y / drivers.length;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return new WorldRejected({ world: "", reason: "operation", detail: "Invalid pivot centroid" });
  return Object.freeze({
    bases: Object.freeze([...bases]),
    drivers: Object.freeze(drivers),
    centroid: Object.freeze({ x, y }),
  });
}

export function collectivePivot(
  capture: CollectiveCapture,
  pivot: CollectivePivot,
): Point | WorldRejected {
  const decoded = decodePivot(pivot, options);
  if (decoded._tag === "Failure")
    return new WorldRejected({
      world: "",
      reason: "operation",
      detail: "Invalid pivot",
      issues: [decoded.failure.issue],
    });
  if (decoded.success.kind === "fixed") return Object.freeze({ ...decoded.success.at });
  const { offset } = decoded.success;
  const x = capture.centroid.x + offset.x;
  const y = capture.centroid.y + offset.y;
  if (!Number.isFinite(x) || !Number.isFinite(y))
    return new WorldRejected({ world: "", reason: "operation", detail: "Invalid pivot" });
  return Object.freeze({ x, y });
}

function neutral(intent: CollectiveIntent): boolean {
  if (intent.kind === "translate") return intent.delta.x === 0 && intent.delta.y === 0;
  if (intent.kind === "scale") return intent.factor === 1;
  return intent.radians % (2 * Math.PI) === 0;
}

/** Use the same gesture in every World; review must still admit the captured bases. */
export function collectiveChanges(
  capture: CollectiveCapture,
  pivot: Point,
  intent: CollectiveIntent,
): readonly AuthoringWorldChange[] | WorldRejected {
  const decoded = decodeIntent(intent, options);
  if (decoded._tag === "Failure")
    return new WorldRejected({
      world: "",
      reason: "operation",
      detail: "Invalid collective transform",
      issues: [decoded.failure.issue],
    });
  if (neutral(decoded.success)) return [];
  const grouped = new Map<WorldId, { drivers: [NodeId, ...NodeId[]]; mapping: Affine }>();
  for (const { world, id, toFrame } of capture.drivers) {
    const group = grouped.get(world);
    if (group) group.drivers.push(id);
    else grouped.set(world, { drivers: [id], mapping: toFrame });
  }
  return [...grouped].map(([world, group]) => ({
    world,
    edits: [{ kind: "transform-collective", ...group, intent: decoded.success, pivot }],
  }));
}
