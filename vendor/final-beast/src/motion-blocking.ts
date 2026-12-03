import { type NodeId } from "./contracts";
import {
  allowsCollision,
  CollisionLimits,
  CollisionRejected,
  resolveColliders,
  type CompiledColliders,
  type PlacedCollider,
} from "./collision-geometry";
import type {
  CollisionContact,
  CollisionQueries,
  CollisionScene,
  CollisionSweep,
} from "./collision-query";
import { SimulationRejected } from "./simulation";
import type { Point } from "./spatial-affine";
import { stageConstruction, type Construction } from "./world-construction";
import { WorldRejected } from "./world-document";

export type BlockingMotion = Readonly<{
  queries: CollisionQueries;
  colliders: CompiledColliders;
}>;

type CollisionIssue =
  | Readonly<{ kind: "driver-count" }>
  | Readonly<{ kind: "geometry"; cause: CollisionRejected }>
  | Readonly<{ kind: "non-translation"; collider: string }>
  | Readonly<{ kind: "initial-overlap"; hit: CollisionSweep }>
  | Readonly<{ kind: "endpoint-penetration"; contact: CollisionContact }>
  | Readonly<{ kind: "clipped-constraint"; hit: CollisionSweep; cause: WorldRejected }>
  | Readonly<{ kind: "clipped-obstruction"; hit: CollisionSweep }>;

export class MotionCollisionRejected extends SimulationRejected {
  constructor(readonly issue: CollisionIssue) {
    super({ reason: "collision", detail: issue.kind });
  }
}

type Translation = Readonly<{ kind: "move"; id: NodeId; edit: { readonly translate: Point } }>;
type BlockingCandidate = Readonly<{ construction: Construction; obstruction?: CollisionSweep }>;
type Obstruction = Readonly<{ hit: CollisionSweep; relative: Point }>;
const motionTolerance = 1e-7;
const geometryFailure = (cause: CollisionRejected) =>
  new MotionCollisionRejected({ kind: "geometry", cause });
const relativeTo = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const magnitude = ({ x, y }: Point) => Math.hypot(x, y);
const sameShape = (a: PlacedCollider, b: PlacedCollider) => {
  const sa = a.shape;
  const sb = b.shape;
  return sa.kind === "circle"
    ? sb.kind === "circle" && Math.abs(sa.radius - sb.radius) <= motionTolerance
    : sb.kind === "box" &&
        Math.abs(sa.halfWidth - sb.halfWidth) <= motionTolerance &&
        Math.abs(sa.halfHeight - sb.halfHeight) <= motionTolerance &&
        Math.abs(Math.sin((a.rotation - b.rotation) / 2)) <= motionTolerance;
};

function firstObstruction(
  start: CollisionScene,
  next: CollisionScene,
): Obstruction | MotionCollisionRejected | undefined {
  const byId = new Map(next.colliders.map((collider) => [collider.id, collider]));
  const blockers: { collider: PlacedCollider; delta: Point }[] = [];
  for (const collider of start.colliders) {
    if (collider.participation !== "block") continue;
    const after = byId.get(collider.id);
    if (!after || !sameShape(collider, after)) {
      return new MotionCollisionRejected({ kind: "non-translation", collider: collider.id });
    }
    blockers.push({ collider, delta: relativeTo(after.center, collider.center) });
  }
  let first: Obstruction | undefined;
  for (const [i, a] of blockers.entries()) {
    for (let j = i + 1; j < blockers.length; j++) {
      const b = blockers[j]!;
      if (!allowsCollision(a.collider, b.collider)) continue;
      const relative = relativeTo(a.delta, b.delta);
      // Shared translation preserves the pair's separation, including authored internal overlaps.
      if (magnitude(relative) <= motionTolerance) continue;
      const hit = start.sweep(a.collider.id, b.collider.id, a.delta, b.delta);
      if (hit instanceof CollisionRejected) return geometryFailure(hit);
      if (hit?.kind === "initial-overlap") {
        return new MotionCollisionRejected({ kind: "initial-overlap", hit });
      }
      if (hit) {
        if (!first || hit.fraction < first.hit.fraction) first = { hit, relative };
        continue;
      }
      const contact = next.contact(a.collider.id, b.collider.id);
      if (contact instanceof CollisionRejected) return geometryFailure(contact);
      if (contact?.kind === "penetration") {
        // An endpoint check is a guard, not an alternative to a continuous cast.
        return new MotionCollisionRejected({ kind: "endpoint-penetration", contact });
      }
    }
  }
  return first;
}

export function validateBlockingMotion(
  { colliders }: BlockingMotion,
  driverCount: number,
  view: Construction,
): MotionCollisionRejected | undefined {
  if (driverCount !== 1) return new MotionCollisionRejected({ kind: "driver-count" });
  const scene = resolveColliders(colliders, view);
  if (scene instanceof CollisionRejected) return geometryFailure(scene);
}

/** Both candidates use ordinary structural edits. Nothing is installed until the step accepts. */
export function stageBlockingMove(
  { queries, colliders }: BlockingMotion,
  base: Construction,
  edit: Translation | undefined,
): BlockingCandidate | MotionCollisionRejected | WorldRejected {
  if (!edit) return { construction: base };
  const requested = stageConstruction(base.document, [edit]);
  if (requested instanceof WorldRejected) return requested;
  const before = queries.scene(colliders, base);
  if (before instanceof CollisionRejected) return geometryFailure(before);
  const after = queries.scene(colliders, requested);
  if (after instanceof CollisionRejected) return geometryFailure(after);
  const obstruction = firstObstruction(before, after);
  if (obstruction instanceof MotionCollisionRejected) return obstruction;
  if (!obstruction) return { construction: requested };

  const { hit, relative } = obstruction;
  const approach = relative.x * hit.normal.x + relative.y * hit.normal.y;
  const fraction =
    approach > 0
      ? Math.max(0, hit.fraction - (2 * CollisionLimits.contactTolerance) / approach)
      : 0;
  const { x, y } = edit.edit.translate;
  // A zero clip is identical to the known start pose (no motion to restage or sweep).
  if (fraction === 0) return { construction: base, obstruction: hit };
  const clipped = stageConstruction(base.document, [
    { ...edit, edit: { translate: { x: x * fraction, y: y * fraction } } },
  ]);
  if (clipped instanceof WorldRejected) {
    return new MotionCollisionRejected({ kind: "clipped-constraint", hit, cause: clipped });
  }
  const candidate = queries.scene(colliders, clipped);
  if (candidate instanceof CollisionRejected) return geometryFailure(candidate);
  const recheck = firstObstruction(before, candidate);
  if (recheck instanceof MotionCollisionRejected) return recheck;
  if (recheck) {
    return new MotionCollisionRejected({ kind: "clipped-obstruction", hit: recheck.hit });
  }
  return { construction: clipped, obstruction: hit };
}
