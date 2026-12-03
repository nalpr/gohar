import { Data } from "effect";
import type { WorldId } from "./contracts";
import { fitLens, type Lens, type Viewport, type ZoomRange } from "./lens";
import { geometryBounds } from "./semantic-geometry";
import {
  mapSemanticGeometry,
  resolveSemanticTarget,
  semanticComparisonMatrix,
  semanticResultMatches,
  type SemanticIssue,
  type SemanticResult,
  type SemanticTarget,
  type SemanticView,
} from "./semantic-query";
import { invertAffine } from "./spatial-affine";

export class SemanticFocusRejected extends Data.TaggedError("SemanticFocusRejected")<{
  readonly reason:
    | "inactive"
    | "unavailable"
    | "query"
    | "stale"
    | "empty"
    | "scope"
    | "mapping"
    | "geometry"
    | "viewport";
  readonly target?: SemanticTarget;
  readonly issues?: readonly SemanticIssue[];
}> {}

export type SemanticFraming = Readonly<{
  space: Readonly<{ kind: "world"; world: WorldId }> | Readonly<{ kind: "comparison" }>;
  /** Omit to frame the whole result, or choose an index in its declared order. */
  member?: number;
}>;

/** Frame authored geometry in one declared coordinate space without granting a World visit. */
export function frameSemanticResult(
  view: SemanticView,
  result: SemanticResult,
  framing: SemanticFraming,
  viewport: Viewport,
  lens: Lens,
  range: ZoomRange,
): Lens | SemanticFocusRejected {
  if (!semanticResultMatches(result, view)) return new SemanticFocusRejected({ reason: "stale" });
  if (result.issues.length)
    return new SemanticFocusRejected({ reason: "query", issues: result.issues });
  let members = result.members;
  if (framing.member !== undefined) {
    const member = members[framing.member];
    if (!member) return new SemanticFocusRejected({ reason: "empty" });
    members = [member];
  }
  if (!members.length) return new SemanticFocusRejected({ reason: "empty" });
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const target of members) {
    let geometry = resolveSemanticTarget(view, target)?.geometry;
    if (!geometry) return new SemanticFocusRejected({ reason: "geometry", target });
    if (framing.space.kind === "world") {
      if (target.world !== framing.space.world)
        return new SemanticFocusRejected({ reason: "scope", target });
    } else {
      const mapping = semanticComparisonMatrix(view, target.world);
      if (!mapping || !invertAffine(mapping))
        return new SemanticFocusRejected({ reason: "mapping", target });
      geometry = mapSemanticGeometry(geometry, mapping);
    }
    const { min, max } = geometryBounds(geometry);
    if (![min.x, min.y, max.x, max.y].every(Number.isFinite))
      return new SemanticFocusRejected({ reason: "geometry", target });
    left = Math.min(left, min.x);
    top = Math.min(top, min.y);
    right = Math.max(right, max.x);
    bottom = Math.max(bottom, max.y);
  }
  const bounds = {
    at: { x: left / 2 + right / 2, y: top / 2 + bottom / 2 },
    width: right - left,
    height: bottom - top,
  };
  const next = fitLens(bounds, viewport, range, lens.zoom);
  if (!next) return new SemanticFocusRejected({ reason: "viewport" });
  return next;
}
