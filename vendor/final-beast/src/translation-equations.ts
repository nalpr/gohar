export type TranslationRow = Readonly<{ values: Float64Array; target: number }>;

type Normal = Readonly<{ vector: Float64Array; length: number }>;
export type TranslationBasisCache = {
  basis?: Readonly<{ rows: readonly TranslationRow[]; normals: readonly (Normal | undefined)[] }>;
};

function dot(a: Float64Array, b: Float64Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

function sameCoefficients(a: readonly TranslationRow[], b: readonly TranslationRow[]) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const old = a[i]!.values;
    const next = b[i]!.values;
    if (old.length !== next.length) return false;
    for (let j = 0; j < old.length; j++) if (old[j] !== next[j]) return false;
  }
  return true;
}

/** An orthonormal row basis for exact translation constraints, not a best-fit pose. */
export function translationEquations(size: number, tolerance: number) {
  const basis: Float64Array[] = [];
  const result = new Float64Array(size);
  return {
    /** A failed group of preferences does not change the solution. */
    add(
      rows: readonly TranslationRow[],
      cache?: TranslationBasisCache,
      rejected?: (index: number) => void,
    ) {
      const previous = cache?.basis;
      const reusable =
        previous && sameCoefficients(previous.rows, rows) ? previous.normals : undefined;
      const normals: (Normal | undefined)[] = [];
      const added: Float64Array[] = [];
      const next = result.slice();
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r]!;
        let normal = reusable?.[r];
        if (!reusable && basis.length + added.length < size) {
          const vector = row.values.slice();
          const initialNorm = Math.sqrt(dot(vector, vector));
          const existing = [...basis, ...added];
          // Re-orthogonalize to reduce drift in nearly parallel constraints.
          for (let pass = 0; pass < 2; pass++) {
            for (const previous of existing) {
              const projection = dot(vector, previous);
              if (projection === 0) continue;
              for (let i = 0; i < size; i++) vector[i] = vector[i]! - projection * previous[i]!;
            }
          }
          const length = Math.sqrt(dot(vector, vector));
          if (length > 1e-10 * Math.max(initialNorm, 1)) {
            for (let i = 0; i < size; i++) vector[i] = vector[i]! / length;
            normal = { vector, length };
          }
        }
        if (cache && !reusable) normals.push(normal);
        const residual = row.target - dot(row.values, next);
        if (!Number.isFinite(residual)) {
          rejected?.(r);
          return false;
        }
        if (!normal) {
          if (Math.abs(residual) > tolerance) {
            rejected?.(r);
            return false;
          }
          continue;
        }
        const target = residual / normal.length;
        if (!Number.isFinite(target)) {
          rejected?.(r);
          return false;
        }
        if (target !== 0) {
          for (let i = 0; i < size; i++) next[i] = next[i]! + normal.vector[i]! * target;
        }
        added.push(normal.vector);
      }
      if (!next.every(Number.isFinite)) return false;
      if (cache && !reusable) cache.basis = { rows, normals };
      basis.push(...added);
      result.set(next);
      return true;
    },
    minimum: () => result,
  };
}
