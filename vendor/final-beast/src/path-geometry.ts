import { Data, Schema } from "effect";
import { PointSchema, type Point } from "./spatial-affine";

export const PathSegmentSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("line"), to: PointSchema }),
  Schema.Struct({ kind: Schema.Literal("quadratic"), control: PointSchema, to: PointSchema }),
  Schema.Struct({
    kind: Schema.Literal("cubic"),
    first: PointSchema,
    second: PointSchema,
    to: PointSchema,
  }),
]);
export const PathSpecSchema = Schema.Struct({
  start: PointSchema,
  segments: Schema.Array(PathSegmentSchema),
  closed: Schema.optional(Schema.Boolean),
});
export const PathAtSchema = Schema.Struct({
  kind: Schema.Literals(["distance", "proportion"]),
  value: Schema.Finite,
});
export const PathPolicySchema = Schema.Literals(["reject", "clamp", "wrap"]);
export type PathPoint = Point;
export type PathSegment = typeof PathSegmentSchema.Type;
export type PathSpec = typeof PathSpecSchema.Type;
export type PathAt = typeof PathAtSchema.Type;
export type PathPolicy = typeof PathPolicySchema.Type;
export type PathSpace =
  | Readonly<{ kind: "local" }>
  | Readonly<{
      kind: "world";
      transform: { a: number; b: number; c: number; d: number; tx: number; ty: number };
    }>;
export type PathSample = Readonly<{
  position: PathPoint;
  tangent: PathPoint;
  distance: number;
  proportion: number;
  segment: number;
}>;

export class PathRejected extends Data.TaggedError("PathRejected")<{
  readonly reason: "geometry" | "number" | "range" | "policy" | "transform" | "scope";
}> {}

export type PathMetric = Readonly<{
  length: number;
  sample: (at: PathAt, policy: PathPolicy) => PathSample | PathRejected;
  closest: (point: PathPoint) => PathSample | PathRejected;
}>;
export type PathGeometry = Readonly<{
  spec: PathSpec;
  in: (space: PathSpace) => PathMetric | PathRejected;
}>;

const reject = (reason: PathRejected["reason"]) => new PathRejected({ reason });
const finite = ({ x, y }: PathPoint) => Number.isFinite(x) && Number.isFinite(y);
const sub = (a: PathPoint, b: PathPoint) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a: PathPoint, b: PathPoint) => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (p: PathPoint, k: number) => ({ x: p.x * k, y: p.y * k });
const norm = ({ x, y }: PathPoint) => Math.hypot(x, y);
const lerp = (a: PathPoint, b: PathPoint, t: number) => add(mul(a, 1 - t), mul(b, t));
const distance = (a: PathPoint, b: PathPoint) => norm(sub(a, b));
const copy = (p: PathPoint): PathPoint => Object.freeze({ x: p.x, y: p.y });

export type PathControl =
  | Readonly<{ kind: "start" | "end" }>
  | Readonly<{ kind: "control" | "first" | "second"; segment: number }>;

export function endAt(spec: PathSpec, to: PathPoint): PathSpec {
  return {
    ...spec,
    segments: spec.segments.map((segment, i) =>
      i === spec.segments.length - 1 ? { ...segment, to } : segment,
    ),
  };
}

export function pathControlPoint(spec: PathSpec, slot: PathControl): PathPoint | undefined {
  if (!("segment" in slot)) return slot.kind === "start" ? spec.start : spec.segments.at(-1)?.to;
  const segment = spec.segments[slot.segment];
  if (segment?.kind === "quadratic" && slot.kind === "control") return segment.control;
  if (segment?.kind === "cubic" && slot.kind !== "control") return segment[slot.kind];
}

export function movePathControl(
  spec: PathSpec,
  slot: PathControl,
  point: PathPoint,
): PathSpec | PathRejected {
  if (!pathControlPoint(spec, slot)) return reject("geometry");
  if (!("segment" in slot))
    return slot.kind === "start" ? { ...spec, start: point } : endAt(spec, point);
  return {
    ...spec,
    segments: spec.segments.map((segment, i) =>
      i === slot.segment ? { ...segment, [slot.kind]: point } : segment,
    ),
  };
}

function points(start: PathPoint, segment: PathSegment) {
  switch (segment.kind) {
    case "line":
      return [start, segment.to];
    case "quadratic":
      return [start, segment.control, segment.to];
    case "cubic":
      return [start, segment.first, segment.second, segment.to];
  }
}

function bezier(p: readonly PathPoint[], t: number): PathPoint {
  if (p.length === 1) return p[0]!;
  const a = lerp(p[0]!, p[1]!, t);
  if (p.length === 2) return a;
  const b = lerp(p[1]!, p[2]!, t);
  if (p.length === 3) return lerp(a, b, t);
  return lerp(lerp(a, b, t), lerp(b, lerp(p[2]!, p[3]!, t), t), t);
}

const differences = (p: readonly PathPoint[]) => p.slice(1).map((v, i) => sub(v, p[i]!));
const derivative = (p: readonly PathPoint[]) => differences(p).map((v) => mul(v, p.length - 1));

// Five-point Gauss–Legendre, subdivided where the estimate has not converged.
function integrate(speed: (t: number) => number, a: number, b: number) {
  const half = (b - a) / 2;
  const mid = a + half;
  return (
    half *
    ((128 / 225) * speed(mid) +
      0.4786286704993665 *
        (speed(mid - half * 0.5384693101056831) + speed(mid + half * 0.5384693101056831)) +
      0.2369268850561891 *
        (speed(mid - half * 0.906179845938664) + speed(mid + half * 0.906179845938664)))
  );
}

function firstAfter(end: (i: number) => number, size: number, value: number) {
  let low = 0;
  let high = size - 1;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (value < end(mid)) high = mid;
    else low = mid + 1;
  }
  return low;
}

type Arc = Readonly<{
  length: number;
  tangent: (t: number) => PathPoint;
  distanceAt: (t: number) => number;
  parameterAt: (d: number) => number;
}>;

function arc(p: readonly PathPoint[]): number | Arc {
  const velocity = derivative(p);
  const bound = differences(p).reduce((sum, d) => sum + norm(d), 0);
  if (bound === 0 || !Number.isFinite(bound)) return bound;
  const speed = (t: number) => norm(bezier(velocity, t));
  const straight = p.length === 2;
  const table: { t: number; distance: number }[] = [{ t: 0, distance: 0 }];
  let length = 0;
  const append = (t: number, span: number) => table.push({ t, distance: (length += span) });
  const split = (a: number, b: number, whole: number, depth: number): void => {
    const m = (a + b) / 2;
    const left = integrate(speed, a, m);
    const right = integrate(speed, m, b);
    if (depth >= 18 || Math.abs(left + right - whole) <= bound * 1e-9 * (b - a)) {
      append(m, left);
      append(b, right);
    } else {
      split(a, m, left, depth + 1);
      split(m, b, right, depth + 1);
    }
  };
  if (straight) length = bound;
  else split(0, 1, integrate(speed, 0, 1), 0);
  return {
    length,
    tangent(t: number) {
      let controls = velocity;
      let sign = 1;
      while (controls.length) {
        const v = bezier(controls, t);
        const l = norm(v);
        if (l > 0 && (controls.length === 1 || l > bound * 1e-13)) {
          return { x: sign * (v.x / l), y: sign * (v.y / l) };
        }
        controls = derivative(controls);
        if (t === 1) sign = -sign;
      }
      return { x: 0, y: 0 };
    },
    distanceAt(t: number) {
      if (straight || t === 1) return t * length;
      const i = firstAfter((i) => table[i + 1]!.t, table.length - 1, t);
      const a = table[i]!;
      return a.distance + integrate(speed, a.t, t);
    },
    parameterAt(d: number) {
      if (straight || d === 0 || d === length) return d / length;
      const i = firstAfter((i) => table[i + 1]!.distance, table.length - 1, d);
      const a = table[i]!;
      let lo = a.t;
      let hi = table[i + 1]!.t;
      for (let n = 0; n < 32; n++) {
        const mid = (lo + hi) / 2;
        if (a.distance + integrate(speed, a.t, mid) < d) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    },
  };
}

const polynomial = (p: readonly number[], t: number) =>
  p.reduceRight((value, coefficient) => value * t + coefficient, 0);

/** Isolate roots on monotone spans split by the derivative's roots. */
function roots(coefficients: number[]): number[] {
  while (coefficients.length && coefficients.at(-1) === 0) coefficients.pop();
  if (coefficients.length < 2) return [];
  const peak = Math.max(...coefficients.map(Math.abs));
  const p = coefficients.map((v) => v / peak);
  const critical = roots(p.slice(1).map((v, i) => (i + 1) * v)).filter((t) => t > 0 && t < 1);
  const bounds = [0, ...critical, 1];
  const result = critical.filter((t) => Math.abs(polynomial(p, t)) <= 1e-12);
  for (let i = 1; i < bounds.length; i++) {
    let lo = bounds[i - 1]!;
    let hi = bounds[i]!;
    const initial = polynomial(p, lo);
    const end = polynomial(p, hi);
    if (!initial || !end || Math.sign(initial) === Math.sign(end)) continue;
    for (let j = 0; j < 42; j++) {
      const mid = (lo + hi) / 2;
      if (Math.sign(polynomial(p, mid)) === Math.sign(initial)) lo = mid;
      else hi = mid;
    }
    result.push((lo + hi) / 2);
  }
  return result.sort((a, b) => a - b);
}

function nearestParameters(p: readonly PathPoint[], query: PathPoint) {
  // The stationary equation is (B(t)-query) · B'(t) = 0. Successive
  // forward differences give the power coefficients for a Bézier polynomial.
  const origin = sub(p[0]!, query);
  const scale = Math.max(norm(origin), ...differences(p).map(norm));
  if (!Number.isFinite(scale) || scale === 0) return [];
  const normalize = (v: PathPoint) => ({ x: v.x / scale, y: v.y / scale });
  const power = [normalize(origin)];
  let diffs = differences(p).map(normalize);
  const weights = p.length === 4 ? [3, 3, 1] : p.length === 3 ? [2, 1] : [1];
  for (const weight of weights) {
    power.push(mul(diffs[0]!, weight));
    diffs = differences(diffs);
  }
  const equation = Array<number>(2 * p.length - 2).fill(0);
  for (const [i, a] of power.entries()) {
    for (let j = 1; j < power.length; j++) {
      const b = power[j]!;
      equation[i + j - 1] = equation[i + j - 1]! + j * (a.x * b.x + a.y * b.y);
    }
  }
  return roots(equation).filter((t) => t >= 0 && t <= 1);
}

function metric(
  segments: readonly PathPoint[][],
  closed: boolean,
  space: PathSpace,
): PathMetric | PathRejected {
  let linear = (p: PathPoint) => p;
  let translate: PathPoint = { x: 0, y: 0 };
  if (space.kind === "world") {
    const { a, b, c, d, tx, ty } = space.transform;
    const s = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
    if (
      ![a, b, c, d, tx, ty].every(Number.isFinite) ||
      !s ||
      Math.abs((a / s) * (d / s) - (b / s) * (c / s)) <= 1e-12
    )
      return reject("transform");
    linear = ({ x, y }) => ({ x: a * x + c * y, y: b * x + d * y });
    translate = { x: tx, y: ty };
  }

  type Span = Readonly<{
    start: PathPoint;
    relative: readonly PathPoint[];
    curve: Arc;
    segment: number;
    offset: number;
  }>;
  const spans: Span[] = [];
  let length = 0;
  for (const [segment, p] of segments.entries()) {
    const start = add(linear(p[0]!), translate);
    const relative = p.map((v) => linear(sub(v, p[0]!)));
    if (!finite(start) || relative.some((v) => !finite(add(v, start)))) return reject("number");
    const curve = arc(relative);
    if (curve === 0) continue;
    if (typeof curve === "number" || !Number.isFinite(length + curve.length))
      return reject("number");
    spans.push({ start, relative, curve, segment, offset: length });
    length += curve.length;
  }
  if (!(length > 0)) return reject("geometry");
  const sample = (d: number): PathSample => {
    const span =
      spans[firstAfter((i) => spans[i]!.offset + spans[i]!.curve.length, spans.length, d)]!;
    const t = span.curve.parameterAt(Math.min(span.curve.length, d - span.offset));
    return {
      position: add(span.start, bezier(span.relative, t)),
      tangent: span.curve.tangent(t),
      distance: d,
      proportion: d / length,
      segment: span.segment,
    };
  };
  return {
    length,
    sample(at, policy) {
      if (policy === "wrap" && !closed) return reject("policy");
      const max = at.kind === "distance" ? length : 1;
      let value = at.value;
      if (!Number.isFinite(value)) return reject("number");
      if (policy === "wrap") {
        value %= max;
        if (value < 0) value += max;
        if (value === max) value = 0;
      } else if (policy === "clamp") {
        value = Math.max(0, Math.min(value, max));
      } else if (value < 0 || value > max) return reject("range");
      return sample(at.kind === "distance" ? value : value * length);
    },
    closest(point) {
      if (!finite(point)) return reject("number");
      let best = Infinity;
      let at = 0;
      for (const { start, relative, curve, offset } of spans) {
        const query = sub(point, start);
        for (const t of [0, ...nearestParameters(relative, query), 1]) {
          const gap = distance(bezier(relative, t), query);
          if (gap < best) {
            best = gap;
            at = offset + curve.distanceAt(t);
          }
        }
      }
      return Number.isFinite(best) ? sample(at) : reject("number");
    },
  };
}

export function makePath(input: PathSpec): PathGeometry | PathRejected {
  const start = copy(input.start);
  const segments = input.segments.map((s): PathSegment => {
    const to = copy(s.to);
    if (s.kind === "line") return Object.freeze({ kind: s.kind, to });
    if (s.kind === "quadratic")
      return Object.freeze({ kind: s.kind, to, control: copy(s.control) });
    return Object.freeze({ kind: s.kind, to, first: copy(s.first), second: copy(s.second) });
  });
  const spec = Object.freeze({
    start,
    segments: Object.freeze(segments),
    closed: input.closed ?? false,
  });
  const curves = segments.map((s, i) => points(segments[i - 1]?.to ?? start, s));
  if (!finite(start) || curves.some((curve) => curve.some((p) => !finite(p))))
    return reject("number");
  if (spec.closed && segments.length) curves.push([segments.at(-1)!.to, start]);
  const local = metric(curves, spec.closed, { kind: "local" });
  if (local instanceof PathRejected) return local;
  return Object.freeze({
    spec,
    in: (space: PathSpace) => (space.kind === "local" ? local : metric(curves, spec.closed, space)),
  });
}

export function polyline(start: PathPoint, ...points: readonly PathPoint[]): PathSpec {
  return { start, segments: points.map((to) => ({ kind: "line", to })) };
}

export function orthogonalPath(start: PathPoint, ...points: readonly PathPoint[]) {
  if (
    points.some((p, i) => {
      const from = points[i - 1] ?? start;
      return from.x !== p.x && from.y !== p.y;
    })
  )
    return reject("geometry");
  return makePath(polyline(start, ...points));
}
