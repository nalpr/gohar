import {
  Body,
  BodyType,
  Circle,
  Geom,
  Polygon,
  Ray,
  Space,
  Vec2,
  type Shape,
} from "@newkrok/nape-js";
import { CollisionLimits, CollisionRejected, type PlacedCollider } from "./collision-geometry";
import {
  collisionQueries,
  type CollisionBackend,
  type CollisionContact,
  type CollisionQueries,
} from "./collision-query";
import type { Point } from "./spatial-affine";

const tolerance = CollisionLimits.contactTolerance;
const point = ({ x, y }: Point): Point => ({ x, y });
const finite = ({ x, y }: Point) => Number.isFinite(x) && Number.isFinite(y);
const length = ({ x, y }: Point) => Math.hypot(x, y);
const unit = (value: Point): Point | undefined => {
  const magnitude = length(value);
  if (!Number.isFinite(magnitude) || magnitude <= 0) return;
  return { x: value.x / magnitude, y: value.y / magnitude };
};
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;

type Entry = Readonly<{ collider: PlacedCollider; body: Body; shape: Shape }>;
type Pair = Readonly<{
  space: Space;
  a: Body;
  b: Body;
  aShape: Shape;
  bShape: Shape;
}>;

function vec(value: Point) {
  return new Vec2(value.x, value.y);
}

function makeShape(collider: PlacedCollider): Shape {
  return collider.shape.kind === "circle"
    ? new Circle(collider.shape.radius)
    : new Polygon(Polygon.box(collider.shape.halfWidth * 2, collider.shape.halfHeight * 2));
}

function bodyFor(collider: PlacedCollider, shape: Shape) {
  const body = new Body(BodyType.DYNAMIC, vec(collider.center));
  body.rotation = collider.rotation;
  body.allowMovement = false;
  body.allowRotation = false;
  body.shapes.add(shape);
  return body;
}

/**
 * Nape-backed collision primitives. Each scene is an immutable index; each cast
 * pair gets its own two-body Space so the cast can only see the requested pair.
 * No Space is ever stepped. Query bodies are dynamic with movement disabled so
 * casts have a velocity channel without the Space advancing.
 */
export function napeCollisionBackend(): CollisionBackend {
  const space = new Space(vec({ x: 0, y: 0 }));
  space.deterministic = true;
  const entries = new Map<string, Entry>();
  const pairs = new Map<string, Pair>();
  let disposed = false;

  const ensure = (collider: PlacedCollider): Entry | CollisionRejected => {
    if (disposed) return new CollisionRejected({ reason: "backend", detail: "Disposed scene." });
    const existing = entries.get(collider.id);
    if (existing) return existing;
    const shape = makeShape(collider);
    const body = bodyFor(collider, shape);
    body.space = space;
    const entry = { collider, body, shape };
    entries.set(collider.id, entry);
    return entry;
  };

  const pairFor = (a: Entry, b: Entry): Pair => {
    const key = JSON.stringify([a.collider.id, b.collider.id]);
    const cached = pairs.get(key);
    if (cached) return cached;
    const castSpace = new Space(vec({ x: 0, y: 0 }));
    castSpace.deterministic = true;
    const first = bodyFor(a.collider, makeShape(a.collider));
    const second = bodyFor(b.collider, makeShape(b.collider));
    first.space = castSpace;
    second.space = castSpace;
    const pair = {
      space: castSpace,
      a: first,
      b: second,
      aShape: first.shapes.at(0),
      bShape: second.shapes.at(0),
    };
    pairs.set(key, pair);
    return pair;
  };

  function distance(a: Entry, b: Entry) {
    const out1 = Vec2.get();
    const out2 = Vec2.get();
    try {
      const value = Geom.distance(a.shape, b.shape, out1, out2);
      return { value, pointA: point(out1), pointB: point(out2) };
    } finally {
      out1.dispose();
      out2.dispose();
    }
  }

  /** Pair-only cast. Nape reports a conservative toi 1 near miss; only a crossing is a hit. */
  function castPair(a: Entry, b: Entry, relative: Point, allowEnd = false) {
    if (length(relative) === 0) return null;
    if (disposed) return new CollisionRejected({ reason: "backend", detail: "Disposed scene." });
    const pair = pairFor(a, b);
    pair.a.velocity = vec(relative);
    let result;
    try {
      result = pair.space.convexCast(pair.aShape, 1, false);
    } catch {
      return new CollisionRejected({ reason: "backend", detail: "Convex cast failed." });
    }
    try {
      if (!result) return null;
      if (result.shape !== pair.bShape)
        return new CollisionRejected({ reason: "backend", detail: "Cast hit another shape." });
      const fraction = result.toi;
      if (!(fraction < 1) && !allowEnd) return null;
      const hit = point(result.position);
      const castNormal = unit(point(result.normal));
      if (!Number.isFinite(fraction) || !finite(hit) || !castNormal)
        return new CollisionRejected({ reason: "backend", detail: "Invalid cast witness." });
      // Nape reports the surface normal pointing back toward the cast shape.
      return {
        fraction,
        pointA: hit,
        pointB: hit,
        normal: { x: -castNormal.x, y: -castNormal.y },
      };
    } finally {
      result?.dispose();
    }
  }

  /**
   * A touching pair has coincident witnesses. Separate a disposable copy along
   * the center axis and read the closest-point direction, which recovers the
   * true face or corner normal instead of the center axis.
   */
  const touchNormal = (a: Entry, b: Entry): Point | undefined => {
    const centers = {
      x: b.collider.center.x - a.collider.center.x,
      y: b.collider.center.y - a.collider.center.y,
    };
    const away = unit(centers);
    if (!away) return;
    const probeSpace = new Space(vec({ x: 0, y: 0 }));
    const first = bodyFor(a.collider, makeShape(a.collider));
    const second = bodyFor(b.collider, makeShape(b.collider));
    first.space = probeSpace;
    second.space = probeSpace;
    const epsilon = tolerance * 2;
    first.position = vec({
      x: a.collider.center.x - away.x * epsilon,
      y: a.collider.center.y - away.y * epsilon,
    });
    const out1 = Vec2.get();
    const out2 = Vec2.get();
    try {
      Geom.distance(first.shapes.at(0), second.shapes.at(0), out1, out2);
      return unit({ x: out2.x - out1.x, y: out2.y - out1.y });
    } catch {
      return;
    } finally {
      out1.dispose();
      out2.dispose();
      probeSpace.listeners.clear();
      probeSpace.clear();
    }
  };

  const contactNormal = (
    a: Entry,
    b: Entry,
    measured: Readonly<{ value: number; pointA: Point; pointB: Point }>,
  ): Point => {
    const witnesses = {
      x: measured.pointB.x - measured.pointA.x,
      y: measured.pointB.y - measured.pointA.y,
    };
    const touching = Math.abs(measured.value) <= tolerance;
    const fromWitnesses = touching ? unit(witnesses) : undefined;
    if (fromWitnesses) return fromWitnesses;
    if (touching) {
      const fromProbe = touchNormal(a, b);
      if (fromProbe) return fromProbe;
    }
    const centers = {
      x: b.body.position.x - a.body.position.x,
      y: b.body.position.y - a.body.position.y,
    };
    return unit(centers) ?? { x: 1, y: 0 };
  };

  const backend: CollisionBackend = {
    contact(a, b) {
      const left = ensure(a);
      const right = ensure(b);
      if (left instanceof CollisionRejected) return left;
      if (right instanceof CollisionRejected) return right;
      const measured = distance(left, right);
      if (!Number.isFinite(measured.value) || !finite(measured.pointA) || !finite(measured.pointB))
        return new CollisionRejected({ reason: "backend", detail: "Invalid contact witness." });
      if (measured.value > tolerance) return null;
      return {
        a: a.id,
        b: b.id,
        kind: measured.value < -tolerance ? "penetration" : "touch",
        separation: measured.value,
        pointA: measured.pointA,
        pointB: measured.pointB,
        normal: contactNormal(left, right, measured),
      } satisfies CollisionContact;
    },
    cast(a, b, deltaA, deltaB) {
      const left = ensure(a);
      const right = ensure(b);
      if (left instanceof CollisionRejected) return left;
      if (right instanceof CollisionRejected) return right;
      return castPair(left, right, {
        x: deltaA.x - deltaB.x,
        y: deltaA.y - deltaB.y,
      });
    },
    rayHit(collider, start, end) {
      const entry = ensure(collider);
      if (entry instanceof CollisionRejected) return entry;
      const direction = { x: end.x - start.x, y: end.y - start.y };
      const span = length(direction);
      if (!Number.isFinite(span) || span < tolerance)
        return new CollisionRejected({ reason: "query", detail: "Invalid ray." });
      let inside;
      try {
        inside = entry.shape.contains(vec(start));
      } catch {
        return new CollisionRejected({ reason: "backend", collider: collider.id });
      }
      if (inside) return { kind: "initial-overlap" };
      const ray = new Ray(vec(start), vec(direction));
      ray.maxDistance = span;
      let hits;
      try {
        hits = space.rayMultiCast(ray, false);
      } catch {
        return new CollisionRejected({ reason: "backend", collider: collider.id });
      }
      try {
        for (const hit of hits) {
          if (hit.shape !== entry.shape) {
            hit.dispose();
            continue;
          }
          const fraction = hit.distance / span;
          const normal = point(hit.normal);
          hit.dispose();
          if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) return null;
          return { kind: "hit", fraction, normal: finite(normal) ? normal : null };
        }
        return null;
      } finally {
        for (const hit of hits) {
          try {
            hit.dispose();
          } catch {
            // A disposed pooled result is already returned.
          }
        }
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      space.listeners.clear();
      space.clear();
      for (const pair of pairs.values()) {
        pair.space.listeners.clear();
        pair.space.clear();
      }
      pairs.clear();
      entries.clear();
    },
  };
  return backend;
}

/**
 * Build the shared collision contract over Nape. Each scene is a fresh,
 * never-stepped index of the resolved placements, so staged moves never query a
 * stale broadphase. No structural pose is written.
 */
export function openNapeCollisionQueries(): CollisionQueries {
  return {
    scene(definition, view) {
      return collisionQueries(napeCollisionBackend()).scene(definition, view);
    },
  };
}
