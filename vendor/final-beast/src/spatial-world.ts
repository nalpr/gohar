import { Data, Effect, Exit, Scope } from "effect";
import { Container, Matrix, type PointData } from "pixi.js";
import type { WorldRejected } from "./world-document";
import type { ProjectedGrab } from "./spatial-tool";
import {
  Attachments,
  within,
  type AlignmentAxis,
  type Anchor,
  AttachmentRejected,
  type Arrangement,
  type Distribution,
  type DistributionSpacing,
  type DriverEdit,
} from "./attachment";
import {
  PathRejected,
  type PathGeometry,
  type PathMetric,
  type PathPoint,
  type PathSpec,
} from "./path-geometry";
import {
  Paths,
  type Junction,
  type LivePath,
  type LivePathAnchor,
  type PathControl,
  type PathEdit,
  type PathPlacement,
} from "./paths";

export class AuthoredCaptureRejected extends Data.TaggedError("AuthoredCaptureRejected")<{
  readonly reason: "identity" | "duplicate";
}> {}

export type AuthoredPose = Readonly<{
  position: PointData;
  rotation: number;
  scale: PointData;
  skew: PointData;
  pivot: PointData;
  origin: PointData;
}>;
export type AuthoredNode = Readonly<{
  id: string;
  kind: string;
  parent: string | null;
  children: readonly string[];
  local: AuthoredPose;
}>;
export type AuthoredAnchor = Readonly<{ node: string; scope: string; point: PointData }>;
export type AuthoredAxis =
  | Readonly<{ kind: "world"; coordinate: "x" | "y" }>
  | Readonly<{ kind: "local"; coordinate: "x" | "y"; frame: string }>;
export type AuthoredSpacing =
  | Readonly<{ kind: "equal" }>
  | Readonly<{ kind: "fixed"; gaps: number | readonly number[] }>;
export type AuthoredEdge =
  | Readonly<{ kind: "attachment"; a: AuthoredAnchor; b: AuthoredAnchor }>
  | Readonly<{ kind: "alignment"; a: AuthoredAnchor; b: AuthoredAnchor; axis: AuthoredAxis }>
  | Readonly<{
      kind: "distribution";
      anchors: readonly AuthoredAnchor[];
      axis: AuthoredAxis;
      spacing: AuthoredSpacing;
    }>;
export type AuthoredPath = Readonly<{
  frame: string;
  spec: PathSpec;
  endpoints: Readonly<{ start?: string; end?: string }>;
  anchors: readonly Readonly<{ node: string; placement: PathPlacement }>[];
  junctions: readonly Readonly<{ node: string; frame: string; position: PathPoint }>[];
}>;
export type AuthoredCapture = Readonly<{
  schemaVersion: 1;
  nodes: readonly AuthoredNode[];
  edges: readonly AuthoredEdge[];
  paths: readonly AuthoredPath[];
}>;

export class CompositionRejected extends Data.TaggedError("CompositionRejected")<{
  readonly reason:
    | "parent"
    | "mounted"
    | "member"
    | "foreign"
    | "derived"
    | "cycle"
    | "domain"
    | "transform"
    | "relationship";
}> {}

type Ownership = {
  readonly scope: Scope.Closeable;
  readonly token: object;
  readonly release: Effect.Effect<void>;
};
type Pose = Readonly<{
  x: number;
  y: number;
  rotation: number;
  sx: number;
  sy: number;
  kx: number;
  ky: number;
}>;

/** Only the World session owns these nodes; the public geometry is still native Pixi. */
export class SpatialWorld {
  private readonly attachments: Attachments;
  private readonly paths: Paths;
  private readonly owned = new Map<Container, Ownership>();
  private readonly boundaries = new Set<Container>();
  private readonly anchors = new Map<number, { anchor: Anchor; hit: Container }>();
  private readonly projectedGrabs = new Map<
    number,
    {
      hit: Container;
      begin: () => ProjectedGrab;
      edit?: (edit: DriverEdit) => WorldRejected | undefined;
    }
  >();
  private nextAnchor = 0;

  constructor(
    readonly root: Container,
    private readonly visuals: Scope.Scope,
  ) {
    let paths: Paths | undefined;
    this.attachments = new Attachments(root, (node) => paths?.isDerived(node) ?? false);
    paths = new Paths(this.attachments);
    this.paths = paths;
  }

  mount<T extends Container>(
    make: () => T,
    parent: Container = this.root,
    release: Effect.Effect<void> = Effect.void,
  ) {
    return Effect.gen({ self: this }, function* () {
      if (parent.destroyed || !within(parent, this.root)) {
        return yield* new CompositionRejected({ reason: "parent" });
      }
      const node = make();
      if (node.parent || node.destroyed || node === parent) {
        return yield* new CompositionRejected({ reason: "mounted" });
      }
      const scope = yield* Scope.fork(this.ownerScope(parent));
      const token = {};
      yield* Scope.addFinalizer(
        scope,
        Effect.suspend(() => {
          // Reparenting re-homes the lifetime. The old scope's finalizer must
          // not destroy a node that now belongs to another stable owner.
          if (this.owned.get(node)?.token !== token) return Effect.void;
          return Effect.sync(() => this.destroy(node)).pipe(Effect.ensuring(release));
        }),
      );
      this.owned.set(node, { scope, token, release });
      parent.addChild(node);
      return node;
    }).pipe(Effect.uninterruptible);
  }

  remove(node: Container) {
    const ownership = this.owned.get(node);
    if (ownership) return Scope.close(ownership.scope, Exit.void);
    return Effect.gen({ self: this }, function* () {
      if (node.destroyed || node === this.root || !within(node, this.root)) return;
      // Close descendant lifetimes before destroying the unowned subtree.
      const children = [...this.owned].filter(([child]) => within(child, node));
      for (const [, ownership] of children) yield* Scope.close(ownership.scope, Exit.void);
      this.destroy(node);
    }).pipe(Effect.uninterruptible);
  }

  /** Register a semantic World root. Structural operands may not cross it. */
  registerBoundary(root: Container): void {
    if (root === this.root || root.destroyed || !within(root, this.root)) {
      throw new Error("A spatial boundary must be a live descendant of the World root");
    }
    this.boundaries.add(root);
  }

  private domainOf(node: Container): Container | undefined {
    if (node.destroyed || !within(node, this.root)) return;
    for (
      let current: Container | null = node;
      current && current !== this.root;
      current = current.parent
    ) {
      if (this.boundaries.has(current)) return current;
    }
    return this.root;
  }

  private sameDomain(nodes: readonly (Container | undefined)[]): boolean {
    let domain: Container | undefined;
    for (const node of nodes) {
      if (!node) return false;
      const next = this.domainOf(node);
      if (!next) return false;
      if (domain === undefined) domain = next;
      else if (domain !== next) return false;
    }
    return domain !== undefined;
  }

  private compatible(anchors: readonly Anchor[], ...frames: (Container | undefined)[]): boolean {
    return this.sameDomain([
      ...anchors.flatMap((anchor) => [anchor.node, anchor.scope]),
      ...frames.filter((frame): frame is Container => frame !== undefined),
    ]);
  }

  private ownerScope(parent: Container): Scope.Scope {
    let owner = parent;
    while (owner !== this.root && !this.owned.has(owner) && owner.parent) owner = owner.parent;
    return this.owned.get(owner)?.scope ?? this.visuals;
  }

  private rehome(node: Container, parent: Container) {
    const ownership = this.owned.get(node);
    if (!ownership) return Effect.void;
    const owner = this.ownerScope(parent);
    if (owner === ownership.scope) return Effect.void;
    return Effect.gen({ self: this }, function* () {
      const scope = yield* Scope.fork(owner);
      const token = {};
      yield* Scope.addFinalizer(
        scope,
        Effect.suspend(() => {
          if (this.owned.get(node)?.token !== token) return Effect.void;
          return Effect.sync(() => this.destroy(node)).pipe(Effect.ensuring(ownership.release));
        }),
      );
      this.owned.set(node, { scope, token, release: ownership.release });
    }).pipe(Effect.uninterruptible);
  }

  private destroy(node: Container) {
    this.paths.forget(node);
    this.attachments.forget(node);
    for (const [id, binding] of this.anchors) {
      if (
        [binding.anchor.node, binding.anchor.scope, binding.hit].some((target) =>
          within(target, node),
        )
      ) {
        this.anchors.delete(id);
      }
    }
    this.owned.delete(node);
    for (const [id, { hit }] of this.projectedGrabs)
      if (within(hit, node)) this.projectedGrabs.delete(id);
    node.destroy({ children: true });
  }

  /**
   * Put members under one neutral container without changing their World pose.
   * Parentage, attachment scopes and path frames are preflighted; a rejected
   * grouping writes nothing. Authored identity stays with the caller.
   */
  group(
    members: readonly Container[],
    options: Readonly<{ parent?: Container; label?: string }> = {},
  ): Effect.Effect<Container, CompositionRejected> {
    return Effect.gen({ self: this }, function* () {
      const unique = [...new Set(members)];
      if (unique.length === 0) return yield* new CompositionRejected({ reason: "member" });
      const parent = options.parent ?? unique[0]?.parent ?? undefined;
      const proposed = new Map(unique.map((member) => [member, parent ?? null]));
      const issue = this.preflight(unique, parent, proposed, new Set());
      if (issue) return yield* new CompositionRejected({ reason: issue });
      const staged = new Map<Container, Pose>();
      for (const member of unique) {
        const pose = this.stagedPose(member, parent!);
        if (!pose) return yield* new CompositionRejected({ reason: "transform" });
        staged.set(member, pose);
      }
      const group = new Container({ label: options.label ?? "Group" });
      parent!.addChild(group);
      for (const member of unique) {
        member.parent?.removeChild(member);
        group.addChild(member);
        this.applyPose(member, staged.get(member)!);
      }
      for (const member of unique) yield* this.rehomeSubtree(member, group);
      return group;
    }).pipe(Effect.uninterruptible);
  }

  /** Move one container while preserving its World pose and its links. */
  reparent(node: Container, parent: Container): Effect.Effect<void, CompositionRejected> {
    return Effect.gen({ self: this }, function* () {
      const proposed = new Map<Container, Container | null>([[node, parent]]);
      const issue = this.preflight([node], parent, proposed, new Set());
      if (issue) return yield* new CompositionRejected({ reason: issue });
      const pose = this.stagedPose(node, parent);
      if (!pose) return yield* new CompositionRejected({ reason: "transform" });
      if (node.parent === parent) return;
      node.parent?.removeChild(node);
      parent.addChild(node);
      this.applyPose(node, pose);
      yield* this.rehomeSubtree(node, parent);
    }).pipe(Effect.uninterruptible);
  }

  /** Lift one direct member out of a group without changing its World pose. */
  extract(
    group: Container,
    member: Container,
    parent: Container | null | undefined = group.parent,
  ): Effect.Effect<void, CompositionRejected> {
    return Effect.gen({ self: this }, function* () {
      if (member.parent !== group) {
        return yield* new CompositionRejected({ reason: "member" });
      }
      if (!parent) return yield* new CompositionRejected({ reason: "parent" });
      yield* this.reparent(member, parent);
    }).pipe(Effect.uninterruptible);
  }

  /**
   * Dissolve a group, returning its children to a parent at their exact World
   * poses. A group that still owns a path frame or a link scope is rejected.
   */
  separate(
    group: Container,
    parent: Container | null | undefined = group.parent,
  ): Effect.Effect<void, CompositionRejected> {
    return Effect.gen({ self: this }, function* () {
      if (
        !parent ||
        group === this.root ||
        group.destroyed ||
        !within(group, this.root) ||
        this.paths.isDerived(group)
      ) {
        return yield* new CompositionRejected({ reason: "parent" });
      }
      if (this.boundaries.has(group)) {
        return yield* new CompositionRejected({ reason: "domain" });
      }
      const children = group.children.filter(
        (child): child is Container => child instanceof Container,
      );
      if (!this.paths.allowsRemoval(group)) {
        return yield* new CompositionRejected({ reason: "relationship" });
      }
      const proposed = new Map<Container, Container | null>(
        children.map((child) => [child, parent]),
      );
      const removed = new Set([group]);
      const issue = this.preflight(children, parent, proposed, removed);
      if (issue) return yield* new CompositionRejected({ reason: issue });
      const staged = new Map<Container, Pose>();
      for (const child of children) {
        const pose = this.stagedPose(child, parent);
        if (!pose) return yield* new CompositionRejected({ reason: "transform" });
        staged.set(child, pose);
      }
      for (const child of children) {
        group.removeChild(child);
        parent.addChild(child);
        this.applyPose(child, staged.get(child)!);
      }
      for (const child of children) yield* this.rehomeSubtree(child, parent);
      const ownership = this.owned.get(group);
      if (ownership) {
        yield* Scope.close(ownership.scope, Exit.void);
      } else {
        group.removeFromParent();
        this.destroy(group);
      }
    }).pipe(Effect.uninterruptible);
  }

  private preflight(
    members: readonly Container[],
    parent: Container | undefined,
    proposed: ReadonlyMap<Container, Container | null>,
    removed: ReadonlySet<Container>,
  ): CompositionRejected["reason"] | undefined {
    if (
      !parent ||
      parent.destroyed ||
      removed.has(parent) ||
      !within(parent, this.root) ||
      this.paths.isDerived(parent)
    ) {
      return "parent";
    }
    const seen = new Set<Container>();
    for (const member of members) {
      if (
        seen.has(member) ||
        member === this.root ||
        member.destroyed ||
        !within(member, this.root)
      ) {
        return member.destroyed || !within(member, this.root) ? "foreign" : "member";
      }
      seen.add(member);
      if (this.boundaries.has(member) || this.domainOf(member) !== this.domainOf(parent))
        return "domain";
      for (const boundary of this.boundaries) {
        if (boundary !== member && within(boundary, member)) return "domain";
      }
      // A member may not contain the destination, nor contain another member.
      if (member === parent || within(parent, member)) return "cycle";
      if (this.paths.isDerived(member)) return "derived";
      if (!this.usable(member)) return "transform";
      for (const other of members) {
        if (other !== member && within(other, member)) return "member";
      }
    }
    const issue = this.attachments.checkHierarchy((node) => proposed.get(node), removed);
    if (issue) return "relationship";
    return;
  }

  private usable(node: Container): boolean {
    return (
      !node.destroyed &&
      [node.x, node.y, node.rotation, node.scale.x, node.scale.y].every(Number.isFinite) &&
      node.scale.x !== 0 &&
      node.scale.y !== 0 &&
      node.pivot.x === 0 &&
      node.pivot.y === 0 &&
      node.origin.x === 0 &&
      node.origin.y === 0
    );
  }

  private worldMatrix(node: Container): Matrix {
    const chain: Container[] = [];
    for (let current: Container | null = node; current && current !== this.root;) {
      chain.unshift(current);
      current = current.parent;
    }
    const matrix = new Matrix();
    for (const current of chain) {
      current.updateLocalTransform();
      matrix.append(current.localTransform);
    }
    return matrix;
  }

  private invertible(matrix: Matrix): boolean {
    const norm = Math.max(
      Math.abs(matrix.a),
      Math.abs(matrix.b),
      Math.abs(matrix.c),
      Math.abs(matrix.d),
    );
    if (!(norm > 0) || !Number.isFinite(norm)) return false;
    const determinant =
      (matrix.a / norm) * (matrix.d / norm) - (matrix.b / norm) * (matrix.c / norm);
    return Math.abs(determinant) > 1e-12;
  }

  private matrixClose(left: Matrix, right: Matrix): boolean {
    return (["a", "b", "c", "d", "tx", "ty"] as const).every(
      (key) => Math.abs(left[key] - right[key]) <= 1e-9,
    );
  }

  private stagedPose(node: Container, parent: Container): Pose | undefined {
    if (!this.usable(node) || !this.usable(parent)) return;
    const nodeWorld = this.worldMatrix(node);
    const parentWorld = this.worldMatrix(parent);
    if (!this.invertible(parentWorld) || !this.invertible(nodeWorld)) return;
    const local = parentWorld.clone().invert().append(nodeWorld);
    const probe = {
      position: { x: 0, y: 0 },
      scale: { x: 1, y: 1 },
      pivot: { x: 0, y: 0 },
      skew: { x: 0, y: 0 },
      rotation: 0,
    };
    const result = local.decompose(probe);
    if (
      [
        result.position.x,
        result.position.y,
        result.rotation,
        result.scale.x,
        result.scale.y,
        result.skew.x,
        result.skew.y,
      ].every(Number.isFinite) === false ||
      result.scale.x === 0 ||
      result.scale.y === 0
    ) {
      return;
    }
    const pose = {
      x: result.position.x,
      y: result.position.y,
      rotation: result.rotation,
      sx: result.scale.x,
      sy: result.scale.y,
      kx: result.skew.x,
      ky: result.skew.y,
    };
    const scratch = new Container();
    this.applyPose(scratch, pose);
    scratch.updateLocalTransform();
    const exact = this.matrixClose(scratch.localTransform, local);
    scratch.destroy();
    return exact ? pose : undefined;
  }

  private applyPose(node: Container, pose: Pose) {
    node.position.set(pose.x, pose.y);
    node.rotation = pose.rotation;
    node.scale.set(pose.sx, pose.sy);
    node.skew.set(pose.kx, pose.ky);
  }

  private rehomeSubtree(node: Container, parent: Container) {
    const descendants = [...this.owned.keys()].filter(
      (candidate) => candidate !== node && within(candidate, node),
    );
    const depth = (candidate: Container): number => {
      let level = 0;
      for (let next = candidate.parent; next && next !== this.root; next = next.parent) level++;
      return level;
    };
    descendants.sort((a, b) => depth(a) - depth(b));
    return Effect.gen({ self: this }, function* () {
      // The moved root takes the destination owner. Its descendants stay
      // owned by the nearest moved ancestor, so removing that subtree closes
      // their scopes with it instead of deferring release to the destination.
      yield* this.rehome(node, parent);
      for (const candidate of descendants) {
        if (candidate.parent) yield* this.rehome(candidate, candidate.parent);
      }
    }).pipe(Effect.uninterruptible);
  }

  attach(moving: Anchor, reference: Anchor): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() =>
      this.compatible([moving, reference])
        ? (this.attachments.attach(moving, reference) ?? Effect.void)
        : Effect.fail(new AttachmentRejected({ reason: "scope" })),
    );
  }

  alignOnce(
    moving: Anchor,
    reference: Anchor,
    axis: AlignmentAxis,
  ): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() =>
      this.compatible([moving, reference], axis.kind === "local" ? axis.frame : undefined)
        ? (this.attachments.alignOnce(moving, reference, axis) ?? Effect.void)
        : Effect.fail(new AttachmentRejected({ reason: "scope" })),
    );
  }

  linkAlignment(
    moving: Anchor,
    reference: Anchor,
    axis: AlignmentAxis,
  ): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() =>
      this.compatible([moving, reference], axis.kind === "local" ? axis.frame : undefined)
        ? (this.attachments.linkAlignment(moving, reference, axis) ?? Effect.void)
        : Effect.fail(new AttachmentRejected({ reason: "scope" })),
    );
  }

  snapshotEdges() {
    return this.attachments.snapshotEdges();
  }

  restoreEdges(edges: ReturnType<Attachments["snapshotEdges"]>): void {
    this.attachments.restoreEdges(edges);
  }

  checkGroup(
    members: readonly Container[],
    parent: Container,
  ): CompositionRejected["reason"] | undefined {
    const unique = [...new Set(members)];
    if (!unique.length) return "member";
    return this.preflight(
      unique,
      parent,
      new Map(unique.map((member) => [member, parent])),
      new Set(),
    );
  }

  arrange(spec: Arrangement): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() => {
      const frames = [
        spec.distribution.axis.kind === "local" ? spec.distribution.axis.frame : undefined,
        ...spec.alignments.map(({ axis }) => (axis.kind === "local" ? axis.frame : undefined)),
      ];
      const anchors = [
        ...spec.alignments.flatMap(({ a, b }) => [a, b]),
        ...spec.distribution.anchors,
        ...spec.references,
      ];
      if (!this.compatible(anchors, ...frames)) {
        return Effect.fail(new AttachmentRejected({ reason: "scope" }));
      }
      return this.attachments.arrange(spec) ?? Effect.void;
    });
  }

  distributeOnce(spec: Distribution): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() =>
      this.compatible(spec.anchors, spec.axis.kind === "local" ? spec.axis.frame : undefined)
        ? (this.attachments.distributeOnce(spec) ?? Effect.void)
        : Effect.fail(new AttachmentRejected({ reason: "scope" })),
    );
  }

  linkDistribution(spec: Distribution): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() =>
      this.compatible(spec.anchors, spec.axis.kind === "local" ? spec.axis.frame : undefined)
        ? (this.attachments.linkDistribution(spec) ?? Effect.void)
        : Effect.fail(new AttachmentRejected({ reason: "scope" })),
    );
  }

  transform(scope: Container, edit: DriverEdit): Effect.Effect<void, AttachmentRejected> {
    return Effect.suspend(() => {
      if (this.paths.isDerived(scope)) {
        return Effect.fail(new AttachmentRejected({ reason: "scope" }));
      }
      return this.attachments.transform(scope, edit) ?? Effect.void;
    });
  }

  point(anchor: Anchor): PointData {
    return this.attachments.point(anchor);
  }

  junction(frame: Container, position: Readonly<PointData>): Effect.Effect<Junction, PathRejected> {
    return Effect.suspend(() => {
      const result = this.paths.junction(frame, position);
      return result instanceof PathRejected ? Effect.fail(result) : Effect.succeed(result);
    });
  }

  path(
    frame: Container,
    spec: PathSpec,
    endpoints: Readonly<{ start?: Junction; end?: Junction }> = {},
  ): Effect.Effect<LivePath, PathRejected> {
    return Effect.suspend(() => {
      const result = this.paths.create(frame, spec, endpoints);
      return result instanceof PathRejected ? Effect.fail(result) : Effect.succeed(result);
    });
  }

  pathAnchor(
    path: LivePath,
    placement: PathPlacement,
  ): Effect.Effect<LivePathAnchor, PathRejected> {
    return Effect.suspend(() => {
      const result = this.paths.anchor(path, placement);
      return result instanceof PathRejected ? Effect.fail(result) : Effect.succeed(result);
    });
  }

  pathControl(path: LivePath, slot: PathControl): Effect.Effect<Container, PathRejected> {
    return Effect.suspend(() => {
      const result = this.paths.control(path, slot);
      return result instanceof PathRejected ? Effect.fail(result) : Effect.succeed(result);
    });
  }

  pathGeometry(path: LivePath): PathGeometry | undefined {
    return this.paths.geometry(path);
  }

  /**
   * Read-only authored inventory keyed by caller-owned IDs. It captures local
   * transforms, persistent relations and path placements, but no Pixi handles,
   * derived samples, Lenses, ticks or presentation state.
   */
  captureAuthored(
    idOf: (node: Container) => string | undefined,
    kindOf: (node: Container) => string | undefined = (node) =>
      idOf(node) ? "container" : undefined,
  ): AuthoredCapture | AuthoredCaptureRejected {
    const missing = new Set<Container>();
    const seen = new Map<string, Container>();
    const duplicate = new Set<string>();
    const id = (node: Container): string => {
      const value = idOf(node);
      if (!value) {
        missing.add(node);
        return "";
      }
      const previous = seen.get(value);
      if (previous && previous !== node) duplicate.add(value);
      else seen.set(value, node);
      return value;
    };
    const pose = (node: Container): AuthoredPose => ({
      position: { x: node.x, y: node.y },
      rotation: node.rotation,
      scale: { x: node.scale.x, y: node.scale.y },
      skew: { x: node.skew.x, y: node.skew.y },
      pivot: { x: node.pivot.x, y: node.pivot.y },
      origin: { x: node.origin.x, y: node.origin.y },
    });
    const nodes: AuthoredNode[] = [];
    const visit = (node: Container, parent: string | null) => {
      if (this.paths.isDerived(node)) return;
      const kind = kindOf(node);
      if (!kind) {
        for (const child of node.children) {
          if (child instanceof Container) visit(child, parent);
        }
        return;
      }
      const own = id(node);
      const entry = { id: own, kind, parent, children: [] as string[], local: pose(node) };
      nodes.push(entry);
      for (const child of node.children) {
        if (!(child instanceof Container)) continue;
        const childKind = kindOf(child);
        if (childKind) {
          const childId = id(child);
          if (childId) entry.children.push(childId);
          visit(child, own);
        } else {
          visit(child, own);
        }
      }
    };
    for (const child of this.root.children) {
      if (child instanceof Container) visit(child, null);
    }
    const anchor = (source: Anchor): AuthoredAnchor => ({
      node: id(source.node),
      scope: id(source.scope),
      point: { ...source.point },
    });
    const axis = (value: AlignmentAxis): AuthoredAxis =>
      value.kind === "local"
        ? { kind: "local", coordinate: value.coordinate, frame: id(value.frame) }
        : { kind: "world", coordinate: value.coordinate };
    const spacing = (value: DistributionSpacing): AuthoredSpacing =>
      value.kind === "equal"
        ? { kind: "equal" }
        : { kind: "fixed", gaps: typeof value.gaps === "number" ? value.gaps : [...value.gaps] };
    const edges: AuthoredEdge[] = this.attachments.describe().map((edge): AuthoredEdge => {
      if (edge.kind === "attachment") {
        return { kind: "attachment", a: anchor(edge.a), b: anchor(edge.b) };
      }
      if (edge.kind === "alignment") {
        return {
          kind: "alignment",
          a: anchor(edge.a),
          b: anchor(edge.b),
          axis: axis(edge.axis),
        };
      }
      return {
        kind: "distribution",
        anchors: edge.anchors.map(anchor),
        axis: axis(edge.axis),
        spacing: spacing(edge.spacing),
      };
    });
    const paths: AuthoredPath[] = this.paths.describe().map((path): AuthoredPath => ({
      frame: id(path.frame),
      spec: path.spec,
      endpoints: {
        ...(path.endpoints.start ? { start: id(path.endpoints.start.node) } : {}),
        ...(path.endpoints.end ? { end: id(path.endpoints.end.node) } : {}),
      },
      anchors: path.anchors.map((entry) => ({
        node: id(entry.node),
        placement: { at: { ...entry.placement.at }, policy: entry.placement.policy },
      })),
      junctions: path.junctions.map((entry) => ({
        node: id(entry.junction.node),
        frame: id(entry.frame),
        position: { ...entry.position },
      })),
    }));
    if (missing.size) return new AuthoredCaptureRejected({ reason: "identity" });
    if (duplicate.size) return new AuthoredCaptureRejected({ reason: "duplicate" });
    return { schemaVersion: 1, nodes, edges, paths };
  }

  measurePath(path: LivePath, space: "local" | "world"): Effect.Effect<PathMetric, PathRejected> {
    return Effect.suspend(() => {
      const result = this.paths.measure(path, space);
      return result instanceof PathRejected ? Effect.fail(result) : Effect.succeed(result);
    });
  }

  editPaths(edits: readonly PathEdit[]): Effect.Effect<void, PathRejected | AttachmentRejected> {
    return Effect.suspend(() => {
      const failure = this.paths.edit(edits);
      return failure ? Effect.fail(failure) : Effect.void;
    });
  }

  begin(scope: Container) {
    return this.paths.begin(scope) ?? this.attachments.begin(scope);
  }

  bindGrab(anchor: Anchor, hit: Container = anchor.node): number {
    const id = ++this.nextAnchor;
    this.anchors.set(id, { anchor, hit });
    hit.eventMode = "static";
    hit.cursor = "grab";
    return id;
  }

  hit(node: Container | null): number | undefined {
    for (let current = node; current && current !== this.root; current = current.parent) {
      for (const [id, binding] of this.projectedGrabs) {
        if (binding.hit === current) return id;
      }
      for (const [id, binding] of this.anchors) {
        if (binding.hit === current) return id;
      }
    }
  }

  anchor(id: number): Anchor | undefined {
    return this.anchors.get(id)?.anchor;
  }

  bindProjectedGrab(
    hit: Container,
    begin: () => ProjectedGrab,
    edit?: (edit: DriverEdit) => WorldRejected | undefined,
  ) {
    const id = ++this.nextAnchor;
    hit.eventMode = "static";
    hit.cursor = "grab";
    this.projectedGrabs.set(id, { hit, begin, edit });
    return () => this.projectedGrabs.delete(id);
  }

  beginGrab(id: number) {
    const projected = this.projectedGrabs.get(id);
    if (projected) return projected.begin();
    const anchor = this.anchor(id);
    return anchor && this.begin(anchor.scope);
  }

  editGrab(id: number, edit: DriverEdit): Effect.Effect<void, AttachmentRejected | WorldRejected> {
    return Effect.suspend((): Effect.Effect<void, AttachmentRejected | WorldRejected> => {
      const projected = this.projectedGrabs.get(id);
      if (projected) {
        const error = projected.edit?.(edit);
        return error ? Effect.fail(error) : Effect.void;
      }
      const native = this.anchor(id);
      return native ? this.transform(native.scope, edit) : Effect.void;
    });
  }
}
