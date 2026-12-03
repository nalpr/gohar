import { Schema, SchemaIssue } from "effect";
import { AreaId, NodeId, RelationshipId, WorldId, Revision, type RuntimeTick } from "./contracts";
import {
  AffineSchema,
  applyAffine,
  appendAffine,
  identityAffine,
  invertAffine,
  PointSchema,
  zero,
  type Affine,
  type Point,
} from "./spatial-affine";
import type { WorldDocument } from "./world-document";
import {
  geometryContains,
  geometryDistance,
  geometryIntersects,
  validPolygon,
  type SemanticGeometry,
} from "./semantic-geometry";

const Key = Schema.NonEmptyString;
export const AuthoredAnchorSchema = Schema.Struct({
  id: Key,
  node: NodeId,
  scope: NodeId,
  point: PointSchema,
});
export const SemanticAnchorSchema = AuthoredAnchorSchema;
export type SemanticAnchor = typeof SemanticAnchorSchema.Type;
export const SelectionId = Key.pipe(Schema.brand("SelectionId"));
export type SelectionId = typeof SelectionId.Type;

const NodeTarget = Schema.Struct({ kind: Schema.Literal("node"), world: WorldId, id: NodeId });
const SelectionTarget = Schema.Struct({
  kind: Schema.Literal("selection"),
  world: WorldId,
  id: SelectionId,
});
export const SemanticTargetSchema = Schema.Union([
  NodeTarget,
  Schema.Struct({ kind: Schema.Literal("relationship"), world: WorldId, id: RelationshipId }),
  Schema.Struct({ kind: Schema.Literal("anchor"), world: WorldId, id: Key }),
  Schema.Struct({ kind: Schema.Literal("path"), world: WorldId, id: NodeId }),
  Schema.Struct({ kind: Schema.Literal("area"), world: WorldId, id: AreaId }),
]);
export type SemanticTarget = typeof SemanticTargetSchema.Type;
export type SemanticDependency = SemanticTarget | typeof SelectionTarget.Type;
export type SemanticTargetKind = SemanticTarget["kind"];
export const semanticDependencyKey = ({ kind, world, id }: SemanticDependency) =>
  JSON.stringify([world, kind, id]);
export const semanticTargetKey = semanticDependencyKey;

export const SemanticBindingSchema = Schema.Literals(["exact", "name"]);
function referenceSchema<S extends Schema.Constraint>(target: S) {
  return Schema.Struct({
    target,
    binding: Schema.optionalKey(SemanticBindingSchema),
    onMissing: Schema.optionalKey(
      Schema.Union([
        Schema.Struct({ kind: Schema.Literal("invalidate") }),
        Schema.Struct({ kind: Schema.Literal("omit") }),
        Schema.Struct({ kind: Schema.Literal("remap"), target }),
      ]),
    ),
    invalidated: Schema.optionalKey(Schema.Literal(true)),
    remapInvalidated: Schema.optionalKey(Schema.Literal(true)),
  });
}
export const SemanticReferenceSchema = referenceSchema(SemanticTargetSchema);
export const NamedSelectionReferenceSchema = referenceSchema(SelectionTarget);
export type SemanticReference = typeof SemanticReferenceSchema.Type;
export type NamedSelectionReference = typeof NamedSelectionReferenceSchema.Type;

export type SemanticWorldView = Readonly<{
  document: Pick<WorldDocument, "id" | "nodes" | "edges" | "paths" | "areas"> &
    Readonly<{
      anchors?: readonly SemanticAnchor[];
      selections?: readonly NamedSelection[];
    }>;
  poses: readonly Readonly<{ id: NodeId; matrix: Affine }>[];
  lineage?: object;
  revision?: Revision;
  tick?: RuntimeTick;
  /** The same incarnation keeps its generation across successful edits. */
  generation?: (dependency: SemanticDependency) => number | undefined;
  /** Additional capabilities imposed by a read adapter; no authoring grants are implied. */
  capabilities?: (target: SemanticTarget) => readonly string[];
}>;
export const SemanticMappingSchema = Schema.Struct({ world: WorldId, matrix: AffineSchema });
export type SemanticMapping = typeof SemanticMappingSchema.Type;
export type SemanticView = Readonly<{
  worlds: readonly SemanticWorldView[];
  missingWorlds?: readonly WorldId[];
  /** Each matrix maps the source World's units into the same declared comparison space. */
  mappings?: readonly SemanticMapping[];
}>;

type Document = SemanticWorldView["document"];
type Resolved<T extends SemanticTargetKind, Record> = Readonly<{
  kind: T;
  target: Extract<SemanticTarget, { kind: T }>;
  record: Record;
  geometry?: SemanticGeometry;
}>;
export type ResolvedSemanticTarget =
  | Resolved<"node", Document["nodes"][number]>
  | Resolved<"relationship", Document["edges"][number]>
  | Resolved<"anchor", SemanticAnchor | Document["paths"][number]["anchors"][number]>
  | Resolved<"path", Document["paths"][number]>
  | Resolved<"area", Document["areas"][number]>;

const worldView = (view: SemanticView, world: WorldId) =>
  view.worlds.find((entry) => entry.document.id === world);
const pose = (world: SemanticWorldView, id: NodeId) =>
  world.poses.find((entry) => entry.id === id)?.matrix;
const targetsIn = function* ({ document }: SemanticWorldView): Iterable<SemanticTarget> {
  const world = document.id;
  for (const { id } of document.nodes) yield { kind: "node", world, id };
  for (const { id } of document.edges) yield { kind: "relationship", world, id };
  for (const { id } of document.anchors ?? []) yield { kind: "anchor", world, id };
  for (const { frame, anchors } of document.paths) {
    yield { kind: "path", world, id: frame };
    for (const { id } of anchors) yield { kind: "anchor", world, id };
  }
  for (const { id } of document.areas) yield { kind: "area", world, id };
};
export function semanticTargets(view: SemanticView): readonly SemanticTarget[] {
  return Object.freeze(
    view.worlds.flatMap((world) => [...targetsIn(world)].map((target) => Object.freeze(target))),
  );
}

export function resolveSemanticTarget(
  view: SemanticView,
  target: SemanticTarget,
): ResolvedSemanticTarget | undefined {
  const world = worldView(view, target.world);
  if (!world) return;
  const { document } = world;
  switch (target.kind) {
    case "node": {
      const record = document.nodes.find(({ id }) => id === target.id);
      if (!record) return;
      const matrix = pose(world, target.id);
      if (!matrix) return { kind: target.kind, target, record };
      return {
        kind: target.kind,
        target,
        record,
        geometry: { kind: "point", point: applyAffine(matrix, zero) },
      };
    }
    case "anchor": {
      const record = document.anchors?.find(({ id }) => id === target.id);
      if (record) {
        const matrix = pose(world, record.node);
        if (!matrix) return { kind: target.kind, target, record };
        return {
          kind: target.kind,
          target,
          record,
          geometry: { kind: "point", point: applyAffine(matrix, record.point) },
        };
      }
      for (const path of document.paths) {
        const anchor = path.anchors.find(({ id }) => id === target.id);
        if (!anchor) continue;
        const matrix = pose(world, anchor.id);
        if (!matrix) return { kind: target.kind, target, record: anchor };
        return {
          kind: target.kind,
          target,
          record: anchor,
          geometry: { kind: "point", point: applyAffine(matrix, zero) },
        };
      }
      return;
    }
    case "relationship": {
      const record = document.edges.find(({ id }) => id === target.id);
      if (record) return { kind: target.kind, target, record };
      return;
    }
    case "path": {
      const record = document.paths.find(({ frame }) => frame === target.id);
      if (!record) return;
      const matrix = pose(world, target.id);
      if (!matrix) return { kind: target.kind, target, record };
      return {
        kind: target.kind,
        target,
        record,
        geometry: { kind: "path", spec: record.spec, matrix },
      };
    }
    case "area": {
      const record = document.areas.find(({ id }) => id === target.id);
      if (record)
        return {
          kind: target.kind,
          target,
          record,
          geometry: { kind: "area", area: record, matrix: identityAffine },
        };
    }
  }
}

type Reference<D extends SemanticDependency> = Readonly<{
  target: D;
  binding?: typeof SemanticBindingSchema.Type;
  onMissing?: Readonly<{ kind: "invalidate" | "omit" }> | Readonly<{ kind: "remap"; target: D }>;
  invalidated?: true;
  remapInvalidated?: true;
}>;
type Token = Readonly<{ generation: number | undefined; lineage: object | undefined }> | "missing";
export type SemanticDependencies = ReadonlyMap<string, Token>;
const SpatialOperation = Schema.Literals(["near", "within", "intersects", "distance", "axis"]);
type SpatialOperation = typeof SpatialOperation.Type;
export const SemanticIssueSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("invalidated"),
    dependency: Schema.Union([SemanticTargetSchema, SelectionTarget]),
  }),
  Schema.Struct({ kind: Schema.Literal("selection-cycle"), dependency: SelectionTarget }),
  Schema.Struct({
    kind: Schema.Literals(["unsupported-geometry", "indeterminate-geometry"]),
    operation: SpatialOperation,
    target: Schema.optionalKey(SemanticTargetSchema),
    operand: Schema.optionalKey(Schema.Literals(["point", "area", "path", "polygon"])),
  }),
  Schema.Struct({
    kind: Schema.Literals(["unmapped", "missing-world", "invalid-mapping", "duplicate-world"]),
    world: WorldId,
  }),
]);
export type SemanticIssue = typeof SemanticIssueSchema.Type;
export type SemanticResult<T extends SemanticTarget = SemanticTarget> = Readonly<{
  members: readonly T[];
  issues: readonly SemanticIssue[];
}>;

const resultSources = new WeakMap<SemanticResult, SemanticView>();

/** The exact ordered read snapshots and comparison mappings used by an evaluation. */
export function semanticResultMatches(result: SemanticResult, view: SemanticView): boolean {
  const source = resultSources.get(result);
  if (!source || source.worlds.length !== view.worlds.length) return false;
  if (!source.worlds.every((world, index) => world === view.worlds[index])) return false;
  if ((source.missingWorlds?.length ?? 0) !== (view.missingWorlds?.length ?? 0)) return false;
  if (source.missingWorlds?.some((world, index) => world !== view.missingWorlds?.[index]))
    return false;
  if ((source.mappings?.length ?? 0) !== (view.mappings?.length ?? 0)) return false;
  return !source.mappings?.some(({ world, matrix }, index) => {
    const other = view.mappings?.[index];
    if (!other || other.world !== world) return true;
    return (
      matrix.a !== other.matrix.a ||
      matrix.b !== other.matrix.b ||
      matrix.c !== other.matrix.c ||
      matrix.d !== other.matrix.d ||
      matrix.tx !== other.matrix.tx ||
      matrix.ty !== other.matrix.ty
    );
  });
}

function semanticResult<T extends SemanticTarget>(
  members: Iterable<T>,
  issues: Iterable<SemanticIssue>,
  view?: SemanticView,
): SemanticResult<T> {
  const unique = new Map<string, T>();
  for (const member of members) {
    const key = semanticDependencyKey(member);
    if (!unique.has(key)) unique.set(key, Object.freeze({ ...member }));
  }
  const diagnostics = new Map<string, SemanticIssue>();
  for (const issue of issues) {
    const key = JSON.stringify(issue);
    if (diagnostics.has(key)) continue;
    if (issue.kind === "invalidated") {
      diagnostics.set(
        key,
        Object.freeze({ ...issue, dependency: Object.freeze({ ...issue.dependency }) }),
      );
    } else if (issue.kind === "selection-cycle") {
      diagnostics.set(
        key,
        Object.freeze({ ...issue, dependency: Object.freeze({ ...issue.dependency }) }),
      );
    } else if (
      (issue.kind === "unsupported-geometry" || issue.kind === "indeterminate-geometry") &&
      issue.target
    ) {
      diagnostics.set(key, Object.freeze({ ...issue, target: Object.freeze({ ...issue.target }) }));
    } else diagnostics.set(key, Object.freeze({ ...issue }));
  }
  const result = Object.freeze({
    members: Object.freeze([...unique.values()]),
    issues: Object.freeze([...diagnostics.values()]),
  });
  if (view)
    resultSources.set(result, {
      worlds: [...view.worlds],
      missingWorlds: view.missingWorlds?.slice(),
      mappings: view.mappings?.map(({ world, matrix }) => ({ world, matrix: { ...matrix } })),
    });
  return result;
}

export function resolveSemanticMembers(
  view: SemanticView,
  members: readonly SemanticReference[],
  captured: SemanticDependencies,
): SemanticResult {
  const issues = viewIssues(view);
  if (issues.length) return semanticResult([], issues, view);
  const result: SemanticTarget[] = [];
  for (const member of members) {
    const target = resolveSemanticReference(view, member, issues, captured);
    if (target) result.push(target);
  }
  return semanticResult(result, issues, view);
}

function dependencyToken(view: SemanticView, target: SemanticDependency): Token {
  const world = worldView(view, target.world);
  if (!world) return "missing";
  if (target.kind === "selection") {
    if (!world.document.selections?.some(({ id }) => id === target.id)) return "missing";
  } else if (!resolveSemanticTarget(view, target)) return "missing";
  return { generation: world.generation?.(target), lineage: world.lineage };
}

export function captureSemanticDependencies(
  view: SemanticView,
  references: Iterable<Reference<SemanticDependency>>,
): SemanticDependencies {
  const captured = new Map<string, Token>();
  for (const reference of references) {
    if (reference.binding === "name") continue;
    captured.set(semanticDependencyKey(reference.target), dependencyToken(view, reference.target));
    if (reference.onMissing?.kind === "remap") {
      const { target } = reference.onMissing;
      captured.set(semanticDependencyKey(target), dependencyToken(view, target));
    }
  }
  return captured;
}

export function resolveSemanticReference<D extends SemanticDependency>(
  view: SemanticView,
  reference: Reference<D>,
  issues: SemanticIssue[],
  captured?: SemanticDependencies,
): D | undefined {
  const matches = (target: D, invalidated?: true) => {
    const current = dependencyToken(view, target);
    if (current === "missing") return false;
    if (reference.binding === "name") return true;
    if (invalidated) return false;
    const prior = captured?.get(semanticDependencyKey(target));
    return (
      prior === undefined ||
      (prior !== "missing" &&
        prior.generation === current.generation &&
        prior.lineage === current.lineage)
    );
  };
  if (matches(reference.target, reference.invalidated)) return reference.target;
  const policy = reference.onMissing;
  if (policy?.kind === "remap") {
    if (matches(policy.target, reference.remapInvalidated)) return policy.target;
    issues.push({ kind: "invalidated", dependency: policy.target });
  }
  if (policy?.kind !== "omit") issues.push({ kind: "invalidated", dependency: reference.target });
}

const Coordinate = Schema.optionalKey(WorldId);
const SpatialOperandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("point"), world: Coordinate, point: PointSchema }),
  Schema.Struct({
    kind: Schema.Literal("polygon"),
    world: Coordinate,
    points: Schema.Array(PointSchema).check(
      Schema.isMinLength(3),
      Schema.isMaxLength(64),
      Schema.makeFilter(validPolygon),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("target"), reference: SemanticReferenceSchema }),
]);
type SpatialOperand = typeof SpatialOperandSchema.Type;
const TargetKind = Schema.Literals(["node", "relationship", "anchor", "path", "area"]);
const RelationshipType = Schema.Literals(["attachment", "alignment", "distribution"]);
const Leaf = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({ kind: Schema.Literal("world"), world: WorldId }),
  Schema.Struct({ kind: Schema.Literal("identity"), reference: SemanticReferenceSchema }),
  Schema.Struct({ kind: Schema.Literal("target-kind"), target: TargetKind }),
  Schema.Struct({ kind: Schema.Literal("type"), name: Key }),
  Schema.Struct({ kind: Schema.Literal("capability"), name: Key }),
  Schema.Struct({
    kind: Schema.Literal("hierarchy"),
    reference: referenceSchema(NodeTarget),
    relation: Schema.Literals(["parent", "child", "ancestor", "descendant", "sibling"]),
  }),
  Schema.Struct({ kind: Schema.Literal("selection"), reference: NamedSelectionReferenceSchema }),
  Schema.Struct({
    kind: Schema.Literal("connected"),
    reference: referenceSchema(NodeTarget),
    relationship: Schema.optionalKey(RelationshipType),
    depth: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    returns: Schema.optionalKey(Schema.Literals(["node", "relationship"])),
  }),
  Schema.Struct({ kind: Schema.Literals(["within", "intersects"]), operand: SpatialOperandSchema }),
  Schema.Struct({
    kind: Schema.Literal("near"),
    operand: SpatialOperandSchema,
    distance: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
]);
type SetExpression<L> =
  | L
  | Readonly<{ kind: "union" | "intersection"; terms: readonly SetExpression<L>[] }>
  | Readonly<{ kind: "exclude"; from: SetExpression<L>; without: SetExpression<L> }>;
export type SemanticExpression = SetExpression<typeof Leaf.Type>;
export const SemanticExpressionSchema: Schema.Codec<
  SemanticExpression,
  SetExpression<typeof Leaf.Encoded>
> = Schema.Union([
  Leaf,
  Schema.Struct({
    kind: Schema.Literals(["union", "intersection"]),
    terms: Schema.Array(Schema.suspend(() => SemanticExpressionSchema)).check(
      Schema.isMinLength(1),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("exclude"),
    from: Schema.suspend(() => SemanticExpressionSchema),
    without: Schema.suspend(() => SemanticExpressionSchema),
  }),
]);
const Order = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["authored", "identity"]),
    reverse: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("distance"),
    operand: SpatialOperandSchema,
    reverse: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("axis"),
    coordinate: Schema.Literals(["x", "y"]),
    space: Schema.Union([
      Schema.Struct({ kind: Schema.Literal("world"), world: WorldId }),
      Schema.Struct({ kind: Schema.Literal("local"), frame: referenceSchema(NodeTarget) }),
      Schema.Struct({ kind: Schema.Literal("comparison") }),
    ]),
    reverse: Schema.optionalKey(Schema.Boolean),
  }),
]);
export const SemanticQuerySchema = Schema.Struct({
  where: SemanticExpressionSchema,
  order: Schema.optionalKey(Order),
});
export type SemanticQuery = typeof SemanticQuerySchema.Type;

export const NamedSelectionSchema = Schema.Union([
  Schema.Struct({
    id: SelectionId,
    label: Schema.optionalKey(Schema.String),
    referenceEpoch: Schema.optionalKey(Revision),
    members: Schema.Array(SemanticReferenceSchema),
  }),
  Schema.Struct({
    id: SelectionId,
    label: Schema.optionalKey(Schema.String),
    referenceEpoch: Schema.optionalKey(Revision),
    query: SemanticQuerySchema,
    worlds: Schema.optionalKey(Schema.Array(WorldId).check(Schema.isMinLength(1))),
    mappings: Schema.optionalKey(Schema.Array(SemanticMappingSchema)),
  }),
]);
export type NamedSelection = typeof NamedSelectionSchema.Type;

type Evaluation = {
  view: SemanticView;
  sourceView: SemanticView;
  issues: SemanticIssue[];
  captured?: SemanticDependencies;
  activeSelections: Set<string>;
};
type Located = Readonly<{ geometry: SemanticGeometry; world?: WorldId }>;
type Plan = (evaluation: Evaluation) => readonly SemanticTarget[];
const referenceTarget = <T extends SemanticDependency>(
  evaluation: Evaluation,
  reference: Reference<T>,
) => resolveSemanticReference(evaluation.view, reference, evaluation.issues, evaluation.captured);

const namedPlans = new WeakMap<SemanticQuery, ReturnType<typeof compileDecoded>>();
function namedMembers(
  evaluation: Evaluation,
  reference: NamedSelectionReference,
): readonly SemanticTarget[] {
  const target = referenceTarget(evaluation, reference);
  if (!target) return [];
  const key = semanticDependencyKey(target);
  const { activeSelections, issues, view, sourceView } = evaluation;
  if (activeSelections.has(key)) {
    issues.push({ kind: "selection-cycle", dependency: target });
    return [];
  }
  const named = worldView(view, target.world)?.document.selections?.find(
    ({ id }) => id === target.id,
  );
  if (!named) return [];
  if ("members" in named) {
    const members: SemanticTarget[] = [];
    for (const member of named.members) {
      const identity = resolveSemanticReference(sourceView, member, issues);
      if (identity) members.push(identity);
    }
    return members;
  }
  let plan = namedPlans.get(named.query);
  if (!plan) {
    plan = compileDecoded(named.query);
    namedPlans.set(named.query, plan);
  }
  const requested = named.worlds ?? [target.world];
  const scoped = readSemanticView(
    { read: (world) => worldView(sourceView, world) },
    {
      worlds: requested,
      mappings:
        named.mappings ?? sourceView.mappings?.filter(({ world }) => requested.includes(world)),
    },
  );
  activeSelections.add(key);
  try {
    const result = plan.evaluate(scoped, undefined, activeSelections, sourceView);
    issues.push(...result.issues);
    return result.members;
  } finally {
    activeSelections.delete(key);
  }
}

export function evaluateNamedSelection(
  view: SemanticView,
  reference: NamedSelectionReference,
  captured?: SemanticDependencies,
): SemanticResult {
  const issues = viewIssues(view);
  if (issues.length) return semanticResult([], issues, view);
  const members = namedMembers(
    { view, sourceView: view, issues, captured, activeSelections: new Set() },
    reference,
  );
  return semanticResult(members, issues, view);
}

function mapQueryReferences(
  query: SemanticQuery,
  map: <D extends SemanticDependency>(reference: Reference<D>) => Reference<D>,
  domain?: (aspect: QueryDomain["aspect"], world?: WorldId) => void,
): SemanticQuery {
  const operand = (value: SpatialOperand): SpatialOperand => {
    if (value.kind !== "target") return value;
    const reference = map(value.reference);
    if (reference === value.reference) return value;
    return { ...value, reference };
  };
  const expression = (value: SemanticExpression): SemanticExpression => {
    switch (value.kind) {
      case "identity":
      case "hierarchy":
      case "connected":
      case "selection": {
        if (value.kind === "connected") {
          domain?.("relationships", value.reference.target.world);
          if (value.reference.onMissing?.kind === "remap")
            domain?.("relationships", value.reference.onMissing.target.world);
        }
        // Narrowing the spread and its dependent reference together preserves the variant.
        if (value.kind === "identity") {
          const reference = map(value.reference);
          if (reference !== value.reference) return { ...value, reference };
        } else if (value.kind === "selection") {
          const reference = map(value.reference);
          if (reference !== value.reference) return { ...value, reference };
        } else {
          const reference = map(value.reference);
          if (reference !== value.reference) return { ...value, reference };
        }
        return value;
      }
      case "near":
      case "within":
      case "intersects": {
        domain?.("geometry");
        if (value.operand.kind === "target") {
          domain?.("geometry", value.operand.reference.target.world);
          if (value.operand.reference.onMissing?.kind === "remap")
            domain?.("geometry", value.operand.reference.onMissing.target.world);
        }
        const mapped = operand(value.operand);
        if (mapped === value.operand) return value;
        return { ...value, operand: mapped };
      }
      case "union":
      case "intersection": {
        const terms = value.terms.map(expression);
        if (terms.every((term, i) => term === value.terms[i])) return value;
        return { ...value, terms };
      }
      case "exclude": {
        const from = expression(value.from);
        const without = expression(value.without);
        if (from === value.from && without === value.without) return value;
        return { ...value, from, without };
      }
      case "world":
        domain?.("identity", value.world);
        return value;
      default:
        domain?.("identity");
        return value;
    }
  };
  const where = expression(query.where);
  let order = query.order;
  if (order?.kind === "distance" || order?.kind === "axis") domain?.("geometry");
  if (order?.kind === "distance") {
    const mapped = operand(order.operand);
    if (mapped !== order.operand) order = { ...order, operand: mapped };
  }
  if (order?.kind === "axis" && order.space.kind === "local") {
    const frame = map(order.space.frame);
    if (frame !== order.space.frame) order = { ...order, space: { kind: "local", frame } };
  }
  if (where === query.where && order === query.order) return query;
  return { where, ...(order && { order }) };
}

export function invalidateNamedSelection(
  selection: NamedSelection,
  lost: Pick<ReadonlySet<string>, "has">,
): NamedSelection {
  const invalidate = <D extends SemanticDependency>(reference: Reference<D>): Reference<D> => {
    if (reference.binding === "name") return reference;
    const primary = !reference.invalidated && lost.has(semanticDependencyKey(reference.target));
    const fallback =
      !reference.remapInvalidated &&
      reference.onMissing?.kind === "remap" &&
      lost.has(semanticDependencyKey(reference.onMissing.target));
    if (primary && fallback) return { ...reference, invalidated: true, remapInvalidated: true };
    if (primary) return { ...reference, invalidated: true };
    if (fallback) return { ...reference, remapInvalidated: true };
    return reference;
  };
  if ("query" in selection) {
    const query = mapQueryReferences(selection.query, invalidate);
    if (query === selection.query) return selection;
    return { ...selection, query };
  }
  const members = selection.members.map(invalidate);
  if (members.every((member, i) => member === selection.members[i])) return selection;
  return { ...selection, members };
}

type QueryDomain = Readonly<{ world?: WorldId; aspect: "identity" | "geometry" | "relationships" }>;
function isNamedSelectionReference(
  reference: Reference<SemanticDependency>,
): reference is NamedSelectionReference {
  return reference.target.kind === "selection";
}

export function semanticQueryDependencies(query: SemanticQuery): Readonly<{
  domains: readonly QueryDomain[];
  references: readonly SemanticDependency[];
  selections: readonly NamedSelectionReference[];
}> {
  const domains = new Map<string, QueryDomain>();
  const references = new Map<string, SemanticDependency>();
  const selections: NamedSelectionReference[] = [];
  const add = (aspect: QueryDomain["aspect"], world?: WorldId) => {
    domains.set(JSON.stringify([world, aspect]), { world, aspect });
  };
  mapQueryReferences(
    query,
    (reference) => {
      if (isNamedSelectionReference(reference)) selections.push(reference);
      references.set(semanticDependencyKey(reference.target), reference.target);
      add("identity", reference.target.world);
      if (reference.onMissing?.kind === "remap") {
        const { target } = reference.onMissing;
        references.set(semanticDependencyKey(target), target);
        add("identity", target.world);
      }
      return reference;
    },
    add,
  );
  return { domains: [...domains.values()], references: [...references.values()], selections };
}

export function describeSelectionReads(
  view: SemanticView,
  reference: NamedSelectionReference,
): Readonly<{
  worlds: readonly WorldId[];
  geometry: readonly Readonly<{ world: WorldId; targets?: readonly SemanticTarget[] }>[];
  relationships: readonly WorldId[];
  named: readonly NamedSelectionReference[];
}> {
  const worlds = new Set<WorldId>();
  const geometry = new Set<WorldId>();
  const relationships = new Set<WorldId>();
  const named: NamedSelectionReference[] = [];
  const visited = new Set<string>();
  function visit(dependency: NamedSelectionReference) {
    named.push(dependency);
    const targets: NamedSelectionReference["target"][] = [];
    if (!dependency.invalidated) targets.push(dependency.target);
    if (dependency.onMissing?.kind === "remap" && !dependency.remapInvalidated)
      targets.push(dependency.onMissing.target);
    for (const target of targets) {
      worlds.add(target.world);
      const key = semanticDependencyKey(target);
      if (visited.has(key)) continue;
      visited.add(key);
      const record = worldView(view, target.world)?.document.selections?.find(
        ({ id }) => id === target.id,
      );
      if (!record) continue;
      if ("members" in record) {
        for (const member of record.members) {
          worlds.add(member.target.world);
          if (member.onMissing?.kind === "remap") worlds.add(member.onMissing.target.world);
        }
        continue;
      }
      const scope = record.worlds ?? [target.world];
      for (const world of scope) worlds.add(world);
      const reads = semanticQueryDependencies(record.query);
      for (const domain of reads.domains) {
        let searched = scope;
        if (domain.world) searched = [domain.world];
        for (const world of searched) {
          worlds.add(world);
          if (domain.aspect === "geometry") geometry.add(world);
          if (domain.aspect === "relationships") relationships.add(world);
        }
      }
      reads.selections.forEach(visit);
    }
  }
  visit(reference);
  return {
    worlds: [...worlds],
    geometry: [...geometry].map((world) => ({ world })),
    relationships: [...relationships],
    named,
  };
}

function locate(
  evaluation: Evaluation,
  operand: SpatialOperand,
  operation: SpatialOperation,
): Located | undefined {
  if (operand.kind !== "target") return { world: operand.world, geometry: operand };
  const target = referenceTarget(evaluation, operand.reference);
  if (!target) return;
  const geometry = resolveSemanticTarget(evaluation.view, target)?.geometry;
  if (geometry) return { world: target.world, geometry };
  evaluation.issues.push({ kind: "unsupported-geometry", operation, target });
}

export function mapSemanticGeometry(geometry: SemanticGeometry, matrix: Affine): SemanticGeometry {
  switch (geometry.kind) {
    case "point":
      return { kind: "point", point: applyAffine(matrix, geometry.point) };
    case "polygon":
      return {
        kind: "polygon",
        points: geometry.points.map((point) => applyAffine(matrix, point)),
      };
    default:
      return { ...geometry, matrix: appendAffine(matrix, geometry.matrix) };
  }
}

/** A lone World can be its own comparison frame; declared mappings otherwise apply exactly. */
export function semanticComparisonMatrix(view: SemanticView, world: WorldId): Affine | undefined {
  const mapping = view.mappings?.find((entry) => entry.world === world);
  if (mapping) return mapping.matrix;
  if (view.worlds.length === 1 && view.worlds[0]?.document.id === world && !view.mappings?.length)
    return identityAffine;
}

function inComparisonSpace(evaluation: Evaluation, located: Located): SemanticGeometry | undefined {
  const { view, issues } = evaluation;
  if (located.world === undefined) return located.geometry;
  const mapping = semanticComparisonMatrix(view, located.world);
  if (mapping) return mapSemanticGeometry(located.geometry, mapping);
  issues.push({ kind: "unmapped", world: located.world });
}

function compareGeometry(
  evaluation: Evaluation,
  operand: Located,
  target: SemanticTarget,
  compare: (left: SemanticGeometry, right: SemanticGeometry) => number,
  common: boolean,
  operation: SpatialOperation,
) {
  const geometry = resolveSemanticTarget(evaluation.view, target)?.geometry;
  if (!geometry) return Infinity;
  let left: SemanticGeometry | undefined = operand.geometry;
  let right: SemanticGeometry | undefined = geometry;
  if (operand.world !== target.world || common) {
    left = inComparisonSpace(evaluation, operand);
    right = inComparisonSpace(evaluation, { world: target.world, geometry });
  }
  if (!left || !right) return Infinity;
  const value = compare(left, right);
  if (Number.isFinite(value)) return value;
  evaluation.issues.push({ kind: "indeterminate-geometry", operation, target, operand: left.kind });
  return Infinity;
}

function nodeHierarchy(
  world: SemanticWorldView,
  source: NodeId,
  relation: Extract<typeof Leaf.Type, { kind: "hierarchy" }>["relation"],
) {
  const { nodes } = world.document;
  const parents = new Map(nodes.map(({ id, parent }) => [id, parent]));
  const ancestorOf = (ancestor: NodeId, child: NodeId) => {
    const visited = new Set<NodeId>();
    let parent = parents.get(child);
    while (parent && !visited.has(parent)) {
      if (parent === ancestor) return true;
      visited.add(parent);
      parent = parents.get(parent);
    }
    return false;
  };
  return nodes
    .filter(({ id, parent }) => {
      switch (relation) {
        case "parent":
          return id === parents.get(source);
        case "child":
          return parent === source;
        case "ancestor":
          return ancestorOf(id, source);
        case "descendant":
          return ancestorOf(source, id);
        case "sibling":
          return id !== source && parent === parents.get(source);
      }
    })
    .map(({ id }): SemanticTarget => ({ kind: "node", world: world.document.id, id }));
}

function connected(
  world: SemanticWorldView,
  source: NodeId,
  query: Extract<typeof Leaf.Type, { kind: "connected" }>,
): readonly SemanticTarget[] {
  const links = world.document.edges
    .filter(({ kind }) => !query.relationship || query.relationship === kind)
    .map((edge) => {
      let anchors = [];
      if (edge.kind === "distribution") anchors = [...edge.anchors];
      else anchors = [edge.a, edge.b];
      return { id: edge.id, nodes: anchors.map(({ node }) => node) };
    });
  const byNode = new Map<NodeId, (typeof links)[number][]>();
  for (const link of links) {
    for (const node of link.nodes) {
      const existing = byNode.get(node);
      if (existing) existing.push(link);
      else byNode.set(node, [link]);
    }
  }
  const visited = new Set([source]);
  const edges = new Set<RelationshipId>();
  let frontier = [source];
  for (let i = 0; frontier.length && i < (query.depth ?? Infinity); i++) {
    const next: NodeId[] = [];
    for (const id of frontier) {
      for (const link of byNode.get(id) ?? []) {
        if (edges.has(link.id)) continue;
        edges.add(link.id);
        for (const node of link.nodes) {
          if (visited.has(node)) continue;
          visited.add(node);
          next.push(node);
        }
      }
    }
    frontier = next;
  }
  const id = world.document.id;
  if (query.returns === "relationship")
    return [...edges].map((edge) => ({ kind: "relationship", world: id, id: edge }));
  visited.delete(source);
  return [...visited].map((node) => ({ kind: "node", world: id, id: node }));
}

const membersOf = (iterable: Iterable<SemanticTarget>) =>
  new Set([...iterable].map(semanticDependencyKey));
const literalOrder = (a: string, b: string) => Number(a > b) - Number(a < b);
const byIdentity = (a: SemanticTarget, b: SemanticTarget) =>
  literalOrder(a.world, b.world) || literalOrder(a.kind, b.kind) || literalOrder(a.id, b.id);

type AxisOrder = Extract<typeof Order.Type, { kind: "axis" }>;
function axisPosition(
  evaluation: Evaluation,
  target: SemanticTarget,
  space: AxisOrder["space"],
  frameWorld: WorldId | undefined,
  inverse: Affine | undefined,
): Point | undefined {
  const geometry = resolveSemanticTarget(evaluation.view, target)?.geometry;
  if (geometry?.kind !== "point") {
    evaluation.issues.push({ kind: "unsupported-geometry", operation: "axis", target });
    return;
  }
  if (space.kind === "comparison") {
    const located = inComparisonSpace(evaluation, { world: target.world, geometry });
    if (located?.kind === "point") return located.point;
    return;
  }
  if (frameWorld !== target.world) {
    evaluation.issues.push({ kind: "unmapped", world: target.world });
    return;
  }
  if (inverse) return applyAffine(inverse, geometry.point);
  return geometry.point;
}

function compile(expression: SemanticExpression): Plan {
  switch (expression.kind) {
    case "all":
      return ({ view }) => semanticTargets(view);
    case "world":
      return ({ view }) => semanticTargets(view).filter(({ world }) => world === expression.world);
    case "target-kind":
      return ({ view }) => semanticTargets(view).filter(({ kind }) => kind === expression.target);
    case "type":
      return ({ view }) =>
        semanticTargets(view).filter((target) => {
          const found = resolveSemanticTarget(view, target);
          if (found?.kind === "node" || found?.kind === "relationship")
            return found.record.kind === expression.name;
          return target.kind === expression.name;
        });
    case "capability":
      return ({ view }) =>
        semanticTargets(view).filter((target) => {
          const found = resolveSemanticTarget(view, target);
          const world = worldView(view, target.world);
          if (world?.capabilities?.(target).includes(expression.name)) return true;
          switch (expression.name) {
            case "position":
              return found?.geometry?.kind === "point";
            case "hierarchy":
              return target.kind === "node";
            case "connectivity":
              return target.kind === "node" || target.kind === "relationship";
            case "path":
              return found?.geometry?.kind === "path";
            case "area":
              return found?.geometry?.kind === "area";
            default:
              return false;
          }
        });
    case "identity":
      return (evaluation) => {
        const target = referenceTarget(evaluation, expression.reference);
        if (target) return [target];
        return [];
      };
    case "selection":
      return (evaluation) => namedMembers(evaluation, expression.reference);
    case "hierarchy":
    case "connected":
      return (evaluation) => {
        const target = referenceTarget(evaluation, expression.reference);
        if (!target) return [];
        const world = worldView(evaluation.view, target.world)!;
        if (expression.kind === "connected") return connected(world, target.id, expression);
        return nodeHierarchy(world, target.id, expression.relation);
      };
    case "union": {
      const plans = expression.terms.map(compile);
      return (evaluation) => plans.flatMap((plan) => plan(evaluation));
    }
    case "intersection": {
      const [first, ...others] = expression.terms.map(compile);
      return (evaluation) => {
        const members = first?.(evaluation) ?? [];
        const sets = others.map((plan) => membersOf(plan(evaluation)));
        return members.filter((target) =>
          sets.every((set) => set.has(semanticDependencyKey(target))),
        );
      };
    }
    case "exclude": {
      const from = compile(expression.from);
      const without = compile(expression.without);
      return (evaluation) => {
        const start = evaluation.issues.length;
        const excluded = membersOf(without(evaluation));
        for (const issue of evaluation.issues.slice(start)) {
          if (!("target" in issue) || !issue.target) return [];
          excluded.add(semanticTargetKey(issue.target));
        }
        return from(evaluation).filter((target) => !excluded.has(semanticDependencyKey(target)));
      };
    }
    case "within":
    case "intersects":
    case "near": {
      return (evaluation) => {
        const operand = locate(evaluation, expression.operand, expression.kind);
        if (!operand) return [];
        const compare = (left: SemanticGeometry, right: SemanticGeometry) => {
          switch (expression.kind) {
            case "near":
              return geometryDistance(left, right);
            case "within": {
              const inside = geometryContains(left, right);
              if (inside === undefined) return NaN;
              return Number(!inside);
            }
            case "intersects": {
              const intersects = geometryIntersects(left, right);
              if (intersects === undefined) return NaN;
              return Number(!intersects);
            }
          }
        };
        let limit = 0;
        if (expression.kind === "near") limit = expression.distance;
        return semanticTargets(evaluation.view).filter(
          (target) =>
            compareGeometry(
              evaluation,
              operand,
              target,
              compare,
              !!evaluation.view.mappings?.length,
              expression.kind,
            ) <= limit,
        );
      };
    }
  }
}

function viewIssues(view: SemanticView): SemanticIssue[] {
  const issues: SemanticIssue[] = (view.missingWorlds ?? []).map((world) => ({
    kind: "missing-world",
    world,
  }));
  const worlds = new Set<WorldId>();
  for (const { document } of view.worlds) {
    if (worlds.has(document.id)) issues.push({ kind: "duplicate-world", world: document.id });
    worlds.add(document.id);
  }
  const mappings = new Set<WorldId>();
  for (const { world, matrix } of view.mappings ?? []) {
    if (mappings.has(world) || !worlds.has(world) || !invertAffine(matrix))
      issues.push({ kind: "invalid-mapping", world });
    mappings.add(world);
  }
  return issues;
}

export class SemanticQueryRejected extends Schema.TaggedError<
  SemanticQueryRejected,
  { readonly brand: unique symbol }
>()("FinalBeast/SemanticQuery/Rejected", {
  issue: Schema.String,
}) {}

export type CompiledSemanticQuery<T extends SemanticTarget = SemanticTarget> = Readonly<{
  evaluate: (view: SemanticView) => SemanticResult<T>;
  /** Fixes exact dependencies, while predicates and result membership remain live. */
  bind: (view: SemanticView) => (next: SemanticView) => SemanticResult<T>;
}>;

const decode = Schema.decodeUnknownResult(SemanticQuerySchema);
const formatIssue = SchemaIssue.makeFormatterDefault();
export function compileSemanticQuery<K extends SemanticTargetKind>(source: {
  readonly where: { readonly kind: "target-kind"; readonly target: K };
  readonly order?: typeof Order.Encoded;
}): CompiledSemanticQuery<Extract<SemanticTarget, { kind: K }>> | SemanticQueryRejected;
export function compileSemanticQuery(
  source: unknown,
): CompiledSemanticQuery | SemanticQueryRejected;
export function compileSemanticQuery(
  source: unknown,
): CompiledSemanticQuery | SemanticQueryRejected {
  const decoded = decode(source, { onExcessProperty: "error" });
  if (decoded._tag === "Failure")
    return new SemanticQueryRejected({ issue: formatIssue(decoded.failure.issue) });
  return compileDecoded(decoded.success);
}

function compileDecoded({ where, order }: SemanticQuery) {
  const references: Reference<SemanticDependency>[] = [];
  const plan = compile(where);
  mapQueryReferences({ where, order }, (reference) => {
    references.push(reference);
    return reference;
  });
  const evaluate = (
    view: SemanticView,
    captured?: SemanticDependencies,
    activeSelections = new Set<string>(),
    sourceView = view,
  ): SemanticResult => {
    const issues = viewIssues(view);
    if (issues.length) return semanticResult([], issues, view);
    const evaluation: Evaluation = { view, sourceView, issues, captured, activeSelections };
    const members = [...semanticResult(plan(evaluation), []).members];
    let direction = 1;
    if (order?.reverse) direction = -1;
    switch (order?.kind) {
      case "identity":
        members.sort((a, b) => direction * byIdentity(a, b));
        break;
      case "axis": {
        const { space, coordinate } = order;
        let world: WorldId | undefined;
        let inverse: Affine | undefined;
        if (space.kind === "world") world = space.world;
        if (space.kind === "local") {
          const frame = referenceTarget(evaluation, space.frame);
          if (!frame) return semanticResult([], issues, view);
          world = frame.world;
          const entry = worldView(view, world);
          const matrix = entry && pose(entry, frame.id);
          inverse = matrix && invertAffine(matrix);
          if (!inverse) {
            issues.push({ kind: "indeterminate-geometry", operation: "axis", target: frame });
            return semanticResult([], issues, view);
          }
        }
        const located = members.flatMap((target) => {
          const at = axisPosition(evaluation, target, space, world, inverse);
          if (!at) return [];
          if (Number.isFinite(at[coordinate])) return [{ target, position: at[coordinate] }];
          issues.push({ kind: "indeterminate-geometry", operation: "axis", target });
          return [];
        });
        located.sort(
          (a, b) => direction * (a.position - b.position) || byIdentity(a.target, b.target),
        );
        return semanticResult(
          located.map(({ target }) => target),
          issues,
          view,
        );
      }
      case "distance": {
        const operand = locate(evaluation, order.operand, "distance");
        if (!operand) return semanticResult([], issues, view);
        const measured = members.map((target) => ({
          target,
          gap: compareGeometry(
            evaluation,
            operand,
            target,
            geometryDistance,
            view.worlds.length > 1 || !!view.mappings?.length,
            "distance",
          ),
        }));
        measured.sort((a, b) => {
          if (!Number.isFinite(a.gap)) {
            if (Number.isFinite(b.gap)) return 1;
            return byIdentity(a.target, b.target);
          }
          if (!Number.isFinite(b.gap)) return -1;
          return direction * (a.gap - b.gap) || byIdentity(a.target, b.target);
        });
        return semanticResult(
          measured.map(({ target }) => target),
          issues,
          view,
        );
      }
      case "authored": {
        const authored = new Map(
          semanticTargets(view).map((target, i) => [semanticDependencyKey(target), i]),
        );
        members.sort(
          (a, b) =>
            direction *
            ((authored.get(semanticDependencyKey(a)) ?? 0) -
              (authored.get(semanticDependencyKey(b)) ?? 0)),
        );
        break;
      }
    }
    return semanticResult(members, issues, view);
  };
  return Object.freeze({
    evaluate,
    bind: (view: SemanticView) => {
      const captured = captureSemanticDependencies(view, references);
      return (next: SemanticView) => evaluate(next, captured);
    },
  });
}

export type SemanticReadScope = Readonly<{
  worlds: readonly WorldId[];
  mappings?: readonly SemanticMapping[];
}>;
export type SemanticReader = Readonly<{
  read: (world: WorldId) => SemanticWorldView | undefined;
  observe: (world: WorldId, receive: () => void) => () => void;
}>;

export function readSemanticView(
  reader: Pick<SemanticReader, "read">,
  scope: SemanticReadScope,
): SemanticView {
  const worlds: SemanticWorldView[] = [];
  const missingWorlds: WorldId[] = [];
  for (const world of scope.worlds) {
    const snapshot = reader.read(world);
    if (snapshot?.document.id === world) worlds.push(snapshot);
    else missingWorlds.push(world);
  }
  return { worlds, mappings: scope.mappings, missingWorlds };
}

/** Register before delivery; each publication reads all Worlds, never a stale event payload. */
export function subscribeSemanticQuery(
  reader: SemanticReader,
  scope: SemanticReadScope,
  query: CompiledSemanticQuery,
  receive: (result: SemanticResult, change: SemanticQueryChange) => void,
): () => void {
  const fixed = Object.freeze({
    worlds: Object.freeze([...new Set(scope.worlds)]),
    mappings: scope.mappings?.map(({ world, matrix }) => ({ world, matrix: { ...matrix } })),
  });
  const initial = readSemanticView(reader, fixed);
  const evaluate = query.bind(initial);
  let current = initial;
  let previous = semanticResult<SemanticTarget>([], []);
  let active = true;
  let ready = false;
  const deliver = () => {
    const result = evaluate(current);
    const prior = membersOf(previous.members);
    const keys = membersOf(result.members);
    const left = previous.members.filter((member) => keys.has(semanticTargetKey(member)));
    const right = result.members.filter((member) => prior.has(semanticTargetKey(member)));
    const change = Object.freeze({
      added: Object.freeze(
        result.members.filter((member) => !prior.has(semanticTargetKey(member))),
      ),
      removed: Object.freeze(
        previous.members.filter((member) => !keys.has(semanticTargetKey(member))),
      ),
      reordered: left.some(
        (member, index) => semanticTargetKey(member) !== semanticTargetKey(right[index]!),
      ),
      validityChanged: JSON.stringify(previous.issues) !== JSON.stringify(result.issues),
      sources: Object.freeze(
        current.worlds.map(({ document, revision, tick }) =>
          Object.freeze({ world: document.id, revision, tick }),
        ),
      ),
    });
    previous = result;
    receive(result, change);
  };
  const notify = () => {
    if (!active || !ready) return;
    const next = readSemanticView(reader, fixed);
    if (
      next.worlds.length === current.worlds.length &&
      next.worlds.every((world, i) => world === current.worlds[i])
    )
      return;
    current = next;
    deliver();
  };
  const disposers: (() => void)[] = [];
  const dispose = () => {
    if (!active) return;
    active = false;
    let failed = false;
    let failure: unknown;
    for (const unsubscribe of disposers) {
      try {
        unsubscribe();
      } catch (error) {
        failed = true;
        failure = error;
      }
    }
    if (failed) throw failure;
  };
  try {
    for (const world of fixed.worlds) disposers.push(reader.observe(world, notify));
    current = readSemanticView(reader, fixed);
    ready = true;
    deliver();
  } catch (error) {
    try {
      dispose();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Semantic subscription setup and cleanup failed",
      );
    }
    throw error;
  }
  return dispose;
}

export type SemanticQueryChange = Readonly<{
  added: readonly SemanticTarget[];
  removed: readonly SemanticTarget[];
  reordered: boolean;
  validityChanged: boolean;
  sources: readonly Readonly<{ world: WorldId; revision?: Revision; tick?: RuntimeTick }>[];
}>;
