import {
  allowsCollision,
  CollisionFilterSchema,
  colliderInRange,
  collisionPointInRange,
  CollisionLimits,
  CollisionRejected,
  resolveColliders,
  type CollisionFilter,
  type CompiledColliders,
  type PlacedCollider,
} from "./collision-geometry";
import { Schema } from "effect";
import type { Point } from "./spatial-affine";
import type { Construction } from "./world-construction";

export type CollisionContact = Readonly<{
  a: string;
  b: string;
  kind: "touch" | "penetration";
  separation: number;
  pointA: Point;
  pointB: Point;
  /** World-space outward normal on A, directed toward B when separated. */
  normal: Point;
}>;
export type CollisionSweep = Readonly<{
  a: string;
  b: string;
  kind: "hit" | "initial-overlap";
  fraction: number;
  pointA: Point;
  pointB: Point;
  normal: Point;
}>;
export type CollisionRayHit = Readonly<{
  collider: string;
  kind: "hit" | "initial-overlap";
  fraction: number;
  point: Point;
  normal: Point | null;
}>;

type QueryResult<A> = A | CollisionRejected;
export type CollisionScene = Readonly<{
  colliders: readonly PlacedCollider[];
  contact: (a: string, b: string) => QueryResult<CollisionContact | null>;
  overlaps: (collider: string) => QueryResult<readonly CollisionContact[]>;
  ray: (
    start: Point,
    end: Point,
    filter: CollisionFilter,
  ) => QueryResult<readonly CollisionRayHit[]>;
  sweep: (
    a: string,
    b: string,
    deltaA: Point,
    deltaB?: Point,
  ) => QueryResult<CollisionSweep | null>;
  dispose: () => void;
}>;
export type CollisionQueries = Readonly<{
  scene: (definition: CompiledColliders, view: Construction) => QueryResult<CollisionScene>;
}>;

/**
 * Backend primitives over concrete placed geometry. A backend never sees world
 * policy: identity, participation, filtering, range, ordering and the
 * touching/penetration split stay in this module so every engine gets the same
 * contract.
 */
export type CollisionBackend = Readonly<{
  contact: (a: PlacedCollider, b: PlacedCollider) => QueryResult<CollisionContact | null>;
  /** Sweep `a` by the relative translation. `b` is stationary for the cast. */
  cast: (
    a: PlacedCollider,
    b: PlacedCollider,
    deltaA: Point,
    deltaB: Point,
  ) => QueryResult<Readonly<{
    fraction: number;
    pointA: Point;
    pointB: Point;
    normal: Point;
  }> | null>;
  rayHit: (
    collider: PlacedCollider,
    start: Point,
    end: Point,
  ) => QueryResult<
    | Readonly<{ kind: "hit"; fraction: number; normal: Point | null }>
    | Readonly<{ kind: "initial-overlap" }>
    | null
  >;
  dispose?: () => void;
}>;

const zero: Point = Object.freeze({ x: 0, y: 0 });
const tolerance = CollisionLimits.contactTolerance;
const add = (a: Point, b: Point, fraction = 1): Point => ({
  x: a.x + b.x * fraction,
  y: a.y + b.y * fraction,
});
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
const point = ({ x, y }: Point): Point => ({ x, y });
const finite = ({ x, y }: Point) => Number.isFinite(x) && Number.isFinite(y);
const validNormal = (normal: Point) => finite(normal) && dot(normal, normal) > 0;
const fractionInRange = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
const isFilter = Schema.is(CollisionFilterSchema);

function sweep(
  backend: CollisionBackend,
  a: PlacedCollider,
  b: PlacedCollider,
  da: Point,
  db: Point,
): QueryResult<CollisionSweep | null> {
  const before = backend.contact(a, b);
  if (before instanceof CollisionRejected) return before;
  const relative = add(da, db, -1);
  if (before) {
    if (before.kind === "penetration") {
      return { ...before, kind: "initial-overlap", fraction: 0 };
    }
    // For convex shapes, tangent or separating translation at a supporting plane
    // cannot cross that plane. Do not let a backend zero-TOI hit block departure.
    if (dot(relative, before.normal) <= 0) return null;
    return { ...before, kind: "hit", fraction: 0 };
  }
  if (relative.x === 0 && relative.y === 0) return null;
  const hit = backend.cast(a, b, da, db);
  if (hit instanceof CollisionRejected) return hit;
  if (!hit) return null;
  if (
    !fractionInRange(hit.fraction) ||
    !finite(hit.pointA) ||
    !finite(hit.pointB) ||
    !validNormal(hit.normal)
  ) {
    return new CollisionRejected({ reason: "backend", detail: "Invalid sweep hit." });
  }
  return { a: a.id, b: b.id, kind: "hit", ...hit };
}

/** Bind one backend to the shared collision policy. */
export function collisionQueries(backend: CollisionBackend): CollisionQueries {
  return {
    scene(definition, view) {
      const colliders = resolveColliders(definition, view);
      if (colliders instanceof CollisionRejected) return colliders;
      const entries = new Map<string, PlacedCollider>(
        colliders.map((collider) => [collider.id, collider]),
      );
      const missing = (collider: string) => new CollisionRejected({ reason: "identity", collider });
      const eligible = (a: PlacedCollider, b: PlacedCollider) => a !== b && allowsCollision(a, b);
      return {
        colliders,
        contact(aId, bId) {
          const a = entries.get(aId);
          const b = entries.get(bId);
          if (!a) return missing(aId);
          if (!b) return missing(bId);
          return eligible(a, b) ? backend.contact(a, b) : null;
        },
        overlaps(id) {
          const a = entries.get(id);
          if (!a) return missing(id);
          const overlaps: CollisionContact[] = [];
          for (const b of entries.values()) {
            if (!eligible(a, b)) continue;
            const hit = backend.contact(a, b);
            if (hit instanceof CollisionRejected) return hit;
            if (hit?.kind === "penetration") overlaps.push(hit);
          }
          return overlaps;
        },
        ray(start, end, filter) {
          const direction = add(end, start, -1);
          if (
            !collisionPointInRange(start) ||
            !collisionPointInRange(end) ||
            !isFilter(filter) ||
            Math.hypot(direction.x, direction.y) < tolerance
          )
            return new CollisionRejected({ reason: "query", detail: "Invalid ray or filter." });
          const hits: CollisionRayHit[] = [];
          for (const collider of colliders) {
            if (!allowsCollision(filter, collider)) continue;
            const hit = backend.rayHit(collider, start, end);
            if (hit instanceof CollisionRejected) return hit;
            if (!hit) continue;
            if (hit.kind === "initial-overlap") {
              hits.push({
                collider: collider.id,
                kind: "initial-overlap",
                fraction: 0,
                point: start,
                normal: null,
              });
              continue;
            }
            if (!fractionInRange(hit.fraction))
              return new CollisionRejected({
                reason: "backend",
                collider: collider.id,
                detail: "Invalid ray fraction.",
              });
            const normal = hit.normal;
            hits.push({
              collider: collider.id,
              kind: "hit",
              fraction: hit.fraction,
              point: add(start, direction, hit.fraction),
              normal: normal !== null && validNormal(normal) ? point(normal) : null,
            });
          }
          // Placement is in ID order; stable sort preserves it for equal fractions.
          return hits.sort((a, b) => a.fraction - b.fraction);
        },
        sweep(aId, bId, deltaA, deltaB = zero) {
          const a = entries.get(aId);
          const b = entries.get(bId);
          if (!a) return missing(aId);
          if (!b) return missing(bId);
          if (!eligible(a, b)) return null;
          for (const [entry, delta] of [
            [a, deltaA],
            [b, deltaB],
          ] as const) {
            if (
              !colliderInRange({
                ...entry,
                center: add(entry.center, delta),
              })
            ) {
              return new CollisionRejected({ reason: "range", collider: entry.id });
            }
          }
          return sweep(backend, a, b, deltaA, deltaB);
        },
        dispose: () => backend.dispose?.(),
      } satisfies CollisionScene;
    },
  };
}
