import { Data, Schema } from "effect";
import {
  affineWithMetadata,
  appendAffine,
  applyAffine,
  identityAffine,
  invertAffine,
  localAffine,
  sameAffine,
  type Affine,
  type LocalTransform,
  type Point,
} from "./spatial-affine";
import { PointSchema } from "./spatial-affine";
import {
  translationEquations,
  type TranslationBasisCache,
  type TranslationRow,
} from "./translation-equations";

export type SpatialNode<N> = LocalTransform &
  Readonly<{ parent: N | null; uid: number; destroyed: boolean }>;
export type AnchorOf<N> = Readonly<{ node: N; point: Point; scope: N }>;

export const DriverEditSchema = Schema.Struct({
  translate: Schema.optionalKey(PointSchema),
  turn: Schema.optionalKey(Schema.Finite),
  scale: Schema.optionalKey(Schema.Finite),
});
export type DriverEdit = typeof DriverEditSchema.Type;

/** The named coordinate is equal; the other coordinate is free. */
export type AxisOf<N> = Readonly<
  { coordinate: "x" | "y" } & ({ kind: "world" } | { kind: "local"; frame: N })
>;
export type DistributionSpacing =
  | Readonly<{ kind: "equal" }>
  | Readonly<{ kind: "fixed"; gaps: number | readonly number[] }>;
export type DistributionOf<N> = Readonly<{
  anchors: readonly AnchorOf<N>[];
  axis: AxisOf<N>;
  spacing: DistributionSpacing;
  /** Indexes in the authored order. These points are pinned only during creation. */
  references: readonly number[];
}>;
export type ArrangementOf<N> = Readonly<{
  alignments: readonly Readonly<{ a: AnchorOf<N>; b: AnchorOf<N>; axis: AxisOf<N> }>[];
  distribution: Omit<DistributionOf<N>, "references">;
  /** Anchors pinned during the one batch solve. */
  references: readonly AnchorOf<N>[];
  persist?: Readonly<{ alignments?: boolean; distribution?: boolean }>;
}>;
export type EdgeOf<N> = Readonly<{ id?: string }> &
  (
    | Readonly<{ kind: "attachment"; a: AnchorOf<N>; b: AnchorOf<N> }>
    | Readonly<{ kind: "alignment"; a: AnchorOf<N>; b: AnchorOf<N>; axis: AxisOf<N> }>
    | Readonly<{
        kind: "distribution";
        anchors: readonly AnchorOf<N>[];
        axis: AxisOf<N>;
        spacing: DistributionSpacing;
      }>
  );

/** Map structural references without changing the relationship's own identity. */
export function mapEdge<A, B>(
  edge: EdgeOf<A>,
  anchor: (a: AnchorOf<A>) => AnchorOf<B>,
  axis: (a: AxisOf<A>) => AxisOf<B>,
): EdgeOf<B> {
  if (edge.kind === "attachment") return { ...edge, a: anchor(edge.a), b: anchor(edge.b) };
  if (edge.kind === "alignment")
    return { ...edge, a: anchor(edge.a), b: anchor(edge.b), axis: axis(edge.axis) };
  return { ...edge, anchors: edge.anchors.map(anchor), axis: axis(edge.axis) };
}
type Creation<N> = { readonly edge: EdgeOf<N>; readonly references: readonly AnchorOf<N>[] };
export type SolvePose = Readonly<{
  x: number;
  y: number;
  angle: number;
  sx: number;
  sy: number;
  skew?: Point;
}>;
export type DerivedPose = Readonly<{ position: Point; angle?: number }>;
export type SpatialPreview<E = AttachmentRejected> = Readonly<{
  preview: (edit: DriverEdit) => E | undefined;
  restore: () => void;
}>;
type Delta = Point;
type Measurement<N> = Readonly<{
  terms: readonly (readonly [anchor: AnchorOf<N>, weight: number])[];
  axis: Delta;
  target: number;
}>;
type Rejection = "scope" | "number" | "conflict" | "distribution";

export class AttachmentRejected extends Data.TaggedError("AttachmentRejected")<{
  readonly reason: Rejection;
  /** The relationship whose recorded constraints conflict, when one is known. */
  readonly edgeId?: string;
}> {}

// World units, independent of projection or surface width.
const tolerance = 1e-7;
const zero: Delta = { x: 0, y: 0 };
const add = (a: Delta, b: Delta): Delta => ({ x: a.x + b.x, y: a.y + b.y });
const subtract = (a: Delta, b: Delta): Delta => ({ x: a.x - b.x, y: a.y - b.y });
const finite = (a: Delta) => Number.isFinite(a.x) && Number.isFinite(a.y);
const equal = (a: Delta, b: Delta) =>
  Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= tolerance;
const dot = (a: Delta, b: Delta) => a.x * b.x + a.y * b.y;
const noStagedPoses: ReadonlyMap<never, SolvePose> = new Map<never, SolvePose>();
const worldX = { x: 1, y: 0 };
const worldY = { x: 0, y: 1 };
const reject = (reason: Rejection, edgeId?: string) =>
  new AttachmentRejected({ reason, ...(edgeId ? { edgeId } : {}) });

/** One structural distribution invariant shared by establishment, revision and restore. */
function distributionIssue(
  anchors: readonly unknown[],
  spacing:
    | { readonly kind: "equal" }
    | { readonly kind: "fixed"; readonly gaps: number | readonly number[] },
) {
  if (anchors.length < (spacing.kind === "equal" ? 3 : 2)) return "anchors";
  if (spacing.kind === "fixed") {
    const gaps = spacing.gaps;
    if (typeof gaps === "number" ? !Number.isFinite(gaps) : !gaps.every(Number.isFinite))
      return "number";
    if (typeof gaps !== "number" && gaps.length !== anchors.length - 1) return "gaps";
  }
}

export function within<N extends SpatialNode<N>>(node: N, ancestor: N): boolean {
  for (let current: N | null = node; current; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

const pose = (node: LocalTransform): SolvePose => ({
  x: node.x,
  y: node.y,
  angle: node.rotation,
  sx: node.scale.x,
  sy: node.scale.y,
});

function inverseDelta(matrix: Affine, delta: Delta): Delta | undefined {
  const norm = Math.max(
    Math.abs(matrix.a),
    Math.abs(matrix.b),
    Math.abs(matrix.c),
    Math.abs(matrix.d),
  );
  if (!(norm > 0) || !Number.isFinite(norm)) return;
  const a = matrix.a / norm;
  const b = matrix.b / norm;
  const c = matrix.c / norm;
  const d = matrix.d / norm;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) <= 1e-12) return;
  const value = {
    x: (d * (delta.x / norm) - c * (delta.y / norm)) / determinant,
    y: (a * (delta.y / norm) - b * (delta.x / norm)) / determinant,
  };
  return finite(value) ? value : undefined;
}

function projection<N>(
  axis: AxisOf<N>,
  matrix: (node: N) => Affine,
): { normal: Delta; worldPerUnit: number } | undefined {
  if (axis.kind === "world") {
    return { normal: axis.coordinate === "x" ? worldX : worldY, worldPerUnit: 1 };
  }
  const frame = matrix(axis.frame);
  const scale = Math.max(
    Math.abs(frame.a),
    Math.abs(frame.b),
    Math.abs(frame.c),
    Math.abs(frame.d),
  );
  if (!(scale > 0) || !Number.isFinite(scale)) return;
  const a = frame.a / scale;
  const b = frame.b / scale;
  const c = frame.c / scale;
  const d = frame.d / scale;
  const determinant = a * d - b * c;
  if (Math.abs(determinant) <= 1e-12) return;
  // Unit-length inverse row keeps residuals in World distance. The signed
  // determinant matters for fixed local gaps, even when the frame is reflected.
  const [x, y] = axis.coordinate === "x" ? [d, -c] : [-b, a];
  const length = Math.hypot(x, y);
  const sign = Math.sign(determinant);
  return {
    normal: { x: (sign * x) / length, y: (sign * y) / length },
    worldPerUnit: scale * (Math.abs(determinant) / length),
  };
}

export const anchorsOf = <N>(edge: EdgeOf<N>) =>
  edge.kind === "distribution" ? edge.anchors : [edge.a, edge.b];
export const localFrame = <N>(edge: EdgeOf<N>) =>
  edge.kind !== "attachment" && edge.axis.kind === "local" ? edge.axis.frame : undefined;

/** One structural projection shared by dependency, ownership and grant checks. */
export function relationshipTargets<N>(edge: EdgeOf<N>) {
  const nodes = new Set<N>();
  const scopes = new Set<N>();
  for (const anchor of anchorsOf(edge)) {
    nodes.add(anchor.node);
    scopes.add(anchor.scope);
  }
  return { nodes: [...nodes], scopes: [...scopes], frame: localFrame(edge) };
}
const copyAnchor = <N>(anchor: AnchorOf<N>): AnchorOf<N> => ({
  ...anchor,
  point: { ...anchor.point },
});

function measurements<N>(
  edge: EdgeOf<N>,
  matrix: (node: N) => Affine,
): Measurement<N>[] | undefined {
  if (edge.kind === "attachment") {
    const terms = [
      [edge.a, -1],
      [edge.b, 1],
    ] as const;
    return [
      { terms, axis: worldX, target: 0 },
      { terms, axis: worldY, target: 0 },
    ];
  }
  const projected = projection(edge.axis, matrix);
  if (!projected || !finite(projected.normal)) return;
  const axis = projected.normal;
  if (edge.kind === "alignment")
    return [
      {
        terms: [
          [edge.a, -1],
          [edge.b, 1],
        ],
        axis,
        target: 0,
      },
    ];
  const { anchors, spacing } = edge;
  if (spacing.kind === "equal") {
    // No interval variable or sorting: the signed second difference is zero.
    return anchors.slice(2).map((next, i) => ({
      terms: [
        [anchors[i + 1]!, -2],
        [anchors[i]!, 1],
        [next, 1],
      ],
      axis,
      target: 0,
    }));
  }
  if (!(projected.worldPerUnit > 0) || !Number.isFinite(projected.worldPerUnit)) return;
  return anchors.slice(1).map((next, i) => ({
    terms: [
      [anchors[i]!, -1],
      [next, 1],
    ],
    axis,
    target:
      (typeof spacing.gaps === "number" ? spacing.gaps : spacing.gaps[i]!) * projected.worldPerUnit,
  }));
}

/** Positional solver over a supplied hierarchy and pose-write target. */
export class Constraints<N extends SpatialNode<N>> {
  private readonly edges: EdgeOf<N>[] = [];

  constructor(
    readonly root: N,
    private readonly applyPose: (node: N, pose: SolvePose) => void,
    private readonly isDerived: (node: N) => boolean = () => false,
  ) {}

  get count() {
    return this.edges.length;
  }

  snapshotEdges(): readonly EdgeOf<N>[] {
    return this.edges.map((edge) => this.cloneEdge(edge));
  }

  restoreEdges(edges: readonly EdgeOf<N>[]): void {
    this.edges.splice(0, this.edges.length, ...edges.map((edge) => this.cloneEdge(edge)));
  }

  /** Import authored edges into a disposable draft; the caller checks recorded poses. */
  appendRecorded(edges: readonly EdgeOf<N>[]): void {
    for (const edge of edges) this.edges.push(this.cloneEdge(edge));
  }

  private cloneEdge(edge: EdgeOf<N>): EdgeOf<N> {
    const mapped = mapEdge(edge, copyAnchor, (axis) => ({ ...axis }));
    if (mapped.kind !== "distribution") return mapped;
    const { spacing } = mapped;
    return {
      ...mapped,
      spacing:
        spacing.kind === "fixed" && typeof spacing.gaps !== "number"
          ? { kind: "fixed", gaps: [...spacing.gaps] }
          : { ...spacing },
    };
  }

  describe(): readonly EdgeOf<N>[] {
    return this.snapshotEdges();
  }

  /** For transaction-local inspection of additions and removals without cloning edges. */
  edgeMembership(): ReadonlySet<EdgeOf<N>> {
    return new Set(this.edges);
  }

  /** Validate recorded relationships without moving their recorded poses. */
  recordedFailures(): readonly Readonly<{
    reason: AttachmentRejected["reason"];
    edge?: EdgeOf<N>;
  }>[] {
    const hierarchy = this.checkHierarchy();
    if (hierarchy) return [{ reason: hierarchy.reason }];
    const failures: { reason: AttachmentRejected["reason"]; edge?: EdgeOf<N> }[] = [];
    const matrices = new Map<N, Affine>();
    const matrix = (node: N) => this.matrix(node, noStagedPoses, matrices);
    for (const edge of this.edges) {
      if (edge.kind === "distribution") {
        const issue = distributionIssue(edge.anchors, edge.spacing);
        if (issue) {
          failures.push({ reason: issue === "number" ? "number" : "distribution", edge });
          continue;
        }
      }
      const rows = measurements(edge, matrix);
      if (!rows) {
        failures.push({ reason: "number", edge });
        continue;
      }
      let failed = false;
      for (const { terms, axis, target } of rows) {
        const point = (a: AnchorOf<N>) => applyAffine(matrix(a.node), a.point);
        const origin = point(terms[0]![0]);
        const actual = terms.reduce(
          (sum, [a, weight]) => sum + weight * dot(axis, subtract(point(a), origin)),
          0,
        );
        if (!(Math.abs(actual - target) <= tolerance)) {
          failed = true;
          break;
        }
      }
      if (failed) failures.push({ reason: "conflict", edge });
    }
    return failures;
  }

  checkRecorded(): AttachmentRejected | undefined {
    const failure = this.recordedFailures()[0];
    return failure ? reject(failure.reason, failure.edge?.id) : undefined;
  }

  /** Every scope the supplied seeds can reach through the recorded relationships. */
  component(seeds: readonly N[]): readonly N[] {
    return this.affected(seeds, this.edges).scopes;
  }

  /** Replace one relationship after a complete solve; a failure writes nothing. */
  revise(next: EdgeOf<N>, fixed: readonly N[] = []): AttachmentRejected | undefined {
    const index = this.edges.findIndex((edge) => edge.id === next.id);
    const previous = this.edges[index];
    if (index < 0 || !previous || next.id === undefined) return reject("scope");
    if (previous.kind !== next.kind) return reject("scope");
    if (next.kind === "distribution") {
      const issue = distributionIssue(next.anchors, next.spacing);
      if (issue) return reject(issue === "number" ? "number" : "distribution", next.id);
    }
    if (!this.validEdge(next)) return reject("scope");
    const edges = this.edges.map((edge, at) => (at === index ? this.cloneEdge(next) : edge));
    const seeds = [...anchorsOf(previous), ...anchorsOf(next)].map(({ scope }) => scope);
    const affected = this.affected(seeds, edges);
    const pins = fixed.filter((node) => affected.scopes.some((scope) => within(node, scope)));
    let scoped = affected;
    if (pins.length) scoped = this.affected([...seeds, ...pins], edges);
    const base = new Map(scoped.scopes.map((node) => [node, pose(node)]));
    let creation: Creation<N> | undefined;
    if (next.kind === "attachment" && !pins.length) creation = { edge: next, references: [next.b] };
    const staged = this.plan(scoped, base, { fixed: pins }, creation);
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
    this.edges[index] = this.cloneEdge(next);
  }

  /**
   * Restore one scope to a definition-authored pose and re-solve only the
   * definition-owned relationships connected to it. External relationships are
   * left untouched for the caller's complete recorded check.
   */
  resetComponent(
    scope: N,
    position: Readonly<{ x: number; y: number }>,
    definitionOwned: (edge: EdgeOf<N>) => boolean,
  ): AttachmentRejected | undefined {
    if (!this.validScope(scope)) return reject("scope");
    this.applyPose(scope, { ...pose(scope), ...position });
    const edges = this.edges.filter(definitionOwned);
    const affected = this.affected([scope], edges);
    const base = new Map(affected.scopes.map((node) => [node, pose(node)]));
    const staged = this.plan(affected, base, { scope, edit: {} });
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
  }

  point(anchor: AnchorOf<N>): Point {
    return applyAffine(this.matrix(anchor.node), anchor.point);
  }

  matrix(
    node: N,
    staged: ReadonlyMap<N, SolvePose> = noStagedPoses,
    matrices = new Map<N, Affine>(),
  ): Affine {
    if (node === this.root) return identityAffine;
    const known = matrices.get(node);
    if (known) return known;
    if (!node.parent) throw new Error("Attachment scope escaped the World");
    const matrix = appendAffine(
      this.matrix(node.parent, staged, matrices),
      localAffine(node, staged.get(node)),
    );
    matrices.set(node, matrix);
    return matrix;
  }

  attach(moving: AnchorOf<N>, reference: AnchorOf<N>, id?: string): AttachmentRejected | undefined {
    const a = copyAnchor(moving);
    const b = copyAnchor(reference);
    return this.establish(
      { kind: "attachment", a, b, ...(id === undefined ? {} : { id }) },
      [b],
      true,
    );
  }

  alignOnce(moving: AnchorOf<N>, reference: AnchorOf<N>, axis: AxisOf<N>) {
    const b = copyAnchor(reference);
    return this.establish(
      { kind: "alignment", a: copyAnchor(moving), b, axis: { ...axis } },
      [b],
      false,
    );
  }

  linkAlignment(moving: AnchorOf<N>, reference: AnchorOf<N>, axis: AxisOf<N>) {
    const b = copyAnchor(reference);
    return this.establish(
      { kind: "alignment", a: copyAnchor(moving), b, axis: { ...axis } },
      [b],
      true,
    );
  }

  distributeOnce(spec: DistributionOf<N>) {
    return this.establishDistribution(spec, false);
  }

  linkDistribution(spec: DistributionOf<N>) {
    return this.establishDistribution(spec, true);
  }

  /**
   * Establish several alignment equations and one distribution relation in a
   * single solve. A conflict writes nothing; only the listed relations persist.
   */
  arrange(spec: ArrangementOf<N>, identify?: () => string) {
    const { axis, spacing } = spec.distribution;
    const anchors = spec.distribution.anchors.map(copyAnchor);
    const issue = distributionIssue(anchors, spacing);
    if (issue) return reject(issue === "number" ? "number" : "distribution");
    if (!spec.references.length) return reject("distribution");
    let copiedSpacing: DistributionSpacing = { kind: "equal" };
    if (spacing.kind === "fixed") {
      const gaps = typeof spacing.gaps === "number" ? spacing.gaps : [...spacing.gaps];
      if (typeof gaps !== "number" && gaps.length !== anchors.length - 1)
        return reject("distribution");
      if (!(typeof gaps === "number" ? Number.isFinite(gaps) : gaps.every(Number.isFinite))) {
        return reject("number");
      }
      copiedSpacing = { kind: "fixed", gaps };
    }
    const distribution: EdgeOf<N> = {
      kind: "distribution",
      anchors,
      axis: { ...axis },
      spacing: copiedSpacing,
    };
    const alignments: EdgeOf<N>[] = spec.alignments.map(({ a, b, axis }) => ({
      kind: "alignment",
      a: copyAnchor(a),
      b: copyAnchor(b),
      axis: { ...axis },
    }));
    const edges = [distribution, ...alignments];
    if (edges.some((edge) => !this.validEdge(edge))) return reject("scope");
    if (edges.flatMap(anchorsOf).some(({ point }) => !finite(point))) return reject("number");
    const affected = this.affected(
      edges.flatMap(anchorsOf).map(({ scope }) => scope),
      [...this.edges, ...edges],
    );
    const references = spec.references.map(copyAnchor);
    const staged = this.plan(affected, new Map(), undefined, { edge: distribution, references });
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
    const keep = (edge: EdgeOf<N>) =>
      this.edges.push(identify ? { ...edge, id: identify() } : edge);
    if (spec.persist?.distribution !== false) keep(distribution);
    if (spec.persist?.alignments) alignments.forEach(keep);
  }

  unlink(id: string) {
    const index = this.edges.findIndex((edge) => edge.id === id);
    if (index !== -1) this.edges.splice(index, 1);
  }

  private establishDistribution(spec: DistributionOf<N>, persistent: boolean) {
    const { axis, spacing } = spec;
    const anchors = spec.anchors.map(copyAnchor);
    // Two anchors have no equal-interval equation; fixed spacing works for a pair.
    const issue = distributionIssue(anchors, spacing);
    if (issue) return reject(issue === "number" ? "number" : "distribution");
    if (!spec.references.length) return reject("distribution");
    const references: AnchorOf<N>[] = [];
    for (const index of new Set(spec.references)) {
      const anchor = anchors[index];
      if (!Number.isInteger(index) || !anchor) return reject("distribution");
      references.push(anchor);
    }
    let copiedSpacing: DistributionSpacing = { kind: "equal" };
    if (spacing.kind === "fixed") {
      const gaps = typeof spacing.gaps === "number" ? spacing.gaps : [...spacing.gaps];
      if (typeof gaps !== "number" && gaps.length !== anchors.length - 1)
        return reject("distribution");
      if (!(typeof gaps === "number" ? Number.isFinite(gaps) : gaps.every(Number.isFinite))) {
        return reject("number");
      }
      copiedSpacing = { kind: "fixed", gaps };
    }
    return this.establish(
      { kind: "distribution", anchors, axis: { ...axis }, spacing: copiedSpacing },
      references,
      persistent,
    );
  }

  private establish(
    edge: EdgeOf<N>,
    references: readonly AnchorOf<N>[],
    persistent: boolean,
  ): AttachmentRejected | undefined {
    if (!this.validEdge(edge)) return reject("scope");
    const anchors = anchorsOf(edge);
    if (anchors.some(({ point }) => !finite(point))) return reject("number");
    const affected = this.affected(
      anchors.map(({ scope }) => scope),
      [...this.edges, edge],
    );
    const staged = this.plan(affected, new Map(), undefined, { edge, references });
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
    if (persistent) this.edges.push(edge);
  }

  transform(scope: N, edit: DriverEdit): AttachmentRejected | undefined {
    if (!this.validScope(scope)) return reject("scope");
    const staged = this.plan(this.affected([scope], this.edges), new Map(), { scope, edit });
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
  }

  /** Pin all desired World matrices in one positional solve. A failure writes nothing. */
  transformCollective(drivers: readonly Readonly<{ scope: N; transform: Affine }>[]) {
    if (!drivers.length) return reject("scope");
    const desired = new Map(drivers.map(({ scope, transform }) => [scope, transform]));
    if (desired.size !== drivers.length || drivers.some(({ scope }) => !this.validScope(scope)))
      return reject("scope");
    const staged = this.plan(this.affected([...desired.keys()], this.edges), new Map(), {
      collective: desired,
    });
    if (staged instanceof AttachmentRejected) return staged;
    this.commit(staged);
  }

  begin(scope: N) {
    if (!this.validScope(scope)) return reject("scope");
    const affected = this.affected([scope], this.edges);
    const base = new Map(affected.scopes.map((node) => [node, pose(node)]));
    const cache: TranslationBasisCache = {};
    return {
      preview: (edit: DriverEdit): AttachmentRejected | undefined => {
        const staged = this.plan(affected, base, { scope, edit }, undefined, cache);
        if (staged instanceof AttachmentRejected) return staged;
        this.commit(staged);
      },
      restore: () => this.commit(base),
    };
  }

  /** Derived children have authored poses, never independent solver degrees of freedom. */
  beginReflow(frames: readonly N[], nodes: readonly N[]) {
    if (frames.some((frame) => !this.validScope(frame))) return reject("scope");
    const affected = this.affected(frames, this.edges);
    if (nodes.some((node) => affected.scopes.includes(node))) return reject("scope");
    const base = new Map(affected.scopes.map((node) => [node, pose(node)]));
    const derived = new Map(nodes.map((node) => [node, pose(node)]));
    const cache: TranslationBasisCache = {};
    return {
      preview: (overrides: ReadonlyMap<N, DerivedPose>) => {
        const staged = this.plan(affected, base, undefined, undefined, cache, {
          frames,
          overrides,
        });
        if (staged instanceof AttachmentRejected) return staged;
        this.commit(staged);
      },
      restore: () => {
        this.commit(base);
        this.commit(derived);
      },
    };
  }

  /**
   * Preflight a proposed hierarchy without moving native nodes. `parentOf`
   * overrides a node's parent; `removed` names containers that will no longer
   * exist. A link whose anchor escapes its scope is invalid, not rebindable.
   */
  checkHierarchy(
    parentOf?: (node: N) => N | null | undefined,
    removed: ReadonlySet<N> = new Set(),
  ): AttachmentRejected | undefined {
    const parent = (node: N) => {
      const proposed = parentOf?.(node);
      return proposed === undefined ? node.parent : proposed;
    };
    const inside = (node: N, ancestor: N) => {
      for (let current: N | null = node; current; current = parent(current)) {
        if (removed.has(current)) return false;
        if (current === ancestor) return true;
      }
      return false;
    };
    const scope = (node: N) =>
      node !== this.root &&
      !node.destroyed &&
      !removed.has(node) &&
      !this.isDerived(node) &&
      inside(node, this.root);
    for (const edge of this.edges) {
      const frame = localFrame(edge);
      if (frame && (frame.destroyed || removed.has(frame) || !inside(frame, this.root))) {
        return reject("scope");
      }
      for (const anchor of anchorsOf(edge)) {
        if (
          anchor.node.destroyed ||
          removed.has(anchor.node) ||
          !scope(anchor.scope) ||
          !inside(anchor.node, anchor.scope)
        ) {
          return reject("scope");
        }
      }
    }
  }

  forget(subtree: N) {
    for (let index = this.edges.length - 1; index >= 0; index--) {
      const edge = this.edges[index];
      if (!edge) continue;
      const frame = localFrame(edge);
      if (
        anchorsOf(edge).some(
          ({ node, scope }) => within(node, subtree) || within(scope, subtree),
        ) ||
        (frame && within(frame, subtree))
      ) {
        this.edges.splice(index, 1);
      }
    }
  }

  private validScope(scope: N) {
    return (
      scope !== this.root && !scope.destroyed && !this.isDerived(scope) && within(scope, this.root)
    );
  }

  private valid(anchor: AnchorOf<N>) {
    return (
      !anchor.node.destroyed && this.validScope(anchor.scope) && within(anchor.node, anchor.scope)
    );
  }

  private validEdge(edge: EdgeOf<N>) {
    const frame = localFrame(edge);
    return (
      anchorsOf(edge).every((anchor) => this.valid(anchor)) &&
      (!frame || (!frame.destroyed && within(frame, this.root)))
    );
  }

  private affected(seeds: readonly N[], edges: readonly EdgeOf<N>[]) {
    const scopes = new Set(seeds);
    const active = new Set<EdgeOf<N>>();
    for (const scope of scopes) {
      for (const edge of edges) {
        if (active.has(edge)) continue;
        const anchors = anchorsOf(edge);
        const frame = localFrame(edge);
        if (anchors.some(({ node }) => within(node, scope)) || (frame && within(frame, scope))) {
          active.add(edge);
          for (const anchor of anchors) scopes.add(anchor.scope);
        }
      }
    }
    const depth = (node: N): number => {
      let level = 0;
      for (let next = node.parent; next && next !== this.root; next = next.parent) level++;
      return level;
    };
    return {
      scopes: [...scopes].sort((a, b) => depth(a) - depth(b) || a.uid - b.uid),
      edges: [...active],
    };
  }

  private plan(
    affected: ReturnType<Constraints<N>["affected"]>,
    base: ReadonlyMap<N, SolvePose>,
    drivers?:
      | { readonly scope: N; readonly edit: DriverEdit }
      | { readonly collective: ReadonlyMap<N, Affine> }
      | { readonly fixed: readonly N[] },
    creation?: Creation<N>,
    cache?: TranslationBasisCache,
    reflow?: {
      readonly frames: readonly N[];
      readonly overrides: ReadonlyMap<N, DerivedPose>;
    },
  ): Map<N, SolvePose> | AttachmentRejected {
    type Variable = N | null;
    const { root } = this;
    const driver = drivers && "scope" in drivers && drivers;
    const collective = drivers && "collective" in drivers && drivers.collective;
    if (affected.edges.some((edge) => !this.validEdge(edge))) return reject("scope");
    const eligible = new Set(affected.scopes);
    const staged = new Map(affected.scopes.map((node) => [node, base.get(node) ?? pose(node)]));
    for (const [node, override] of reflow?.overrides ?? []) {
      const current = pose(node);
      staged.set(node, {
        ...current,
        ...override.position,
        angle: override.angle ?? current.angle,
      });
    }
    const matrices = new Map<N, Affine>();
    const matrix = (node: N) => this.matrix(node, staged, matrices);
    const effective = (node: Variable): Variable => {
      for (let next = node; next && next !== root; next = next.parent) {
        if (eligible.has(next)) return next;
      }
      return null;
    };

    {
      if (driver) {
        const { scope, edit } = driver;
        const current = staged.get(scope)!;
        const factor = edit.scale ?? 1;
        const local = edit.translate ? inverseDelta(matrix(scope.parent!), edit.translate) : zero;
        const angle = current.angle + (edit.turn ?? 0);
        const sx = current.sx * factor;
        const sy = current.sy * factor;
        if (
          !local ||
          !(factor > 0) ||
          ![angle, sx, sy].every(Number.isFinite) ||
          sx === 0 ||
          sy === 0
        ) {
          return reject("number");
        }
        const position = add(current, local);
        if (!finite(position)) return reject("number");
        staged.set(scope, { ...position, angle, sx, sy });
      }

      const scopes = affected.scopes;
      if (collective) {
        // Parents precede children, so each desired World pose is converted
        // against the already staged parent. Positional corrections below
        // explicitly cancel any later inherited translation at each pin.
        for (const scope of scopes) {
          const desired = collective.get(scope);
          if (!desired) continue;
          if (!invertAffine(desired)) return reject("number");
          const inverse = invertAffine(matrix(scope.parent!));
          if (!inverse) return reject("number");
          const next = affineWithMetadata(appendAffine(inverse, desired), scope);
          if (!next) return reject("number");
          staged.set(scope, { ...pose(next), skew: next.skew });
        }
      }
      const indices = new Map(scopes.map((scope, i) => [scope, i * 2]));
      const inherited = new Map(scopes.map((scope) => [scope, effective(scope.parent)]));
      const size = scopes.length * 2;
      const row = (
        terms: readonly (readonly [scope: Variable, weight: number])[],
        axis: Delta,
        target: number,
      ): TranslationRow => {
        const values = new Float64Array(size);
        // Each unknown is extra World displacement relative to its parent.
        // Subtract common ancestors so that inherited movement is counted once.
        for (const [scope, weight] of terms) {
          for (let next = scope; next; next = inherited.get(next) ?? null) {
            const i = indices.get(next)!;
            values[i] = values[i]! + weight * axis.x;
            values[i + 1] = values[i + 1]! + weight * axis.y;
          }
        }
        return { values, target };
      };
      const pair = (to: Variable, from: Variable, delta: Delta) => [
        row(
          [
            [to, 1],
            [from, -1],
          ],
          worldX,
          delta.x,
        ),
        row(
          [
            [to, 1],
            [from, -1],
          ],
          worldY,
          delta.y,
        ),
      ];
      const equations: TranslationRow[] = [];
      const pin = (scope: Variable, delta: Delta) => equations.push(...pair(scope, null, delta));
      const point = (anchor: AnchorOf<N>): Point => applyAffine(matrix(anchor.node), anchor.point);
      const measure = ({ terms, axis }: Measurement<N>) => {
        const origin = point(terms[0]![0]);
        return terms.reduce(
          (value, [anchor, weight]) => value + weight * dot(axis, subtract(point(anchor), origin)),
          0,
        );
      };
      if (driver) pin(driver.scope, zero);
      if (collective) {
        for (const scope of collective.keys()) pin(scope, zero);
      }
      if (drivers && "fixed" in drivers) {
        for (const scope of drivers.fixed) pin(scope, zero);
      }
      for (const frame of reflow?.frames ?? []) pin(frame, zero);
      if (creation) {
        for (const anchor of creation.references) pin(effective(anchor.node), zero);
        if (creation.edge.kind === "attachment") {
          const { a, b } = creation.edge;
          pin(a.scope, subtract(point(b), point(a)));
        }
      }
      const constraints: { spec: Measurement<N>; edgeId: string | undefined }[] = [];
      const equationEdges = new Map<number, string>();
      for (const edge of affected.edges) {
        const specs = measurements(edge, matrix);
        if (!specs) return reject("number", edge.id);
        for (const spec of specs) {
          constraints.push({ spec, edgeId: edge.id });
          if (edge.id !== undefined) equationEdges.set(equations.length, edge.id);
          equations.push(
            row(
              spec.terms.map(([anchor, weight]) => [effective(anchor.node), weight]),
              spec.axis,
              spec.target - measure(spec),
            ),
          );
        }
      }
      const invalid = equations.findIndex(({ target }) => !Number.isFinite(target));
      if (invalid >= 0) return reject("number", equationEdges.get(invalid));
      const system = translationEquations(size, tolerance);
      let conflicting: number | undefined;
      const solved = system.add(equations, cache, (rejected) => {
        conflicting = rejected;
      });
      if (!solved) return reject("conflict", equationEdges.get(conflicting ?? -1));

      // Prefer unchanged child-local positions wherever feasible. For an
      // attachment-only edit retain its stable rule for otherwise free roots.
      const mixed = affected.edges.some(({ kind }) => kind !== "attachment");
      const unchanged = new Set<N>();
      for (const scope of scopes) {
        const ancestor = inherited.get(scope) ?? null;
        if (ancestor && system.add(pair(scope, ancestor, zero))) unchanged.add(scope);
      }
      if (!mixed) {
        for (const scope of scopes) {
          if (!inherited.get(scope) && system.add(pair(scope, null, zero))) unchanged.add(scope);
        }
      }
      const solution = system.minimum();
      const planned = new Map<N, SolvePose>();
      for (const scope of scopes) {
        const current = staged.get(scope)!;
        const index = indices.get(scope)!;
        const correction = unchanged.has(scope)
          ? zero
          : { x: solution[index]!, y: solution[index + 1]! };
        const local =
          correction.x === 0 && correction.y === 0
            ? zero
            : inverseDelta(matrix(scope.parent!), correction);
        if (!local) return reject("number");
        const position = add(current, local);
        if (!finite(position)) return reject("number");
        planned.set(scope, { ...current, ...position });
      }
      for (const node of reflow?.overrides.keys() ?? []) planned.set(node, staged.get(node)!);
      // Recompute with the actual parent-local writes, not only solved potentials.
      const pinned = [...(driver ? [driver.scope] : []), ...(reflow?.frames ?? [])].map(
        (scope) => ({ scope, before: matrix(scope) }),
      );
      const stationary = creation?.references.map((anchor) => ({
        anchor,
        expected: point(anchor),
      }));
      staged.clear();
      for (const [node, value] of planned) staged.set(node, value);
      matrices.clear();
      if (stationary?.some(({ anchor, expected }) => !equal(expected, point(anchor))))
        return reject("number");
      for (const { scope, before } of pinned) {
        const actual = matrix(scope);
        if (!equal({ x: before.tx, y: before.ty }, { x: actual.tx, y: actual.ty })) {
          return reject("number");
        }
      }
      if (collective) {
        for (const [scope, desired] of collective) {
          if (!sameAffine(matrix(scope), desired)) return reject("number");
        }
      }
      // Post-solve writes only translate nodes, so the staged linear basis of
      // every frame is still the basis used by these measurements.
      const residual = constraints.find(
        ({ spec }) => !(Math.abs(measure(spec) - spec.target) <= tolerance),
      );
      if (residual) return reject("number", residual.edgeId);
      return planned;
    }
  }

  private commit(planned: ReadonlyMap<N, SolvePose>) {
    for (const [node, value] of planned) this.applyPose(node, value);
  }
}
