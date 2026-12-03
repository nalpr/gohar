import {
  anchorsOf,
  AttachmentRejected,
  Constraints,
  DriverEditSchema,
  localFrame,
  mapEdge,
  relationshipTargets,
  within,
  type AnchorOf,
  type AxisOf,
  type DerivedPose,
  type EdgeOf,
} from "./constraints";
import { CollectiveEditSchema, collectiveDisplacement } from "./collective-intent";
import {
  ArrangementSchema,
  SpatialNode,
  SpatialPath,
  structuralEdits,
  type StructuralEdit,
} from "./construction-records";
import { AreaPolicySchema } from "./areas";
import { makePath, PathRejected } from "./path-geometry";
import {
  compilePathRun,
  PathRunDefinitionSchema,
  PathRunInstanceSchema,
  runKey,
  sameDefinition,
  sameShape,
  sameTopology,
  type PathRunDefinition,
  type PathRunInstance,
} from "./path-run";
import {
  checkReusableReferences,
  isDetachedMember,
  isReusableMemberId,
  prepareReusableEdit,
  raiseMemberFloors,
  resetPlacement,
  restoreReusables,
  retainSolvedPlacements,
  ReusableCommand,
  reusableFailure,
  ReusableRejected,
  validateReusableWorld,
} from "./reusable-construction";
import { Schema } from "effect";
import {
  NodeId,
  nodeId,
  RelationshipId,
  reusableRootNode,
  type InstanceId,
  type WorldPermission as Permission,
} from "./contracts";
import {
  appendAffine,
  applyAffine,
  decomposeAffine,
  invertAffine,
  PointSchema,
  transformAt,
  type Affine,
  type LocalTransform,
  type Point,
} from "./spatial-affine";
import {
  decodeWorld,
  WorldEntranceSchema,
  WorldRejected,
  type WorldDocument,
  type WorldEntrance,
  type WorldNode,
  type WorldPath,
  type StructuralBlocker,
} from "./world-document";
import { RelationshipParticipants, type ParticipantStatus } from "./relationship-participants";
import { NamedSelectionSchema, SelectionId } from "./selection";
import { AuthoredAnchorSchema, semanticTargetKey } from "./semantic-query";
import type { SemanticDependency } from "./semantic-query";

export const AuthoringEditSchema = Schema.Union([
  ...structuralEdits,
  Schema.Struct({ kind: Schema.Literal("place"), node: SpatialNode }),
  Schema.Struct({ kind: Schema.Literal("move"), id: NodeId, edit: DriverEditSchema }),
  CollectiveEditSchema,
  Schema.Struct({
    kind: Schema.Literal("group"),
    id: NodeId,
    parent: Schema.NullOr(NodeId),
    members: Schema.Array(NodeId),
  }),
  Schema.Struct({ kind: Schema.Literal("reparent"), id: NodeId, parent: Schema.NullOr(NodeId) }),
  Schema.Struct({ kind: Schema.Literal("separate"), id: NodeId }),
  Schema.Struct({ kind: Schema.Literal("arrange"), spec: ArrangementSchema }),
  Schema.Struct({ kind: Schema.Literal("path"), path: SpatialPath }),
  Schema.Struct({ kind: Schema.Literal("line-end"), frame: NodeId, end: PointSchema }),
  Schema.Struct({
    kind: Schema.Literal("path-run"),
    definition: PathRunDefinitionSchema,
    instance: PathRunInstanceSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("reusable"), command: ReusableCommand }),
  Schema.Struct({ kind: Schema.Literal("area-policy"), policy: AreaPolicySchema }),
  Schema.Struct({ kind: Schema.Literal("entrance"), entrance: WorldEntranceSchema }),
  Schema.Struct({ kind: Schema.Literal("put-anchor"), anchor: AuthoredAnchorSchema }),
  Schema.Struct({ kind: Schema.Literal("delete-anchor"), id: AuthoredAnchorSchema.fields.id }),
  Schema.Struct({ kind: Schema.Literal("put-selection"), selection: NamedSelectionSchema }),
  Schema.Struct({ kind: Schema.Literal("delete-selection"), id: SelectionId }),
  Schema.Struct({ kind: Schema.Literal("bind-participants"), binding: RelationshipParticipants }),
  Schema.Struct({ kind: Schema.Literal("unbind-participants"), id: RelationshipId }),
]);
export type AuthoringEdit = typeof AuthoringEditSchema.Type;
export type OrdinaryEdit = Exclude<AuthoringEdit, { kind: "reusable" }>;
export type ConstructionEdit =
  | OrdinaryEdit
  | Readonly<{ kind: "reusable"; command: unknown; grant: readonly string[] }>;

export type Construction = Readonly<{
  document: WorldDocument;
  poses: readonly Readonly<{ id: NodeId; matrix: Affine }>[];
  participantStatus?: readonly ParticipantStatus[];
  lineage?: object;
  generation?: (target: SemanticDependency) => number | undefined;
}>;

export type EditFootprint = Readonly<{
  automatic?: "relationship-participants" | "selection-invalidation";
  invalidatedReferences?: readonly string[];
  direct: readonly NodeId[];
  changed: readonly NodeId[];
  world: readonly Permission[];
  instances: readonly InstanceId[];
  owned: readonly NodeId[];
}>;
type AuthorizeEdit = (effect: EditFootprint) => void;
const decodeReusable = Schema.decodeUnknownResult(ReusableCommand);
const sameRecord = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** Live-lineage allocation floors. Poses and ordinary records are untouched. */
export type AllocationFloors = Readonly<{
  relation?: number;
  members?: ReadonlyMap<string, number>;
}>;

type FootprintNode = {
  readonly parent: string | null;
  readonly record: string;
  readonly world: Affine;
};
const relationPrefix = "@relation/";

const sameAffine = (a: Affine, b: Affine) =>
  a.a === b.a && a.b === b.b && a.c === b.c && a.d === b.d && a.tx === b.tx && a.ty === b.ty;

type DraftNode = { -readonly [K in keyof LocalTransform]: LocalTransform[K] } & {
  readonly id: string;
  readonly kind: string;
  parent: DraftNode | null;
  readonly uid: number;
  readonly destroyed: false;
};

/** Disposable planning graph. Neither callers nor renderers receive these mutable nodes. */
class Draft {
  private readonly root: DraftNode;
  private readonly constraints: Constraints<DraftNode>;
  private readonly nodes = new Map<string, DraftNode>();
  private readonly derived = new Set<DraftNode>();
  private readonly paths = new Map<string, WorldPath>();
  private readonly definitions = new Map<string, PathRunDefinition>();
  private readonly instances = new Map<string, PathRunInstance>();
  private readonly entrances = new Map<string, WorldEntrance>();
  private readonly anchors = new Map<string, typeof AuthoredAnchorSchema.Type>();
  private readonly selections = new Map<string, typeof NamedSelectionSchema.Type>();
  private readonly participantBindings = new Map<string, RelationshipParticipants>();
  private readonly retired = new Set<string>();
  private readonly retiredAnchors = new Set<string>();
  private readonly retiredSelections = new Set<string>();
  private reusables: Exclude<ReturnType<typeof restoreReusables>, ReusableRejected>;
  private nextUid = 0;
  private nextRelation: number;
  private readonly memberFloors: ReadonlyMap<string, number>;
  private policy: WorldDocument["areaPolicy"];

  constructor(
    private readonly source: WorldDocument,
    verifyRuns: boolean,
    floors?: AllocationFloors,
  ) {
    this.root = this.make("", "root", transformAt(0, 0), null);
    this.policy = source.areaPolicy;
    this.nextRelation = source.nextRelation;
    if (!Number.isSafeInteger(this.nextRelation) || this.nextRelation < 1)
      this.reject("identity", "relationship allocation");
    this.memberFloors = floors?.members ?? new Map();
    const reusables = restoreReusables(source.reusables);
    if (reusables instanceof ReusableRejected) this.rejectReusable(reusables);
    const raised = raiseMemberFloors(reusables.records, this.memberFloors);
    if (raised instanceof ReusableRejected) this.rejectReusable(raised);
    this.reusables =
      raised === reusables.records
        ? reusables
        : (() => {
            const next = restoreReusables(raised);
            if (next instanceof ReusableRejected) this.rejectReusable(next);
            return next;
          })();
    const issue = validateReusableWorld(this.reusables, source);
    if (issue) this.rejectReusable(issue);
    this.constraints = new Constraints(
      this.root,
      (node, next) => {
        node.x = next.x;
        node.y = next.y;
        node.rotation = next.angle;
        node.scale = { x: next.sx, y: next.sy };
        if (next.skew) node.skew = next.skew;
      },
      (node) => this.derived.has(node),
    );
    const ids = new Set<string>();
    for (const node of source.nodes) {
      if (ids.has(node.id)) this.reject("identity", node.id);
      ids.add(node.id);
      this.nodes.set(node.id, this.make(node.id, node.kind, node.pose, null));
    }
    for (const node of source.nodes) this.get(node.id).parent = this.parent(node.parent);
    const reached = new Set([this.root]);
    for (const node of this.nodes.values()) {
      const path = new Set<DraftNode>();
      for (let next: DraftNode | null = node; next && !reached.has(next); next = next.parent) {
        if (path.has(next)) this.reject("hierarchy", node.id);
        path.add(next);
      }
      for (const member of path) reached.add(member);
    }
    const matrices = new Map<DraftNode, Affine>();
    for (const node of this.nodes.values()) this.checkPose(node, matrices);
    for (const path of source.paths) {
      if (this.paths.has(path.frame)) this.reject("identity", path.frame);
      this.path(path);
    }
    const relations = new Set<string>();
    for (const { id } of source.edges) {
      if (relations.has(id)) this.reject("identity", id);
      relations.add(id);
      if (id.startsWith(relationPrefix)) {
        const serial = Number(id.slice(relationPrefix.length));
        if (
          !Number.isSafeInteger(serial) ||
          serial < 1 ||
          serial >= this.nextRelation ||
          id !== relationPrefix + serial
        )
          this.reject("identity", id);
      }
    }
    if (floors?.relation !== undefined) {
      if (!Number.isSafeInteger(floors.relation) || floors.relation < 1)
        this.reject("identity", "relationship allocation");
      this.nextRelation = Math.max(this.nextRelation, floors.relation);
    }
    this.constraints.restoreEdges(
      source.edges.map((edge) => mapEdge(edge, this.anchor, this.axis)),
    );
    this.check(this.constraints.checkRecorded());
    const topologies = new Map<string, WorldPath["spec"]>();
    for (const definition of source.pathRuns?.definitions ?? []) {
      const key = runKey(definition.id, definition.version);
      if (verifyRuns) {
        const existing = topologies.get(definition.id);
        if (
          this.definitions.has(key) ||
          compilePathRun(definition) instanceof PathRejected ||
          (existing && !sameTopology(existing, definition.shape))
        )
          this.reject("path-run", key);
        topologies.set(definition.id, definition.shape);
      }
      this.definitions.set(key, definition);
    }
    const occupied = new Set<string>();
    for (const instance of source.pathRuns?.instances ?? []) {
      if (verifyRuns) {
        if (occupied.has(instance.frame) || this.instances.has(instance.id))
          this.reject("path-run", instance.id);
        occupied.add(instance.frame);
        const definition = this.definitions.get(runKey(instance.definition, instance.resolved));
        const path = this.paths.get(instance.frame);
        const compiled = definition && compilePathRun(definition, instance.extent);
        if (
          !path ||
          !compiled ||
          compiled instanceof PathRejected ||
          !sameShape(compiled, path.spec)
        )
          this.reject("path-run", instance.id);
      }
      this.instances.set(instance.id, instance);
    }
    const areas = new Set<string>();
    for (const { id, shape, intensity } of source.areas) {
      if (
        areas.has(id) ||
        intensity < 0 ||
        intensity > 1 ||
        (shape.kind === "ellipse"
          ? shape.rx <= 0 || shape.ry <= 0
          : shape.width < 0 || shape.height < 0)
      )
        this.reject("area", id);
      areas.add(id);
    }
    for (const entrance of source.entrances) this.entrance(entrance);
    for (const anchor of source.anchors ?? []) {
      if (this.anchors.has(anchor.id)) this.reject("identity", anchor.id);
      this.putAnchor(anchor);
    }
    for (const selection of source.selections ?? []) {
      if (this.selections.has(selection.id)) this.reject("identity", selection.id);
      this.selections.set(selection.id, selection);
    }
    for (const binding of source.relationshipParticipants ?? []) {
      if (this.participantBindings.has(binding.relationship))
        this.reject("identity", binding.relationship);
      this.bindParticipants(binding);
    }
  }

  private putAnchor(anchor: typeof AuthoredAnchorSchema.Type) {
    if (this.retiredAnchors.has(anchor.id)) this.reject("identity", anchor.id);
    const node = this.get(anchor.node);
    const scope = this.get(anchor.scope);
    if (!within(node, scope) || this.derived.has(scope)) this.reject("dependency", anchor.id);
    if ([...this.paths.values()].some(({ anchors }) => anchors.some(({ id }) => id === anchor.id)))
      this.reject("identity", anchor.id);
    this.anchors.set(anchor.id, anchor);
  }

  private bindParticipants(binding: RelationshipParticipants) {
    if (
      this.managed(binding.relationship) ||
      ![...this.constraints.edgeMembership()].some(({ id }) => id === binding.relationship)
    )
      this.reject("relationship", binding.relationship);
    const keys = binding.bindings.map(({ target }) => semanticTargetKey(target));
    if (new Set(keys).size !== keys.length) this.reject("identity", binding.relationship);
    // Vacant roles are permitted. Ordinary revision validates the anchor when it participates.
    this.participantBindings.set(binding.relationship, binding);
  }

  private reject(reason: WorldRejected["reason"], detail?: string): never {
    throw new WorldRejected({ world: this.source.id, reason, detail });
  }

  private rejectReusable(
    issue: ReusableRejected,
    reason: WorldRejected["reason"] = "reusable",
    relationship?: AttachmentRejected,
  ): never {
    throw new WorldRejected({
      world: this.source.id,
      reason,
      detail: issue.ids.join(" / "),
      reusable: issue,
      relationship,
    });
  }

  private blocked(
    id: string,
    blockers: readonly StructuralBlocker[],
    reason: "dependency" | "hierarchy" | "authority" = "dependency",
  ): never {
    throw new WorldRejected({ world: this.source.id, reason, detail: id, blockers });
  }

  private readonly allocateRelation = () => {
    if (this.nextRelation >= Number.MAX_SAFE_INTEGER)
      this.reject("identity", "relationship allocation");
    return relationPrefix + this.nextRelation++;
  };

  private managed(id: string) {
    return (
      this.reusables.hasRoot(id) ||
      (isReusableMemberId(id) && !isDetachedMember(this.reusables.records, id))
    );
  }

  private unmanaged(...ids: (string | null)[]) {
    const blocked = ids.find((id) => id !== null && this.managed(id));
    if (blocked !== undefined && blocked !== null)
      this.rejectReusable(reusableFailure("managed", blocked));
  }

  private make(
    id: string,
    kind: string,
    pose: LocalTransform,
    parent: DraftNode | null,
  ): DraftNode {
    return { ...pose, id, kind, parent, uid: this.nextUid++, destroyed: false };
  }

  private get(id: string) {
    return this.nodes.get(id) ?? this.reject("identity", id);
  }

  private parent(id: string | null) {
    const node = id === null ? this.root : this.get(id);
    if (this.derived.has(node)) this.reject("hierarchy", node.id);
    return node;
  }

  private checkPose(node: DraftNode, matrices?: Map<DraftNode, Affine>) {
    const matrix = this.constraints.matrix(node, undefined, matrices);
    if (!invertAffine(matrix)) this.reject("transform", node.id);
    return matrix;
  }

  private check(value: unknown) {
    if (value instanceof AttachmentRejected)
      throw new WorldRejected({
        world: this.source.id,
        reason: "relationship",
        detail: value.reason,
        relationship: value,
        ...(value.edgeId ? { blockers: [{ kind: "relationship", id: value.edgeId }] } : {}),
      });
    if (value instanceof PathRejected) this.reject("path", value.reason);
  }

  private readonly anchor = (anchor: AnchorOf<string>): AnchorOf<DraftNode> => ({
    ...anchor,
    node: this.get(anchor.node),
    scope: this.get(anchor.scope),
  });
  private readonly axis = (axis: AxisOf<string>): AxisOf<DraftNode> =>
    axis.kind === "local" ? { ...axis, frame: this.get(axis.frame) } : axis;

  private place(node: WorldNode) {
    if (!node.id || this.nodes.has(node.id) || this.retired.has(node.id))
      this.reject("identity", node.id);
    const placed = this.make(node.id, node.kind, node.pose, this.parent(node.parent));
    this.checkPose(placed);
    this.nodes.set(node.id, placed);
    return placed;
  }

  private reparent(id: string, parent: DraftNode) {
    const node = this.get(id);
    if (node.parent === parent) return;
    if (within(parent, node) || this.derived.has(node)) this.reject("hierarchy", id);
    const inverse = invertAffine(this.constraints.matrix(parent));
    const pose = inverse && decomposeAffine(appendAffine(inverse, this.constraints.matrix(node)));
    if (!pose) this.reject("transform", id);
    Object.assign(node, pose, { parent });
    this.nodes.delete(id);
    this.nodes.set(id, node);
  }

  private path(path: WorldPath, fromRun = false) {
    const updates = this.preparePath(path, fromRun);
    if (updates) this.reflowPaths(new Map([[this.get(path.frame), updates]]));
  }

  private preparePath(path: WorldPath, fromRun = false) {
    const frame = this.parent(path.frame);
    const geometry = makePath(path.spec);
    if (geometry instanceof PathRejected) return this.reject("path", geometry.reason);
    const metric = geometry.in({ kind: "local" });
    if (metric instanceof PathRejected) return this.reject("path", metric.reason);
    const prior = this.paths.get(path.frame);
    if (!fromRun && prior && this.linked(path.frame) && !sameShape(geometry.spec, prior.spec))
      this.reject("path-run", "The linked definition drives the path shape.");
    if (
      prior &&
      (prior.anchors.length !== path.anchors.length ||
        prior.anchors.some(({ id }, i) => path.anchors[i]?.id !== id))
    )
      this.reject("path", "anchor identity");
    const updates = new Map<DraftNode, DerivedPose>();
    for (const { id, at, policy } of path.anchors) {
      if (this.retiredAnchors.has(id) || this.anchors.has(id)) this.reject("identity", id);
      const sample = metric.sample(at, policy);
      if (sample instanceof PathRejected) return this.reject("path", sample.reason);
      const rotation = Math.atan2(sample.tangent.y, sample.tangent.x);
      if (prior) updates.set(this.get(id), { position: sample.position, angle: rotation });
      else {
        const node = this.place({
          id,
          kind: "path-anchor",
          parent: nodeId(frame.id),
          pose: { ...transformAt(sample.position.x, sample.position.y), rotation },
        });
        this.derived.add(node);
      }
    }
    this.paths.set(path.frame, { ...path, spec: geometry.spec });
    return prior ? updates : undefined;
  }

  private reflowPaths(changes: ReadonlyMap<DraftNode, ReadonlyMap<DraftNode, DerivedPose>>) {
    const updates = new Map<DraftNode, DerivedPose>();
    for (const collection of changes.values())
      for (const [node, pose] of collection) updates.set(node, pose);
    if (changes.size) {
      const reflow = this.constraints.beginReflow([...changes.keys()], [...updates.keys()]);
      if (reflow instanceof AttachmentRejected) this.check(reflow);
      else this.check(reflow.preview(updates));
    }
  }

  private linked(frame: string) {
    for (const instance of this.instances.values()) if (instance.frame === frame) return instance;
  }

  private pathRun(definition: PathRunDefinition, instance: PathRunInstance, requestedEnd?: Point) {
    const key = runKey(definition.id, definition.version);
    const reused = this.definitions.get(key);
    const previous = this.instances.get(instance.id);
    const occupying = this.linked(instance.frame);
    const path = this.paths.get(instance.frame);
    if (
      !path ||
      (occupying && occupying !== previous) ||
      instance.definition !== definition.id ||
      instance.resolved !== definition.version ||
      (reused && reused !== definition && !sameDefinition(reused, definition))
    )
      this.reject("path-run", instance.id);
    if (
      previous &&
      (previous.frame !== instance.frame ||
        previous.definition !== instance.definition ||
        previous.link !== instance.link ||
        previous.resolved > instance.resolved ||
        (previous.link === "pinned" && previous.resolved !== instance.resolved))
    )
      this.reject("path-run", instance.id);
    let binding = instance;
    if (previous && previous.resolved !== instance.resolved) {
      for (const peer of this.instances.values()) {
        if (
          peer.id !== instance.id &&
          peer.link === "live" &&
          peer.definition === instance.definition
        )
          this.reject(
            "path-run",
            "Multiple live instances require an explicit publication policy.",
          );
      }
      if (instance.extent !== undefined && instance.extent !== previous.extent)
        this.reject("path-run", "Edit the extent separately from a version advance.");
      if (previous.extent !== undefined && instance.extent === undefined)
        binding = { ...instance, extent: previous.extent };
    }
    if (!sameTopology(path.spec, definition.shape))
      this.reject("path-run", "Path topology changed.");
    if (!reused) {
      for (const prior of this.definitions.values()) {
        if (prior.id === definition.id && !sameTopology(prior.shape, definition.shape))
          this.reject("path-run", "Definition topology changed.");
      }
    }
    const compiled = compilePathRun(reused ?? definition, binding.extent);
    if (compiled instanceof PathRejected) return this.reject("path-run", compiled.reason);
    if (requestedEnd) {
      const end = compiled.segments[0]?.to;
      if (!end || Math.hypot(end.x - requestedEnd.x, end.y - requestedEnd.y) > 1e-7)
        this.reject("path-run", "Endpoint is outside the linked path's axis.");
    }
    // One staged update owns both materialized geometry and the version binding.
    if (!sameShape(path.spec, compiled)) this.path({ ...path, spec: compiled }, true);
    if (!reused) this.definitions.set(key, definition);
    this.instances.set(binding.id, binding);
  }

  private entrance(entrance: WorldEntrance) {
    const node = this.get(entrance.object);
    if (
      this.derived.has(node) ||
      this.entrances.has(entrance.id) ||
      [...this.entrances.values()].some(({ object }) => object === entrance.object) ||
      !(
        entrance.zoom > 0 &&
        entrance.apertureRadius > 0 &&
        entrance.radius >= entrance.apertureRadius
      )
    )
      this.reject("entrance", entrance.id);
    this.entrances.set(entrance.id, entrance);
  }

  private references(node: DraftNode, edges: Iterable<EdgeOf<DraftNode>>) {
    const blockers: StructuralBlocker[] = [];
    for (const edge of edges) {
      const id = edge.id!;
      const targets = relationshipTargets(edge);
      if (targets.nodes.some((participant) => participant === node))
        blockers.push({ kind: "participant", id });
      if (targets.scopes.some((scope) => scope === node)) blockers.push({ kind: "scope", id });
      if (targets.frame === node) blockers.push({ kind: "frame", id });
    }
    if (this.paths.has(node.id)) blockers.push({ kind: "path", id: node.id });
    for (const { id, object } of this.entrances.values())
      if (object === node.id) blockers.push({ kind: "entrance", id });
    for (const anchor of this.anchors.values())
      if (anchor.node === node.id || anchor.scope === node.id)
        blockers.push({ kind: "anchor", id: anchor.id });
    return blockers;
  }

  private children(node: DraftNode) {
    return [...this.nodes.values()].filter(({ parent }) => parent === node);
  }

  private removeNode(node: DraftNode) {
    this.nodes.delete(node.id);
    this.retired.add(node.id);
  }

  private deleteLeaf(id: string) {
    const node = this.get(id);
    if (this.managed(id) || this.derived.has(node))
      this.blocked(id, [{ kind: "managed", id }], "authority");
    const blockers = this.references(node, this.constraints.edgeMembership());
    for (const child of this.children(node))
      if (!this.derived.has(child)) blockers.push({ kind: "child", id: child.id });
    if (blockers.length) this.blocked(id, blockers);
    this.removeNode(node);
  }

  private unlink(id: string, retain: readonly string[]) {
    const edges = [...this.constraints.edgeMembership()];
    const edge = edges.find((edge) => edge.id === id);
    if (!edge) this.reject("identity", id);
    if (this.managed(id)) this.blocked(id, [{ kind: "managed", id }], "authority");
    const displaced = new Map(
      this.constraints
        .component(relationshipTargets(edge).scopes)
        .filter((node) => !this.derived.has(node))
        .map((node) => [node.id, { x: node.x, y: node.y }] as const),
    );
    const next = retainSolvedPlacements(this.reusables, displaced, retain);
    if (next instanceof ReusableRejected)
      this.blocked(
        id,
        next.ids.map((scope) => ({ kind: "placement", id: scope })),
        next.reason === "reference" ? "dependency" : "authority",
      );
    this.constraints.unlink(id);
    this.participantBindings.delete(id);
    this.reusables = next;
  }

  private relationshipBlockers(id: string) {
    const failures = this.constraints.recordedFailures();
    if (!failures.length) return [];
    const blockers: StructuralBlocker[] = [];
    const seen = new Set<string>();
    for (const failure of failures) {
      if (failure.edge?.id === undefined || seen.has(failure.edge.id)) continue;
      seen.add(failure.edge.id);
      blockers.push({ kind: "relationship", id: failure.edge.id });
    }
    if (!blockers.length) blockers.push({ kind: "scope", id });
    return blockers;
  }

  private resetPlacement(id: string) {
    const target = resetPlacement(this.reusables, id);
    if (target instanceof ReusableRejected)
      this.rejectReusable(target, target.reason === "managed" ? "authority" : "reusable");
    const node = this.get(id);
    const failure = this.constraints.resetComponent(
      node,
      target.pose,
      (edge) => edge.id !== undefined && isReusableMemberId(edge.id),
    );
    if (failure) {
      const blockers = this.relationshipBlockers(id);
      if (blockers.length) this.blocked(id, blockers, "dependency");
      this.check(failure);
    }
    const blockers = this.relationshipBlockers(id);
    if (blockers.length) this.blocked(id, blockers, "dependency");
    this.reusables = target.next;
  }

  private revise(
    next: Extract<StructuralEdit, { kind: "revise-relationship" }>,
    pins?: ReadonlySet<NodeId>,
  ) {
    const edge = next.edge;
    const current = [...this.constraints.edgeMembership()].find(({ id }) => id === edge.id);
    if (!current || edge.id === undefined) this.reject("identity", edge.id ?? "relationship");
    if (this.managed(edge.id))
      this.blocked(edge.id, [{ kind: "managed", id: edge.id }], "authority");
    if (current.kind !== edge.kind) this.reject("identity", `${edge.id} type`);
    const references = checkReusableReferences(this.reusables, anchorsOf(edge));
    if (references) this.rejectReusable(references);
    const frame = localFrame(edge);
    if (frame) this.unmanaged(frame);
    const mapped = mapEdge(edge, this.anchor, this.axis);
    const oldComponent = this.constraints.component(relationshipTargets(current).scopes);
    const fixed = [...(pins ?? [])].map((id) => this.get(id));
    this.check(this.constraints.revise(mapped, fixed));
    const nextComponent = new Set(this.constraints.component(relationshipTargets(mapped).scopes));
    const displaced = new Map(
      oldComponent
        .filter((node) => !nextComponent.has(node) && !this.derived.has(node))
        .map((node) => [node.id, { x: node.x, y: node.y }] as const),
    );
    const state = retainSolvedPlacements(this.reusables, displaced, next.retain ?? []);
    if (state instanceof ReusableRejected)
      this.blocked(
        edge.id,
        state.ids.map((scope) => ({ kind: "placement", id: scope })),
        state.reason === "reference" ? "dependency" : "authority",
      );
    this.reusables = state;
  }

  private reuse(input: unknown, grant: readonly string[]) {
    const staged = prepareReusableEdit(this.reusables, input, grant, this.memberFloors);
    if (staged instanceof ReusableRejected)
      this.rejectReusable(staged, staged.reason === "managed" ? "authority" : "reusable");
    if (staged.kind !== "layout") {
      // Detach ends a definition dependency; extract registers its captured
      // definition. Retained members keep their exact records and identities.
      const before = this.footprint();
      this.reusables = staged.next;
      const own = new Set<string>(staged.ids);
      const denied = this.changedSince(before).changed.find(
        (id) => !own.has(id) && !staged.grant.has(id),
      );
      if (denied !== undefined)
        this.rejectReusable(reusableFailure("managed", denied), "authority");
      return staged.ids;
    }
    const { command, layout, priorNodes, priorPaths, next } = staged;
    const before = this.footprint();
    const originalIds = new Set(priorNodes?.map(({ id }) => id));
    const nextIds = new Set(layout.nodes.map(({ id }) => id));
    if (command.kind === "instantiate") {
      this.unmanaged(command.parent);
      this.place({
        id: reusableRootNode(command.id),
        kind: "group",
        parent: command.parent,
        pose: command.pose,
      });
    }
    for (const id of originalIds) {
      if (nextIds.has(id)) continue;
      const node = this.get(id);
      if (this.children(node).length || this.references(node, before.edges).length)
        this.rejectReusable(reusableFailure("reference", command.id, id));
      this.removeNode(node);
    }
    for (const node of layout.nodes) if (!originalIds.has(node.id)) this.place(node);
    const changes = new Map<DraftNode, ReadonlyMap<DraftNode, DerivedPose>>();
    if (command.kind === "instantiate") {
      // Mount effective geometry once. Only changed frames seed the solve;
      // unrelated recorded relationships must already be valid.
      const pathParticipants = new Set(
        layout.edges.flatMap((edge) => anchorsOf(edge).map(({ node }) => node)),
      );
      for (const path of layout.paths) {
        this.path(path);
        if (
          layout.drivenPaths.has(path.frame) &&
          path.anchors.some(({ id }) => pathParticipants.has(id))
        )
          changes.set(this.get(path.frame), new Map());
      }
      this.constraints.appendRecorded(
        layout.edges.map((edge) => mapEdge(edge, this.anchor, this.axis)),
      );
    } else {
      for (const path of layout.paths) {
        const current = this.paths.get(path.frame)!;
        if (sameShape(current.spec, path.spec)) continue;
        const updates = this.preparePath(path);
        if (updates) changes.set(this.get(path.frame), updates);
      }
    }
    try {
      this.reflowPaths(changes);
      if (command.kind === "instantiate") this.check(this.constraints.checkRecorded());
    } catch (error) {
      if (!(error instanceof WorldRejected)) throw error;
      this.rejectReusable(
        reusableFailure(
          "constraint",
          command.id,
          ...[...changes.keys()].map(({ id }) => id),
          error.detail ?? error.reason,
        ),
        error.reason,
        error.relationship,
      );
    }
    this.reusables = next;
    const own = new Set<NodeId>([
      ...originalIds,
      ...nextIds,
      ...layout.paths.flatMap(({ anchors }) => anchors.map(({ id }) => id)),
      ...(priorPaths?.flatMap(({ anchors }) => anchors.map(({ id }) => id)) ?? []),
    ]);
    const denied = this.changedSince(before).changed.find(
      (id) => id !== reusableRootNode(command.id) && !own.has(id) && !staged.grant.has(id),
    );
    if (denied !== undefined) this.rejectReusable(reusableFailure("managed", denied), "authority");
    return [...own];
  }

  edit(change: ConstructionEdit, pins?: ReadonlySet<NodeId>) {
    switch (change.kind) {
      case "place":
        this.unmanaged(change.node.id, change.node.parent);
        this.place(change.node);
        break;
      case "move":
        if (isReusableMemberId(change.id)) this.unmanaged(change.id);
        this.check(this.constraints.transform(this.get(change.id), change.edit));
        break;
      case "transform-collective": {
        const displacement = collectiveDisplacement(change);
        if (!displacement) this.reject("operation", "Invalid collective comparison frame");
        for (const id of change.drivers) if (isReusableMemberId(id)) this.unmanaged(id);
        this.check(
          this.constraints.transformCollective(
            change.drivers.map((id) => {
              const scope = this.get(id);
              return {
                scope,
                transform: appendAffine(displacement, this.constraints.matrix(scope)),
              };
            }),
          ),
        );
        break;
      }
      case "reparent":
        this.unmanaged(change.parent);
        if (isReusableMemberId(change.id)) this.unmanaged(change.id);
        this.reparent(change.id, this.parent(change.parent));
        this.check(this.constraints.checkHierarchy());
        break;
      case "group": {
        this.unmanaged(change.id, change.parent, ...change.members.filter(isReusableMemberId));
        const members = change.members.map((id) => this.get(id));
        if (
          !members.length ||
          new Set(members).size !== members.length ||
          members.some((a) => members.some((b) => a !== b && within(a, b)))
        )
          this.reject("hierarchy", change.id);
        const group = this.place({
          id: change.id,
          parent: change.parent,
          kind: "group",
          pose: transformAt(0, 0),
        });
        for (const { id } of members) this.reparent(id, group);
        this.check(this.constraints.checkHierarchy());
        break;
      }
      case "separate": {
        this.unmanaged(change.id);
        const group = this.get(change.id);
        if (group.kind !== "group") this.reject("hierarchy", change.id);
        const blockers = this.references(group, this.constraints.edgeMembership());
        if (blockers.length) this.blocked(group.id, blockers, "hierarchy");
        for (const member of this.children(group)) this.reparent(member.id, group.parent!);
        this.removeNode(group);
        this.check(this.constraints.checkHierarchy());
        break;
      }
      case "delete":
        this.deleteLeaf(change.id);
        break;
      case "unlink":
        this.unlink(change.id, change.retain ?? []);
        break;
      case "reset-placement":
        this.resetPlacement(change.id);
        break;
      case "revise-relationship":
        this.revise(change, pins);
        break;
      case "attach":
        {
          const issue = checkReusableReferences(this.reusables, [change.a, change.b]);
          if (issue) this.rejectReusable(issue);
        }
        this.check(
          this.constraints.attach(
            this.anchor(change.a),
            this.anchor(change.b),
            this.allocateRelation(),
          ),
        );
        break;
      case "arrange": {
        const { distribution, alignments, references, persist } = change.spec;
        const anchors = [
          ...distribution.anchors,
          ...alignments.flatMap(({ a, b }) => [a, b]),
          ...references,
        ];
        const axes = [distribution.axis, ...alignments.map(({ axis }) => axis)];
        const issue = checkReusableReferences(this.reusables, anchors);
        if (issue) this.rejectReusable(issue);
        if (persist?.distribution === false || (alignments.length && !persist?.alignments))
          this.unmanaged(...anchors.flatMap(({ node, scope }) => [node, scope]));
        for (const axis of axes) if (axis.kind === "local") this.unmanaged(axis.frame);
        this.check(
          this.constraints.arrange(
            {
              distribution: {
                ...distribution,
                anchors: distribution.anchors.map(this.anchor),
                axis: this.axis(distribution.axis),
              },
              alignments: alignments.map(({ a, b, axis }) => ({
                a: this.anchor(a),
                b: this.anchor(b),
                axis: this.axis(axis),
              })),
              references: references.map(this.anchor),
              persist,
            },
            this.allocateRelation,
          ),
        );
        break;
      }
      case "path":
        this.unmanaged(change.path.frame, ...change.path.anchors.map(({ id }) => id));
        this.path(change.path);
        break;
      case "line-end": {
        this.unmanaged(change.frame);
        const path = this.paths.get(change.frame);
        if (
          !path ||
          path.spec.closed ||
          path.spec.segments.length !== 1 ||
          path.spec.segments[0]?.kind !== "line"
        )
          this.reject("path", change.frame);
        const run = this.linked(change.frame);
        if (run) {
          const definition = this.definitions.get(runKey(run.definition, run.resolved))!;
          const { start } = path.spec;
          const extent = Math.hypot(change.end.x - start.x, change.end.y - start.y);
          this.pathRun(definition, { ...run, extent }, change.end);
        } else
          this.path({
            ...path,
            spec: { ...path.spec, segments: [{ kind: "line", to: change.end }] },
          });
        break;
      }
      case "path-run":
        this.unmanaged(change.instance.frame);
        this.pathRun(change.definition, change.instance);
        break;
      case "reusable":
        return this.reuse(change.command, change.grant);
      case "area-policy":
        this.policy = change.policy;
        break;
      case "entrance":
        this.unmanaged(change.entrance.object);
        this.entrance(change.entrance);
        break;
      case "put-anchor":
        this.putAnchor(change.anchor);
        break;
      case "delete-anchor":
        if (!this.anchors.delete(change.id)) this.reject("identity", change.id);
        this.retiredAnchors.add(change.id);
        break;
      case "put-selection":
        if (this.retiredSelections.has(change.selection.id))
          this.reject("identity", change.selection.id);
        this.selections.set(change.selection.id, change.selection);
        break;
      case "delete-selection":
        if (!this.selections.delete(change.id)) this.reject("identity", change.id);
        this.retiredSelections.add(change.id);
        break;
      case "bind-participants":
        this.bindParticipants(change.binding);
        break;
      case "unbind-participants":
        if (!this.participantBindings.delete(change.id)) this.reject("identity", change.id);
        break;
    }
  }

  footprintNodes() {
    const matrices = new Map<DraftNode, Affine>();
    return new Map(
      Array.from(this.nodes.values(), (node): [string, FootprintNode] => [
        node.id,
        {
          parent: node.parent?.id ?? null,
          record: JSON.stringify([
            node.kind,
            node.x,
            node.y,
            node.rotation,
            node.scale,
            node.skew,
            node.pivot,
            node.origin,
          ]),
          world: this.checkPose(node, matrices),
        },
      ]),
    );
  }

  footprint() {
    return {
      nodes: this.footprintNodes(),
      edges: this.constraints.edgeMembership(),
      paths: new Map(this.paths),
      definitions: new Map(this.definitions),
      instances: new Map(this.instances),
      entrances: new Map(this.entrances),
      anchors: new Map(this.anchors),
      participantBindings: new Map(this.participantBindings),
      reusables: this.reusables.records,
      policy: this.policy,
    };
  }

  private targets(edit: ConstructionEdit, before: ReturnType<Draft["footprint"]>) {
    const direct = new Set<NodeId>();
    const world = new Set<Permission>();
    const instances = new Set<InstanceId>();
    const add = (...ids: readonly (string | null | undefined)[]) => {
      for (const id of ids) if (id) direct.add(nodeId(id));
    };
    const anchors = (...entries: readonly AnchorOf<string>[]) => {
      for (const { node, scope } of entries) add(node, scope);
    };
    const axis = (entry: AxisOf<string>) => {
      if (entry.kind === "local") add(entry.frame);
    };
    const oldEdge = (id: string) => {
      const edge = [...before.edges].find((entry) => entry.id === id);
      if (edge) {
        for (const { node, scope } of anchorsOf(edge)) add(node.id, scope.id);
        add(localFrame(edge)?.id);
      }
    };
    const participantBinding = (binding: RelationshipParticipants | undefined) => {
      if (!binding) return;
      world.add("relationship-participants");
      anchors(...binding.bindings.map(({ anchor }) => anchor));
      add(...(binding.retain ?? []));
    };
    const path = (frame: string) =>
      add(frame, ...(before.paths.get(frame)?.anchors.map((a) => a.id) ?? []));
    switch (edit.kind) {
      case "place":
        add(edit.node.id, edit.node.parent);
        break;
      case "move":
      case "reset-placement":
        add(edit.id);
        break;
      case "transform-collective":
        add(...edit.drivers);
        break;
      case "delete":
      case "separate":
        add(edit.id, before.nodes.get(edit.id)?.parent);
        break;
      case "group":
        add(
          edit.id,
          edit.parent,
          ...edit.members,
          ...edit.members.map((id) => before.nodes.get(id)?.parent),
        );
        break;
      case "reparent":
        add(edit.id, edit.parent, before.nodes.get(edit.id)?.parent);
        break;
      case "unlink":
        oldEdge(edit.id);
        add(...(edit.retain ?? []));
        participantBinding(before.participantBindings.get(edit.id));
        break;
      case "revise-relationship":
        oldEdge(edit.edge.id);
        anchors(...anchorsOf(edit.edge));
        if (edit.edge.kind !== "attachment") axis(edit.edge.axis);
        add(...(edit.retain ?? []));
        break;
      case "attach":
        anchors(edit.a, edit.b);
        break;
      case "arrange":
        anchors(...edit.spec.references, ...edit.spec.distribution.anchors);
        axis(edit.spec.distribution.axis);
        for (const { a, b, axis: frame } of edit.spec.alignments) {
          anchors(a, b);
          axis(frame);
        }
        break;
      case "path":
        path(edit.path.frame);
        add(...edit.path.anchors.map(({ id }) => id));
        break;
      case "line-end":
        path(edit.frame);
        break;
      case "path-run":
        path(edit.instance.frame);
        if (!before.definitions.has(runKey(edit.definition.id, edit.definition.version)))
          world.add("path-run-library");
        break;
      case "reusable": {
        const decoded = decodeReusable(edit.command, { onExcessProperty: "error" });
        if (decoded._tag === "Failure") this.rejectReusable(reusableFailure("schema", "command"));
        const command = decoded.success;
        add(reusableRootNode(command.id));
        instances.add(command.id);
        if (command.kind === "instantiate") {
          add(command.parent);
          if (
            command.definitions.some(
              (definition) =>
                !before.reusables.definitions.some(
                  (old) => old.id === definition.id && old.version === definition.version,
                ),
            )
          )
            world.add("reusable-library");
        }
        if (command.kind === "extract") {
          const known = before.reusables.definitions.some(
            (definition) =>
              definition.id === command.definition.id &&
              definition.version === command.definition.version,
          );
          if (!known) world.add("reusable-library");
          for (const entry of command.anchors) add(entry.anchor.node, entry.anchor.scope);
        }
        break;
      }
      case "area-policy":
        world.add("area-policy");
        break;
      case "entrance":
        world.add("entrances");
        add(edit.entrance.object, before.entrances.get(edit.entrance.id)?.object);
        break;
      case "put-anchor": {
        const prior = before.anchors.get(edit.anchor.id);
        world.add("selections");
        add(edit.anchor.node, edit.anchor.scope, prior?.node, prior?.scope);
        break;
      }
      case "delete-anchor": {
        const prior = before.anchors.get(edit.id);
        world.add("selections");
        add(prior?.node, prior?.scope);
        break;
      }
      case "put-selection":
      case "delete-selection":
        world.add("selections");
        break;
      case "bind-participants": {
        const { relationship } = edit.binding;
        oldEdge(relationship);
        participantBinding(edit.binding);
        participantBinding(before.participantBindings.get(relationship));
        break;
      }
      case "unbind-participants":
        participantBinding(before.participantBindings.get(edit.id));
        oldEdge(edit.id);
        break;
    }
    return { direct: [...direct], world: [...world], instances: [...instances] };
  }

  trace(
    edit: ConstructionEdit,
    before: ReturnType<Draft["footprint"]>,
    authorize?: AuthorizeEdit,
    pins?: ReadonlySet<NodeId>,
  ) {
    const { direct, world, instances } = this.targets(edit, before);
    authorize?.({ direct, world, instances, changed: [], owned: [] });
    const owned = this.edit(edit, pins) ?? [];
    const { after, changed, world: effects, instances: metadata } = this.changedSince(before);
    const footprint = {
      direct,
      changed,
      world: [...new Set([...world, ...effects])],
      instances: [...new Set([...instances, ...metadata])],
      owned,
    };
    authorize?.(footprint);
    return { after, footprint };
  }

  private changedSince(prior: ReturnType<Draft["footprint"]>) {
    const { nodes: before, edges, paths } = prior;
    const after = this.footprint();
    const changed = new Set<NodeId>();
    const world = new Set<Permission>();
    const instances = new Set<InstanceId>();
    for (const [id, node] of after.nodes) {
      const prior = before.get(id);
      if (
        !prior ||
        prior.parent !== node.parent ||
        prior.record !== node.record ||
        !sameAffine(prior.world, node.world)
      )
        changed.add(nodeId(id));
    }
    for (const id of before.keys()) if (!after.nodes.has(id)) changed.add(nodeId(id));
    const next = after.edges;
    for (const edge of [...edges, ...next]) {
      if (edges.has(edge) === next.has(edge)) continue;
      for (const { node, scope } of anchorsOf(edge)) {
        changed.add(nodeId(node.id));
        changed.add(nodeId(scope.id));
      }
      const frame = localFrame(edge);
      if (frame) changed.add(nodeId(frame.id));
    }
    for (const [frame, path] of [...paths, ...after.paths]) {
      if (sameRecord(paths.get(frame), after.paths.get(frame))) continue;
      changed.add(nodeId(frame));
      for (const { id } of path.anchors) changed.add(id);
    }
    for (const [id, instance] of [...prior.instances, ...after.instances]) {
      if (sameRecord(prior.instances.get(id), after.instances.get(id))) continue;
      changed.add(instance.frame);
      for (const { id } of after.paths.get(instance.frame)?.anchors ?? []) changed.add(id);
    }
    for (const [id, entrance] of [...prior.entrances, ...after.entrances]) {
      if (sameRecord(prior.entrances.get(id), after.entrances.get(id))) continue;
      world.add("entrances");
      changed.add(entrance.object);
    }
    for (const instance of [...prior.reusables.instances, ...after.reusables.instances]) {
      if (
        !sameRecord(
          prior.reusables.instances.find((x) => x.id === instance.id),
          after.reusables.instances.find((x) => x.id === instance.id),
        )
      )
        instances.add(instance.id);
    }
    if (prior.policy !== after.policy) world.add("area-policy");
    if (prior.definitions.size !== after.definitions.size) world.add("path-run-library");
    if (prior.reusables.definitions.length !== after.reusables.definitions.length)
      world.add("reusable-library");
    return { after, changed: [...changed], world: [...world], instances: [...instances] };
  }

  finish(): Construction {
    this.check(this.constraints.checkRecorded());
    for (const anchor of this.anchors.values()) this.putAnchor(anchor);
    const matrices = new Map<DraftNode, Affine>();
    const nodes: WorldNode[] = [];
    const poses: Construction["poses"][number][] = [];
    for (const node of this.nodes.values()) {
      poses.push({ id: nodeId(node.id), matrix: this.checkPose(node, matrices) });
      if (this.derived.has(node)) continue;
      const { id, kind, parent, x, y, rotation, scale, skew, pivot, origin } = node;
      nodes.push({
        id: nodeId(id),
        kind,
        parent: parent === this.root ? null : nodeId(parent!.id),
        pose: { x, y, rotation, scale, skew, pivot, origin },
      });
    }
    const {
      reusables: _reusables,
      anchors: _anchors,
      selections: _selections,
      relationshipParticipants: _participantBindings,
      ...source
    } = this.source;
    const document = decodeWorld({
      ...source,
      nextRelation: this.nextRelation,
      nodes,
      paths: [...this.paths.values()],
      ...(this.instances.size || this.definitions.size
        ? {
            pathRuns: {
              instances: [...this.instances.values()],
              definitions: [...this.definitions.values()],
            },
          }
        : {}),
      entrances: [...this.entrances.values()],
      ...(this.anchors.size && { anchors: [...this.anchors.values()] }),
      ...(this.selections.size && { selections: [...this.selections.values()] }),
      ...(this.participantBindings.size && {
        relationshipParticipants: [...this.participantBindings.values()],
      }),
      edges: this.constraints.describe().map((edge) =>
        mapEdge(
          edge,
          ({ node, scope, point }) => ({ node: node.id, scope: scope.id, point }),
          (axis) => (axis.kind === "local" ? { ...axis, frame: axis.frame.id } : axis),
        ),
      ),
      areaPolicy: this.policy,
    });
    if (document instanceof WorldRejected) return this.reject(document.reason);
    const issue = validateReusableWorld(this.reusables, document);
    if (issue) this.rejectReusable(issue);
    return {
      document:
        this.reusables.records.instances.length || this.reusables.records.definitions.length
          ? { ...document, reusables: this.reusables.records }
          : document,
      poses,
    };
  }
}

export const constructionPoint = (construction: Construction, id: NodeId, at: Point) => {
  const pose = construction.poses.find((entry) => entry.id === id);
  return pose && applyAffine(pose.matrix, at);
};

export function stageConstruction(
  document: WorldDocument,
  edits: readonly ConstructionEdit[] = [],
  footprint?: EditFootprint[],
  floors?: AllocationFloors,
  authorize?: AuthorizeEdit,
  pins?: ReadonlySet<NodeId>,
): Construction | WorldRejected {
  try {
    const draft = new Draft(document, !edits.length, floors);
    if (footprint) {
      let before = draft.footprint();
      for (const change of edits) {
        const step = draft.trace(change, before, authorize, pins);
        footprint.push(step.footprint);
        before = step.after;
      }
    } else for (const change of edits) draft.edit(change, pins);
    return draft.finish();
  } catch (error) {
    if (error instanceof WorldRejected) return error;
    throw error;
  }
}
