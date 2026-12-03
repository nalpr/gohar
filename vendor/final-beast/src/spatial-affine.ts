import { Schema } from "effect";

export const PointSchema = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
export type Point = typeof PointSchema.Type;
export const AffineSchema = Schema.Struct({
  a: Schema.Finite,
  b: Schema.Finite,
  c: Schema.Finite,
  d: Schema.Finite,
  tx: Schema.Finite,
  ty: Schema.Finite,
});
export type Affine = typeof AffineSchema.Type;
export type LocalTransform = Readonly<{
  x: number;
  y: number;
  rotation: number;
  scale: Point;
  skew: Point;
  pivot: Point;
  origin: Point;
}>;
export const zero: Point = Object.freeze({ x: 0, y: 0 });
export const identityAffine: Affine = Object.freeze({ a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 });

export function localAffine(
  local: LocalTransform,
  staged?: Readonly<{ x: number; y: number; angle: number; sx: number; sy: number; skew?: Point }>,
): Affine {
  const { pivot, origin } = local;
  const skew = staged?.skew ?? local.skew;
  const rotation = staged?.angle ?? local.rotation;
  const sx = staged?.sx ?? local.scale.x;
  const sy = staged?.sy ?? local.scale.y;
  const a = Math.cos(rotation + skew.y) * sx;
  const b = Math.sin(rotation + skew.y) * sx;
  const c = -Math.sin(rotation - skew.x) * sy;
  const d = Math.cos(rotation - skew.x) * sy;
  const ox = -origin.x;
  const oy = -origin.y;
  return {
    a,
    b,
    c,
    d,
    tx: (staged?.x ?? local.x) - (pivot.x * a + pivot.y * c) + (ox * a + oy * c) - ox,
    ty: (staged?.y ?? local.y) - (pivot.x * b + pivot.y * d) + (ox * b + oy * d) - oy,
  };
}

export function appendAffine(left: Affine, right: Affine): Affine {
  return {
    a: right.a * left.a + right.b * left.c,
    b: right.a * left.b + right.b * left.d,
    c: right.c * left.a + right.d * left.c,
    d: right.c * left.b + right.d * left.d,
    tx: right.tx * left.a + right.ty * left.c + left.tx,
    ty: right.tx * left.b + right.ty * left.d + left.ty,
  };
}

export function applyAffine(matrix: Affine, point: Point): Point {
  return {
    x: matrix.a * point.x + matrix.c * point.y + matrix.tx,
    y: matrix.b * point.x + matrix.d * point.y + matrix.ty,
  };
}

export function invertAffine(matrix: Affine): Affine | undefined {
  const { a, b, c, d, tx, ty } = matrix;
  if (![a, b, c, d, tx, ty].every(Number.isFinite)) return;
  const norm = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (!(norm > 0)) return;
  const na = a / norm;
  const nb = b / norm;
  const nc = c / norm;
  const nd = d / norm;
  const determinant = na * nd - nb * nc;
  if (!(Math.abs(determinant) > 1e-12)) return;
  // Invert the normalized matrix, then scale back. Inverting `a * d - b * c`
  // directly overflows for large finite transforms and yields a zero matrix.
  const na2 = nd / determinant;
  const nb2 = -nb / determinant;
  const nc2 = -nc / determinant;
  const nd2 = na / determinant;
  const inverse = {
    a: na2 / norm,
    b: nb2 / norm,
    c: nc2 / norm,
    d: nd2 / norm,
    tx: (-na2 * tx - nc2 * ty) / norm,
    ty: (-nb2 * tx - nd2 * ty) / norm,
  };
  return Object.values(inverse).every(Number.isFinite) ? inverse : undefined;
}

export function transformAt(x: number, y: number): LocalTransform {
  return { x, y, rotation: 0, scale: { x: 1, y: 1 }, skew: zero, pivot: zero, origin: zero };
}

/** Compare the two linear columns at their own scale and the origin in World units. */
export function sameAffine(a: Affine, b: Affine): boolean {
  const column = (x: number, y: number, u: number, v: number) => {
    const gap = Math.max(Math.abs(x - u), Math.abs(y - v));
    return (
      Number.isFinite(gap) &&
      gap <= 1e-10 * Math.max(Math.abs(x), Math.abs(y), Math.abs(u), Math.abs(v))
    );
  };
  return (
    column(a.a, a.b, b.a, b.b) &&
    column(a.c, a.d, b.c, b.d) &&
    Math.max(Math.abs(a.tx - b.tx), Math.abs(a.ty - b.ty)) <= 1e-7
  );
}

/** Convert a desired parent-local matrix to a Pixi pose, retaining pivot and origin. */
export function affineWithMetadata(
  matrix: Affine,
  current: LocalTransform,
): LocalTransform | undefined {
  if (!invertAffine(matrix)) return;
  const atOrigin = { ...matrix, tx: 0, ty: 0 };
  const staged = { ...current, x: 0, y: 0 };
  let pose = staged;
  if (!sameAffine(atOrigin, { ...localAffine(staged), tx: 0, ty: 0 })) {
    const signX = Math.sign(current.scale.x) || 1;
    const signY = Math.sign(current.scale.y) || 1;
    const wrapNear = (angle: number, reference: number) =>
      angle + Math.round((reference - angle) / (2 * Math.PI)) * (2 * Math.PI);
    const xAngle = Math.atan2(signX * matrix.b, signX * matrix.a);
    const yAngle = Math.atan2(-signY * matrix.c, signY * matrix.d);
    const rotation = wrapNear(xAngle - current.skew.y, current.rotation);
    pose = {
      ...staged,
      rotation,
      scale: {
        x: signX * Math.hypot(matrix.a, matrix.b),
        y: signY * Math.hypot(matrix.c, matrix.d),
      },
    };
    const preservesSkew = (local: LocalTransform) =>
      sameAffine(atOrigin, { ...localAffine(local), tx: 0, ty: 0 });
    if (!preservesSkew(pose)) {
      const reflected = { ...pose, scale: { x: pose.scale.x, y: -pose.scale.y } };
      if (preservesSkew(reflected)) {
        pose = reflected;
      } else {
        pose.skew = {
          x: wrapNear(rotation - yAngle, current.skew.x),
          y: current.skew.y,
        };
      }
    }
  }
  const offset = localAffine(pose);
  const result = { ...pose, x: matrix.tx - offset.tx, y: matrix.ty - offset.ty };
  if (sameAffine(matrix, localAffine(result))) return result;
}

/** Represent an affine transform without losing shear or reflection. */
export function decomposeAffine(matrix: Affine): LocalTransform | undefined {
  if (!invertAffine(matrix)) return;
  const rotation = Math.atan2(matrix.b, matrix.a);
  const local = {
    ...transformAt(matrix.tx, matrix.ty),
    rotation,
    scale: { x: Math.hypot(matrix.a, matrix.b), y: Math.hypot(matrix.c, matrix.d) },
    skew: { x: rotation - Math.atan2(-matrix.c, matrix.d), y: 0 },
  };
  const check = localAffine(local);
  if (
    (["a", "b", "c", "d", "tx", "ty"] as const).every(
      (key) => Math.abs(check[key] - matrix[key]) <= 1e-9,
    )
  )
    return local;
}
