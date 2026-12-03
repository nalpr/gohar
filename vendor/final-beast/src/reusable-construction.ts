import {
  nodeId,
  relationshipId,
  allocation,
  Allocation,
  DefinitionRef,
  InstanceId,
  NodeId,
  reusableRootNode,
} from "./contracts";
import { Data, Schema } from "effect";
import {
  compileParameters,
  ParameterDefinition,
  ParameterExpression,
  ParameterOverrides,
  ParameterRejected,
} from "./construction-parameters";
import {
  ConstructionRecords,
  SpatialAnchor,
  SpatialId,
  SpatialPosition,
} from "./construction-records";
import { anchorsOf, localFrame, mapEdge } from "./constraints";
import { PointSchema } from "./spatial-affine";
import { compilePathRun, PathRunDefinitionSchema, runKey, sameShape } from "./path-run";
import { transformAt, zero } from "./spatial-affine";

const anchored = Schema.Struct({ id: SpatialId, anchor: SpatialAnchor });
export const ReusableDefinition = Schema.Struct({
  ...DefinitionRef.fields,
  parameters: ParameterDefinition,
  construction: ConstructionRecords,
  children: Schema.Array(
    Schema.Struct({
      slot: SpatialId,
      definition: DefinitionRef,
      parent: Schema.NullOr(NodeId),
      pose: SpatialPosition,
      bindings: Schema.Record(SpatialId, ParameterExpression),
    }),
  ),
  pathExtents: Schema.Array(
    Schema.Struct({
      frame: NodeId,
      run: PathRunDefinitionSchema,
      extent: ParameterExpression,
    }),
  ),
  repeat: Schema.optionalKey(
    Schema.Struct({
      frame: NodeId,
      kind: SpatialId,
      step: PointSchema,
      count: ParameterExpression,
      max: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
      // If present, expose an origin anchor at each repeat slot using its frame as scope.
      anchor: Schema.optionalKey(SpatialId),
    }),
  ),
  anchors: Schema.Array(anchored),
});
const instanceSchema = Schema.Struct({
  id: InstanceId,
  definition: DefinitionRef,
  overrides: ParameterOverrides,
  nextMember: Allocation,
  members: Schema.Array(Schema.Struct({ key: SpatialId, serial: Allocation })),
  placements: Schema.Array(NodeId),
});
const DetachedRecord = Schema.Struct({
  root: InstanceId,
  ids: Schema.Array(Schema.String),
  /** Provenance of the ended definition dependency, retained for audit and re-adoption. */
  ended: Schema.optionalKey(
    Schema.Struct({ definition: DefinitionRef, overrides: ParameterOverrides }),
  ),
});
export const ReusableRecordsSchema = Schema.Struct({
  definitions: Schema.Array(ReusableDefinition),
  instances: Schema.Array(instanceSchema),
  /**
   * Roots whose exact members are retained as ordinary records. A legacy bare
   * root string still opens, but retains no editable members.
   */
  detached: Schema.optionalKey(Schema.Array(Schema.Union([InstanceId, DetachedRecord]))),
});
export type DetachedRecord = typeof DetachedRecord.Type;
export const ReusableCommand = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("instantiate"),
    id: InstanceId,
    definition: DefinitionRef,
    definitions: Schema.Array(ReusableDefinition),
    parent: Schema.NullOr(NodeId),
    pose: SpatialPosition,
    overrides: ParameterOverrides,
  }),
  Schema.Struct({
    kind: Schema.Literal("parameters"),
    id: InstanceId,
    changes: Schema.Array(
      Schema.Union([
        Schema.Struct({ kind: Schema.Literal("set"), id: SpatialId, value: Schema.Finite }),
        Schema.Struct({ kind: Schema.Literal("reset"), id: SpatialId }),
      ]),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("detach"), id: InstanceId }),
  Schema.Struct({
    kind: Schema.Literal("extract"),
    id: InstanceId,
    definition: DefinitionRef,
    mode: Schema.Literals(["preserve", "link"]),
    parameters: ParameterDefinition,
    anchors: Schema.Array(anchored),
    children: Schema.Array(
      Schema.Struct({
        slot: SpatialId,
        definition: DefinitionRef,
        parent: Schema.NullOr(NodeId),
        pose: SpatialPosition,
        bindings: Schema.Record(SpatialId, ParameterExpression),
      }),
    ),
    pathExtents: Schema.Array(
      Schema.Struct({
        frame: NodeId,
        run: PathRunDefinitionSchema,
        extent: ParameterExpression,
      }),
    ),
    repeat: Schema.optionalKey(
      Schema.Struct({
        frame: NodeId,
        kind: SpatialId,
        step: PointSchema,
        count: ParameterExpression,
        max: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 64 })),
        anchor: Schema.optionalKey(SpatialId),
      }),
    ),
  }),
]);
export type ReusableDefinition = typeof ReusableDefinition.Type;
export type ReusableRecords = typeof ReusableRecordsSchema.Type;
/** Decode either the current detached record or the legacy bare root string. */
export function detachedRecords(records: ReusableRecords | undefined): readonly DetachedRecord[] {
  return (records?.detached ?? []).map((entry) =>
    typeof entry === "string" ? { root: entry as InstanceId, ids: [] } : entry,
  );
}
export type ReusableCommand = typeof ReusableCommand.Type;
type Instance = typeof instanceSchema.Type;
type Vocabulary = typeof ConstructionRecords.Type;
type Node = Vocabulary["nodes"][number];
type Edge = Vocabulary["edges"][number];
type Path = Vocabulary["paths"][number];
type Anchor = typeof SpatialAnchor.Type;
type Slot = readonly string[];
type WorldRecords = Vocabulary &
  Readonly<{
    pathRuns?: { readonly instances: readonly { readonly frame: string }[] };
    entrances: readonly { readonly object: string }[];
  }>;

export class ReusableRejected extends Data.TaggedError("ReusableRejected")<{
  readonly reason:
    | "schema"
    | "identity"
    | "dependency"
    | "parameter"
    | "managed"
    | "reference"
    | "mismatch"
    | "path"
    | "limit"
    | "constraint";
  readonly ids: readonly string[];
  readonly parameter?: ParameterRejected;
}> {}
export const reusableFailure = (reason: ReusableRejected["reason"], ...ids: string[]) =>
  new ReusableRejected({ reason, ids });
const atParameter = (ids: readonly string[], parameter: ParameterRejected) =>
  new ReusableRejected({ reason: "parameter", ids, parameter });
const options = { onExcessProperty: "error" } as const;
const decodeCommand = Schema.decodeUnknownResult(ReusableCommand);
const decodeGrant = Schema.decodeUnknownResult(Schema.Array(SpatialId));
const refKey = ({ id, version }: Pick<DefinitionRef, "id" | "version">) => runKey(id, version);
const keyOf = (...parts: readonly unknown[]) => JSON.stringify(parts);
const prefix = "@reusable/";
export const isReusableMemberId = (id: string) => id.startsWith(prefix);
export type ReusableMemberRef = Readonly<{
  root: string;
  slot: readonly string[];
  kind: "node" | "instance" | "serial" | "edge";
  local: string | number | null;
}>;
/** Recover the owning instance and slot encoded in a materialized member identity. */
export function reusableMemberRef(id: string): ReusableMemberRef | undefined {
  if (!isReusableMemberId(id)) return;
  try {
    const value: unknown = JSON.parse(id.slice(prefix.length));
    if (!Array.isArray(value) || value.length !== 4) return;
    const [root, slot, kind, local] = value;
    if (typeof root !== "string" || !Array.isArray(slot)) return;
    if (slot.some((entry) => typeof entry !== "string")) return;
    if (kind !== "node" && kind !== "instance" && kind !== "serial" && kind !== "edge") return;
    if (local !== null && typeof local !== "string" && typeof local !== "number") return;
    return { root, slot: slot as string[], kind, local };
  } catch {
    return;
  }
}
const detachedRoots = (records: ReusableRecords) =>
  new Set<string>(detachedRecords(records).map(({ root }) => root));
/** Only the exact members recorded at detach are ordinary; the rest of the namespace stays reserved. */
export function isDetachedMember(records: ReusableRecords, id: string) {
  const ref = reusableMemberRef(id);
  if (!ref) return false;
  return detachedRecords(records).some(
    (entry) => entry.root === ref.root && entry.ids.includes(id),
  );
}
const member = (
  root: string,
  slot: Slot,
  kind: "node" | "instance" | "serial" | "edge",
  id?: string | number,
) => prefix + keyOf(root, slot, kind, id ?? null);
const tagged = <T>(value: T) => JSON.stringify(value);
const hasDuplicates = (ids: readonly string[]) => new Set(ids).size !== ids.length;
const freeze = <T>(value: T): T => {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
};
const pointsEqual = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  a.x === b.x && a.y === b.y;
const anchorKey = ({ node, scope, point }: Anchor) => keyOf(node, scope, point.x, point.y);
function edgeKey(edge: Edge) {
  const anchors = anchorsOf(edge).map(anchorKey);
  if (edge.kind === "attachment") return keyOf(edge.kind, anchors);
  const { axis } = edge;
  const space = [axis.kind, axis.coordinate, axis.kind === "local" ? axis.frame : null];
  return edge.kind === "alignment"
    ? keyOf(edge.kind, anchors, space)
    : keyOf(
        edge.kind,
        anchors,
        space,
        edge.spacing.kind,
        edge.spacing.kind === "fixed" ? edge.spacing.gaps : null,
      );
}
const extentType = ({ extent }: typeof PathRunDefinitionSchema.Type) => ({
  kind: "number" as const,
  min: extent.min,
  max: extent.max,
});
type ParameterPlan = Exclude<ReturnType<typeof compileParameters>, ParameterRejected>;
type Binding = Exclude<ReturnType<ParameterPlan["expression"]>, ParameterRejected>;
type DefinitionPlan = Readonly<{
  authored: ReusableDefinition;
  parameters: ParameterPlan;
  extents: ReadonlyMap<string, { run: typeof PathRunDefinitionSchema.Type; binding: Binding }>;
  children: readonly {
    plan: DefinitionPlan;
    authored: ReusableDefinition["children"][number];
    bindings: ReadonlyMap<string, Binding>;
  }[];
  repeat?: Binding;
}>;

function compileLibrary(
  definitions: ReusableRecords["definitions"],
  previous?: ReadonlyMap<string, DefinitionPlan>,
) {
  const source = new Map(definitions.map((entry) => [refKey(entry), entry]));
  if (source.size !== definitions.length) return reusableFailure("identity", "definitions");
  const done = new Map(previous);
  const stack = new Set<string>();
  function compile(key: string): DefinitionPlan | ReusableRejected {
    const existing = done.get(key);
    if (existing) return existing;
    if (stack.has(key)) return reusableFailure("dependency", ...stack, key);
    if (stack.size >= 16) return reusableFailure("limit", ...stack, key);
    const authored = source.get(key);
    if (!authored) return reusableFailure("dependency", ...stack, key);
    stack.add(key);
    const parameters = compileParameters(authored.parameters);
    if (parameters instanceof ParameterRejected) return atParameter([key], parameters);
    const { nodes, paths, edges } = authored.construction;
    const ordinary = new Set(nodes.map(({ id }) => id));
    const all = [...ordinary, ...paths.flatMap(({ anchors }) => anchors.map(({ id }) => id))];
    const known = new Set(all);
    if (
      ordinary.size !== nodes.length ||
      known.size !== all.length ||
      hasDuplicates(paths.map(({ frame }) => frame)) ||
      hasDuplicates(authored.children.map(({ slot }) => slot)) ||
      hasDuplicates(authored.anchors.map(({ id }) => id)) ||
      hasDuplicates(edges.map(({ id }) => id))
    )
      return reusableFailure("identity", key);
    const parents = new Map(nodes.map(({ id, parent }) => [id, parent]));
    const ordered = new Set<string>();
    // Ordinary sibling order is authored. Require parents to precede children so
    // mounting does not need to reorder siblings or create provisional parents.
    for (const { id, parent } of nodes) {
      if (parent !== null && !ordered.has(parent))
        return reusableFailure("reference", key, id, parent);
      ordered.add(id);
    }
    const pathParents = new Map(
      paths.flatMap(({ frame, anchors }) => anchors.map(({ id }) => [id, frame] as const)),
    );
    const goodAnchor = ({ node, scope }: Anchor) => {
      if (!known.has(node) || !ordinary.has(scope)) return false;
      for (
        let at: string | null = node;
        at !== null;
        at = parents.get(nodeId(at)) ?? pathParents.get(nodeId(at)) ?? null
      )
        if (at === scope) return true;
      return false;
    };
    for (const { key: id, valid } of [
      ...paths.map(({ frame }) => ({ key: frame, valid: ordinary.has(frame) })),
      ...edges.map((edge) => ({
        key: edgeKey(edge),
        valid:
          anchorsOf(edge).every(goodAnchor) &&
          (localFrame(edge) === undefined || ordinary.has(localFrame(edge)!)),
      })),
      ...authored.anchors.map(({ id, anchor }) => ({ key: id, valid: goodAnchor(anchor) })),
      ...authored.children.map(({ slot, parent }) => ({
        key: slot,
        valid: parent === null || parents.has(parent),
      })),
    ])
      if (!valid) return reusableFailure("reference", key, id);
    const extents = new Map<
      string,
      { run: typeof PathRunDefinitionSchema.Type; binding: Binding }
    >();
    for (const { frame, run, extent } of authored.pathExtents) {
      const path = paths.find((path) => path.frame === frame);
      const baseline = compilePathRun(run);
      if (
        !path ||
        extents.has(frame) ||
        baseline instanceof Error ||
        !sameShape(path.spec, baseline)
      )
        return reusableFailure("path", key, frame);
      const binding = parameters.expression(extent, extentType(run), frame);
      if (binding instanceof ParameterRejected) return atParameter([key, frame], binding);
      extents.set(frame, { run, binding });
    }
    let repeat: Binding | undefined;
    if (authored.repeat) {
      const spec = authored.repeat;
      if (
        !ordinary.has(spec.frame) ||
        (spec.anchor !== undefined && authored.anchors.some(({ id }) => id === spec.anchor))
      )
        return reusableFailure("reference", key, spec.frame);
      const count = parameters.expression(
        spec.count,
        { kind: "integer", min: 0, max: spec.max },
        spec.frame,
      );
      if (count instanceof ParameterRejected) return atParameter([key, spec.frame], count);
      repeat = count;
    }
    const children = [];
    for (const child of authored.children) {
      const plan = compile(refKey(child.definition));
      if (plan instanceof ReusableRejected) return plan;
      const bindings = new Map<string, Binding>();
      for (const [name, expression] of Object.entries(child.bindings)) {
        const type = plan.parameters.publicType(name);
        if (!type) return reusableFailure("parameter", key, child.slot, name);
        const binding = parameters.expression(expression, type, name);
        if (binding instanceof ParameterRejected) return atParameter([key, child.slot], binding);
        bindings.set(name, binding);
      }
      children.push({ plan, authored: child, bindings });
    }
    stack.delete(key);
    const plan = { authored, parameters, extents, children, repeat };
    done.set(key, plan);
    return plan;
  }
  for (const key of source.keys()) {
    const result = compile(key);
    if (result instanceof ReusableRejected) return result;
  }
  return done;
}

type PathExtent = Readonly<{ value: number; spec: Path["spec"] }>;
type ResolvedOccurrence = Readonly<{
  overrides: ParameterOverrides;
  values: Exclude<ReturnType<ParameterPlan["evaluate"]>, ParameterRejected>;
}>;
const sameOverrides = (a: ParameterOverrides, b: ParameterOverrides) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => Object.hasOwn(b, key) && b[key] === value);
type ReusableLayout = Readonly<{
  instance: Instance;
  nodes: readonly Node[];
  paths: readonly Path[];
  drivenPaths: ReadonlySet<string>;
  edges: readonly Edge[];
  named: ReadonlyMap<string, Anchor>;
  extents: ReadonlyMap<string, PathExtent>;
  repeatIds: ReadonlySet<string>;
  placementScopes: ReadonlySet<string>;
  occurrences: ReadonlyMap<string, ResolvedOccurrence>;
}>;
function planLayout(
  plan: DefinitionPlan,
  instance: Instance,
  restore: boolean,
  previous?: ReusableLayout,
): ReusableLayout | ReusableRejected {
  const { id: root } = instance;
  const entries = new Map(instance.members.map(({ key, serial }) => [key, serial]));
  if (
    instance.members.length !== entries.size ||
    hasDuplicates(instance.members.map(({ serial }) => String(serial))) ||
    [...entries.values()].some(
      (serial) => !Number.isSafeInteger(serial) || serial >= instance.nextMember,
    ) ||
    !Number.isSafeInteger(instance.nextMember)
  )
    return reusableFailure("identity", root, "member allocation");
  const nodes: Node[] = [];
  const paths: Path[] = [];
  const drivenPaths = new Set<string>();
  const edges: Edge[] = [];
  const named = new Map<string, Anchor>();
  const declaredScopes = new Set<string>();
  const extents = new Map<string, PathExtent>();
  const repeatIds = new Set<string>();
  const occurrences = new Map<string, ResolvedOccurrence>();
  const members: Instance["members"][number][] = [];
  let nextMember: number = instance.nextMember;
  function visit(
    plan: DefinitionPlan,
    slot: Slot,
    parent: NodeId,
    overrides: ParameterOverrides,
  ): ReusableRejected | undefined {
    const loc = [root, ...slot];
    const occurrence = keyOf(slot);
    const resolved = previous?.occurrences.get(occurrence);
    const values =
      resolved && sameOverrides(resolved.overrides, overrides)
        ? resolved.values
        : plan.parameters.evaluate(overrides);
    if (values instanceof ParameterRejected) return atParameter(loc, values);
    occurrences.set(occurrence, { overrides, values });
    const id = (local: NodeId) => nodeId(member(root, slot, "node", local));
    const at = (reference: NodeId | null) => (reference === null ? parent : id(reference));
    const anchor = (a: Anchor): Anchor => ({
      node: id(a.node),
      scope: id(a.scope),
      point: a.point,
    });
    for (const node of plan.authored.construction.nodes)
      nodes.push({ ...node, id: id(node.id), parent: at(node.parent) });
    for (const path of plan.authored.construction.paths) {
      const frame = id(path.frame);
      const target = plan.extents.get(path.frame);
      let spec = path.spec;
      if (target) {
        const value = target.binding.evaluate(values);
        if (value instanceof ParameterRejected) return atParameter(loc, value);
        const prior = previous?.extents.get(frame);
        const result = prior?.value === value ? prior.spec : compilePathRun(target.run, value);
        if (result instanceof Error)
          return reusableFailure("path", ...loc, path.frame, result.reason);
        spec = result;
        extents.set(frame, { value, spec });
        if (!sameShape(path.spec, spec)) drivenPaths.add(frame);
      }
      const anchors = path.anchors.map((a) => ({ ...a, id: id(a.id) }));
      paths.push({ frame, spec, anchors });
    }
    for (const edge of plan.authored.construction.edges)
      edges.push({
        ...mapEdge(edge, anchor, (axis) =>
          axis.kind === "local" ? { ...axis, frame: id(axis.frame) } : axis,
        ),
        id: relationshipId(member(root, slot, "edge", edge.id)),
      });
    for (const entry of plan.authored.anchors) {
      const exposed = anchor(entry.anchor);
      named.set(keyOf(slot, entry.id, null), exposed);
      declaredScopes.add(exposed.scope);
    }
    const repeat = plan.authored.repeat;
    if (plan.repeat && repeat) {
      const count = plan.repeat.evaluate(values);
      if (count instanceof ParameterRejected) return atParameter(loc, count);
      const scope = id(repeat.frame);
      if (repeat.anchor !== undefined) declaredScopes.add(scope);
      for (let index = 0; index < count; index++) {
        const key = keyOf(slot, index);
        let serial = entries.get(key);
        if (serial === undefined) {
          if (restore) return reusableFailure("mismatch", ...loc, key);
          if (nextMember >= Number.MAX_SAFE_INTEGER) return reusableFailure("limit", ...loc, key);
          serial = allocation(nextMember++);
        }
        members.push({ key, serial });
        const node = nodeId(member(root, slot, "serial", serial));
        nodes.push({
          id: node,
          kind: repeat.kind,
          parent: scope,
          pose: transformAt(repeat.step.x * index, repeat.step.y * index),
        });
        repeatIds.add(node);
        if (repeat.anchor !== undefined)
          named.set(keyOf(slot, repeat.anchor, index), { node, scope, point: zero });
      }
    }
    if (nodes.length + paths.length + edges.length > 512 || slot.length >= 16)
      return reusableFailure("limit", ...loc);
    for (const child of plan.children) {
      const nested = Object.create(null) as Record<string, number>;
      for (const [name, expression] of child.bindings) {
        const value = expression.evaluate(values);
        if (value instanceof ParameterRejected)
          return atParameter([...loc, child.authored.slot], value);
        nested[name] = value;
      }
      const childSlot = [...slot, child.authored.slot];
      const container = nodeId(member(root, childSlot, "instance"));
      nodes.push({
        id: container,
        kind: "group",
        parent: at(child.authored.parent),
        pose: child.authored.pose,
      });
      const issue = visit(child.plan, childSlot, container, nested);
      if (issue) return issue;
    }
  }
  const issue = visit(plan, [], reusableRootNode(root), instance.overrides);
  if (issue) return issue;
  if (restore && members.length !== entries.size)
    return reusableFailure("mismatch", root, "inactive slots");
  const eligible = new Set(nodes.filter(({ id }) => !repeatIds.has(id)).map(({ id }) => id));
  const placementScopes = new Set(
    [...declaredScopes].filter((scope) => eligible.has(nodeId(scope))),
  );
  if (
    hasDuplicates(instance.placements) ||
    instance.placements.some((id) => !placementScopes.has(id))
  )
    return reusableFailure("managed", root, "placement");
  return {
    instance: freeze({ ...instance, members, nextMember: allocation(nextMember) }),
    nodes: freeze(nodes),
    paths: freeze(paths),
    drivenPaths,
    edges: freeze(edges),
    named,
    extents,
    repeatIds,
    placementScopes,
    occurrences,
  };
}

// Cache only records this module sealed. A caller-owned document is never a cache key
// until its decoded, detached metadata has been validated and sealed.
type ReusableState = Readonly<{
  records: ReusableRecords;
  hasRoot: (id: string) => boolean;
}>;
type CompiledState = Readonly<{
  library: ReadonlyMap<string, DefinitionPlan>;
  layouts: ReadonlyMap<string, ReusableLayout>;
}>;
const cached = new WeakMap<ReusableRecords, ReusableState>();
const compiledStates = new WeakMap<ReusableState, CompiledState>();
function sealState(
  records: ReusableRecords,
  library: CompiledState["library"],
  layouts: CompiledState["layouts"],
) {
  const handle = Object.freeze({ records, hasRoot: (id: string) => layouts.has(id) });
  compiledStates.set(handle, { library, layouts });
  cached.set(records, handle);
  return handle;
}
const empty = sealState(freeze({ definitions: [], instances: [] }), new Map(), new Map());

/**
 * Restore may lower an instance's recorded allocation. A live World lineage
 * keeps its high-water marks separately, so raise only the allocation metadata
 * before the ordinary records are validated.
 */
export function raiseMemberFloors(
  records: ReusableRecords | undefined,
  floors: ReadonlyMap<string, number> | undefined,
): ReusableRecords | undefined | ReusableRejected {
  if (!records || !floors?.size) return records;
  for (const [id, floor] of floors) {
    if (!Number.isSafeInteger(floor) || floor < 1)
      return reusableFailure("identity", id, "member allocation");
  }
  let changed = false;
  const instances = records.instances.map((instance) => {
    const floor = floors.get(instance.id);
    if (floor === undefined || floor <= instance.nextMember) return instance;
    changed = true;
    return { ...instance, nextMember: allocation(floor) };
  });
  return changed ? { ...records, instances } : records;
}

export function restoreReusables(source?: ReusableRecords): ReusableState | ReusableRejected {
  if (!source) return empty;
  const prior = cached.get(source);
  if (prior) return prior;
  const decoded = Schema.decodeResult(ReusableRecordsSchema)(source, options);
  if (decoded._tag === "Failure") return reusableFailure("schema", "records");
  const records: ReusableRecords = freeze(decoded.success);
  const library = compileLibrary(records.definitions);
  if (library instanceof ReusableRejected) return library;
  const retainedRoots = detachedRecords(records);
  if (hasDuplicates(retainedRoots.map(({ root }) => root)))
    return reusableFailure("identity", "detached");
  const retained = new Set<string>();
  for (const entry of retainedRoots) {
    if (
      records.instances.some((instance) => instance.id === entry.root) ||
      isReusableMemberId(entry.root) ||
      hasDuplicates(entry.ids)
    )
      return reusableFailure("identity", entry.root);
    for (const id of entry.ids) {
      const ref = reusableMemberRef(id);
      if (retained.has(id) || !ref || ref.root !== entry.root)
        return reusableFailure("identity", id);
      retained.add(id);
    }
  }
  const layouts = new Map<string, ReusableLayout>();
  for (const instance of records.instances) {
    const plan = library.get(refKey(instance.definition));
    if (!plan) return reusableFailure("dependency", instance.id, instance.definition.id);
    if (layouts.has(instance.id) || isReusableMemberId(instance.id))
      return reusableFailure("identity", instance.id);
    const layout = planLayout(plan, instance, true);
    if (layout instanceof ReusableRejected) return layout;
    layouts.set(instance.id, layout);
  }
  return sealState(records, library, layouts);
}

const localMember = (root: string, id: string, slot: readonly string[]) => {
  const ref = reusableMemberRef(id);
  if (!ref || ref.root !== root || ref.slot.length !== slot.length) return;
  if (ref.slot.some((entry, index) => entry !== slot[index])) return;
  return String(ref.local);
};

/** Capture the effective top-level construction of one live instance as a new definition. */
function captureDefinition(
  prior: ReusableLayout,
  command: Extract<ReusableCommand, { kind: "extract" }>,
): { definition: ReusableDefinition } | ReusableRejected {
  const root = prior.instance.id;
  const slot: readonly string[] = [];
  const at = (id: string) => {
    const local = localMember(root, id, slot);
    return local === undefined ? undefined : nodeId(local);
  };
  const nodes: Node[] = [];
  for (const node of prior.nodes) {
    const ref = reusableMemberRef(node.id);
    if (!ref || ref.kind !== "node" || ref.slot.length !== 0) continue;
    const parentNode = node.parent;
    let parent: NodeId | null = null;
    if (parentNode !== null && parentNode !== nodeId(root)) {
      const local = at(parentNode);
      if (local === undefined) return reusableFailure("reference", root, node.id);
      parent = local;
    }
    nodes.push({ ...node, id: nodeId(String(ref.local)), parent });
  }
  const paths: Path[] = [];
  for (const path of prior.paths) {
    const frame = at(path.frame);
    if (frame === undefined) continue;
    const anchors = [];
    for (const entry of path.anchors) {
      const id = at(entry.id);
      if (!id) return reusableFailure("reference", root, entry.id);
      anchors.push({ ...entry, id });
    }
    paths.push({ frame, spec: path.spec, anchors });
  }
  const edges: Edge[] = [];
  for (const edge of prior.edges) {
    const ref = reusableMemberRef(edge.id);
    if (!ref || ref.kind !== "edge" || ref.slot.length !== 0) continue;
    const mapped = mapEdge(
      edge,
      (entry) => {
        const node = at(entry.node);
        const scope = at(entry.scope);
        if (!node || !scope) return reusableFailure("reference", root, entry.node) as never;
        return { ...entry, node, scope };
      },
      (axis) => {
        if (axis.kind !== "local") return axis;
        const frame = at(axis.frame);
        if (!frame) return reusableFailure("reference", root, axis.frame) as never;
        return { ...axis, frame };
      },
    );
    edges.push({ ...mapped, id: relationshipId(String(ref.local)) });
  }
  const anchors: { id: string; anchor: Anchor }[] = [];
  for (const entry of command.anchors) {
    const node = at(entry.anchor.node);
    const scope = at(entry.anchor.scope);
    if (!node || !scope) return reusableFailure("reference", command.id, entry.id);
    anchors.push({ id: entry.id, anchor: { ...entry.anchor, node, scope } });
  }
  const containers = prior.nodes
    .map((node) => reusableMemberRef(node.id))
    .filter((ref) => ref !== undefined && ref.kind === "instance" && ref.slot.length === 1);
  const declared = new Set(command.children.map((child) => child.slot));
  for (const ref of containers) {
    if (!ref || ref.slot.length !== 1) continue;
    if (!declared.has(ref.slot[0]!)) return reusableFailure("dependency", command.id, ref.slot[0]!);
  }
  if (containers.length !== command.children.length)
    return reusableFailure("dependency", command.id, "children");
  const children = [];
  for (const child of command.children) {
    const parent = child.parent;
    if (parent === null) {
      children.push({ ...child, parent: null });
      continue;
    }
    const local = at(parent);
    if (local === undefined) return reusableFailure("reference", command.id, child.slot);
    children.push({ ...child, parent: local });
  }
  const pathExtents = [];
  for (const entry of command.pathExtents) {
    const frame = at(entry.frame);
    if (!frame) return reusableFailure("path", command.id, entry.frame);
    pathExtents.push({ ...entry, frame });
  }
  const repeat = command.repeat;
  let mappedRepeat: ReusableDefinition["repeat"];
  if (repeat) {
    const frame = at(repeat.frame);
    if (!frame) return reusableFailure("reference", command.id, repeat.frame);
    mappedRepeat = { ...repeat, frame };
  }
  return {
    definition: {
      id: command.definition.id,
      version: command.definition.version,
      parameters: command.parameters,
      construction: { nodes, paths, edges },
      children,
      pathExtents,
      ...(mappedRepeat ? { repeat: mappedRepeat } : {}),
      anchors,
    },
  };
}

const retainedIds = (layout: ReusableLayout): readonly string[] => [
  ...layout.nodes.map(({ id }) => id),
  ...layout.paths.flatMap(({ anchors }) => anchors.map(({ id }) => id)),
  ...layout.edges.map(({ id }) => id),
];
const ownedIds = (layout: ReusableLayout): readonly NodeId[] => [
  nodeId(layout.instance.id),
  ...layout.nodes.map(({ id }) => id),
  ...layout.paths.flatMap(({ anchors }) => anchors.map(({ id }) => id)),
];

const sameLayout = (a: ReusableLayout, b: ReusableLayout) =>
  tagged(a.nodes) === tagged(b.nodes) &&
  tagged(a.paths) === tagged(b.paths) &&
  tagged(a.edges) === tagged(b.edges);

function withoutInstance(
  records: ReusableRecords,
  compiled: CompiledState,
  library: CompiledState["library"],
  id: string,
  prior: Instance,
  detached: readonly DetachedRecord[],
  ids: readonly string[],
) {
  const layouts = new Map(compiled.layouts);
  layouts.delete(id);
  const next = freeze({
    definitions: records.definitions,
    instances: [...layouts.values()].map(({ instance }) => instance),
    detached: [
      ...detached,
      {
        root: id as InstanceId,
        ids: [...ids],
        ended: { definition: prior.definition, overrides: prior.overrides },
      },
    ],
  });
  return sealState(next, library, layouts);
}

export function prepareReusableEdit(
  state: ReusableState,
  input: unknown,
  inputGrant: unknown,
  memberFloors?: ReadonlyMap<string, number>,
) {
  const decoded = decodeCommand(input, options);
  const granted = decodeGrant(inputGrant, options);
  if (decoded._tag === "Failure" || granted._tag === "Failure")
    return reusableFailure("schema", "command");
  const command = decoded.success;
  const grant = new Set(granted.success);
  if (!grant.has(command.id)) return reusableFailure("managed", command.id);
  const floor = memberFloors?.get(command.id);
  if (floor !== undefined && (!Number.isSafeInteger(floor) || floor < 1))
    return reusableFailure("identity", command.id, "member allocation");
  const compiled = compiledStates.get(state);
  if (!compiled) return reusableFailure("schema", "state");
  const prior = compiled.layouts.get(command.id);
  let { library } = compiled;
  let { definitions } = state.records;
  const detached = detachedRecords(state.records);
  if (command.kind === "detach" || command.kind === "extract") {
    if (!prior) return reusableFailure("identity", command.id);
    if (isDetachedMember(state.records, command.id)) return reusableFailure("identity", command.id);
    if (command.kind === "detach")
      return {
        kind: "detach" as const,
        command,
        grant,
        next: withoutInstance(
          state.records,
          compiled,
          library,
          command.id,
          prior.instance,
          detached,
          retainedIds(prior),
        ),
        ids: ownedIds(prior),
      };
    if (definitions.some((entry) => refKey(entry) === refKey(command.definition)))
      return reusableFailure("identity", refKey(command.definition));
    const sourcePlan = library.get(refKey(prior.instance.definition));
    if (!sourcePlan) return reusableFailure("dependency", command.id);
    for (const child of command.children) {
      const expected = sourcePlan.authored.children.find(({ slot }) => slot === child.slot);
      if (!expected || refKey(expected.definition) !== refKey(child.definition))
        return reusableFailure("dependency", command.id, child.slot);
    }
    const captured = captureDefinition(prior, command);
    if (captured instanceof ReusableRejected) return captured;
    const nextDefinitions = freeze([...definitions, captured.definition]);
    const nextLibrary = compileLibrary(nextDefinitions, library);
    if (nextLibrary instanceof ReusableRejected) return nextLibrary;
    const probePlan = nextLibrary.get(refKey(command.definition));
    if (!probePlan) return reusableFailure("dependency", command.definition.id);
    const probeInstance = {
      ...prior.instance,
      definition: command.definition,
      overrides: prior.instance.overrides,
    };
    const probe = planLayout(probePlan, probeInstance, false);
    if (probe instanceof ReusableRejected) return probe;
    if (!sameLayout(prior, probe)) return reusableFailure("mismatch", command.id);
    if (command.mode === "preserve")
      return {
        kind: "extract" as const,
        mode: command.mode,
        command,
        grant,
        next: withoutInstance(
          { ...state.records, definitions: nextDefinitions },
          compiled,
          nextLibrary,
          command.id,
          prior.instance,
          detached,
          retainedIds(prior),
        ),
        ids: ownedIds(prior),
      };
    const layouts = new Map(compiled.layouts);
    layouts.set(command.id, probe);
    const records = freeze({
      definitions: nextDefinitions,
      instances: [...layouts.values()].map((value) => value.instance),
      ...(detached.length ? { detached } : {}),
    });
    return {
      kind: "extract" as const,
      mode: command.mode,
      command,
      grant,
      next: sealState(records, nextLibrary, layouts),
      ids: ownedIds(probe),
    };
  }
  let instance: Instance;
  if (command.kind === "instantiate") {
    if (prior || isReusableMemberId(command.id) || detached.some(({ root }) => root === command.id))
      return reusableFailure("identity", command.id);
    if (command.parent !== null && !grant.has(command.parent))
      return reusableFailure("managed", command.parent);
    const known = new Map(definitions.map((definition) => [refKey(definition), definition]));
    for (const definition of command.definitions) {
      const key = refKey(definition);
      const old = known.get(key);
      if (old && tagged(old) !== tagged(definition)) return reusableFailure("identity", key);
      if (!old) known.set(key, freeze(definition));
    }
    if (known.size !== definitions.length) {
      definitions = freeze([...known.values()]);
      const compiled = compileLibrary(definitions, library);
      if (compiled instanceof ReusableRejected) return compiled;
      library = compiled;
    }
    instance = {
      id: command.id,
      definition: command.definition,
      overrides: command.overrides,
      nextMember: allocation(Math.max(1, floor ?? 1)),
      members: [],
      placements: [],
    };
  } else {
    if (!prior) return reusableFailure("identity", command.id);
    if (!command.changes.length || hasDuplicates(command.changes.map(({ id }) => id)))
      return reusableFailure("identity", command.id, "parameter changes");
    const overrides = Object.assign(
      Object.create(null) as Record<string, number>,
      prior.instance.overrides,
    );
    const plan = library.get(refKey(prior.instance.definition))!;
    for (const change of command.changes) {
      if (!plan.parameters.publicType(change.id))
        return reusableFailure("parameter", command.id, change.id);
      if (change.kind === "set") overrides[change.id] = change.value;
      else delete overrides[change.id];
    }
    instance = {
      ...prior.instance,
      overrides,
      nextMember: allocation(Math.max(prior.instance.nextMember, floor ?? 1)),
    };
  }
  const plan = library.get(refKey(instance.definition));
  if (!plan) return reusableFailure("dependency", instance.id, instance.definition.id);
  const layout = planLayout(plan, instance, false, prior);
  if (layout instanceof ReusableRejected) return layout;
  const layouts = new Map(compiled.layouts);
  layouts.set(instance.id, layout);
  const records = freeze({
    definitions,
    instances: [...layouts.values()].map(({ instance }) => instance),
    ...(detached.length ? { detached } : {}),
  });
  const next = sealState(records, library, layouts);
  const { nodes, paths, drivenPaths, edges } = layout;
  return {
    kind: "layout" as const,
    command,
    grant,
    priorNodes: prior?.nodes,
    priorPaths: prior?.paths,
    layout: { nodes, paths, drivenPaths, edges },
    next,
  };
}

export function validateReusableWorld(
  state: ReusableState,
  world: WorldRecords,
): ReusableRejected | undefined {
  const compiled = compiledStates.get(state);
  if (!compiled) return reusableFailure("schema", "state");
  const retained = (id: string) => isDetachedMember(state.records, id);
  // A legacy detached root has no recorded member IDs. Its namespace must still
  // open so old documents remain readable, but only the exact retained set of a
  // current record is editable (checked separately by the draft).
  const legacy = new Set<string>(
    detachedRecords(state.records)
      .filter(({ ids }) => ids.length === 0)
      .map(({ root }) => root),
  );
  const allowed = (id: string) => {
    if (retained(id)) return true;
    const ref = reusableMemberRef(id);
    return ref !== undefined && legacy.has(ref.root);
  };
  if (!compiled.layouts.size) {
    const reserved =
      world.nodes.find(({ id }) => isReusableMemberId(id) && !allowed(id))?.id ??
      world.edges.find(({ id }) => isReusableMemberId(id) && !allowed(id))?.id ??
      world.paths
        .flatMap(({ anchors }) => anchors)
        .find(({ id }) => isReusableMemberId(id) && !allowed(id))?.id;
    if (reserved !== undefined) return reusableFailure("mismatch", reserved);
    return;
  }
  const nodes = new Map(world.nodes.map((node) => [node.id, node]));
  const paths = new Map(world.paths.map((path) => [path.frame, path]));
  const solverScopes = new Set(
    world.edges.flatMap((edge) => anchorsOf(edge).map(({ scope }) => scope)),
  );
  const managed = new Map<string, string>();
  const expectedPaths = new Set<string>();
  const expectedEdges = new Map<string, Edge>();
  const exposed = new Set<string>();
  for (const [root, layout] of compiled.layouts) {
    if (nodes.get(nodeId(root))?.kind !== "group") return reusableFailure("mismatch", root);
    managed.set(root, root);
    const retained = new Set(layout.instance.placements);
    for (const node of layout.nodes) {
      const actual = nodes.get(node.id);
      const a = actual?.pose;
      const b = node.pose;
      if (
        !a ||
        actual.kind !== node.kind ||
        actual.parent !== node.parent ||
        a.rotation !== b.rotation ||
        !pointsEqual(a.scale, b.scale) ||
        !pointsEqual(a.skew, b.skew) ||
        !pointsEqual(a.pivot, b.pivot) ||
        !pointsEqual(a.origin, b.origin) ||
        ((layout.repeatIds.has(node.id) || !(solverScopes.has(node.id) || retained.has(node.id))) &&
          (a.x !== b.x || a.y !== b.y))
      )
        return reusableFailure("mismatch", root, node.id);
      managed.set(node.id, root);
    }
    for (const path of layout.paths) {
      const actual = paths.get(path.frame);
      if (
        !actual ||
        !sameShape(path.spec, actual.spec) ||
        tagged(path.anchors) !== tagged(actual.anchors)
      )
        return reusableFailure("mismatch", root, path.frame);
      expectedPaths.add(path.frame);
      for (const anchor of path.anchors) managed.set(anchor.id, root);
    }
    for (const edge of layout.edges) expectedEdges.set(edge.id, edge);
    for (const anchor of layout.named.values()) exposed.add(anchorKey(anchor));
  }
  for (const node of world.nodes) {
    if (isReusableMemberId(node.id) && !managed.has(node.id) && !allowed(node.id))
      return reusableFailure("mismatch", node.id);
    if (
      node.parent !== null &&
      managed.has(node.parent) &&
      (!managed.has(node.id) || state.hasRoot(node.id))
    )
      return reusableFailure("managed", node.parent, node.id);
  }
  for (const path of world.paths) {
    if (managed.has(path.frame) && !expectedPaths.has(path.frame))
      return reusableFailure("managed", path.frame);
    for (const { id } of path.anchors)
      if (isReusableMemberId(id) && !managed.has(id) && !allowed(id))
        return reusableFailure("mismatch", id);
  }
  for (const { frame } of world.pathRuns?.instances ?? [])
    if (managed.has(frame)) return reusableFailure("managed", frame);
  for (const { object } of world.entrances)
    if (managed.has(object)) return reusableFailure("managed", object);
  for (const edge of world.edges) {
    const expected = expectedEdges.get(edge.id);
    if (expected && edgeKey(expected) === edgeKey(edge)) {
      expectedEdges.delete(edge.id);
      continue;
    }
    if (isReusableMemberId(edge.id) && !allowed(edge.id))
      return reusableFailure("managed", edge.id);
    const local = localFrame(edge);
    if (local !== undefined && managed.has(local)) return reusableFailure("managed", local);
    for (const anchor of anchorsOf(edge)) {
      if (
        (managed.has(anchor.node) || managed.has(anchor.scope)) &&
        !exposed.has(anchorKey(anchor))
      )
        return reusableFailure("managed", anchor.node, anchor.scope);
    }
  }
  if (expectedEdges.size)
    return reusableFailure("mismatch", "relationships", ...expectedEdges.keys());
}

/**
 * Unlink hands off only translations that would otherwise lose all solver
 * participation. Authorization names those exposed scopes explicitly. The
 * ordinary node still owns its pose; metadata records only placement ownership.
 */
export function retainSolvedPlacements(
  state: ReusableState,
  losing: ReadonlyMap<string, { x: number; y: number }>,
  authorized: readonly string[],
) {
  const compiled = compiledStates.get(state)!;
  const required = new Map<NodeId, string>();
  for (const [root, layout] of compiled.layouts) {
    const retained = new Set(layout.instance.placements);
    for (const { id, pose } of layout.nodes) {
      const prior = losing.get(id);
      if (!prior || retained.has(id) || pointsEqual(pose, prior)) continue;
      if (!layout.placementScopes.has(id)) return reusableFailure("managed", root, id);
      required.set(id, root);
    }
  }
  const grants = new Set<NodeId>(authorized.map(nodeId));
  const missing = [...required.keys()].filter((id) => !grants.has(id));
  if (missing.length) return reusableFailure("reference", ...missing);
  if (grants.size !== authorized.length || [...grants].some((id) => !required.has(id)))
    return reusableFailure("managed", ...authorized);
  if (!required.size) return state;
  const layouts = new Map(compiled.layouts);
  for (const [root, layout] of layouts) {
    const added = [...required.keys()].filter((id) => required.get(id) === root);
    if (!added.length) continue;
    const instance = freeze({
      ...layout.instance,
      placements: [...layout.instance.placements, ...added],
    });
    layouts.set(root, { ...layout, instance });
  }
  const records = freeze({
    definitions: state.records.definitions,
    instances: [...layouts.values()].map(({ instance }) => instance),
    ...(state.records.detached?.length ? { detached: state.records.detached } : {}),
  });
  return sealState(records, compiled.library, layouts);
}

/**
 * Reset one owned placement to its definition pose. The caller validates the
 * resulting ordinary geometry before installing the returned state.
 */
export function resetPlacement(state: ReusableState, id: string) {
  const compiled = compiledStates.get(state);
  if (!compiled) return reusableFailure("schema", "state");
  for (const [root, layout] of compiled.layouts) {
    if (!layout.instance.placements.includes(nodeId(id))) continue;
    const node = layout.nodes.find((entry) => entry.id === id);
    if (!node) return reusableFailure("mismatch", root, id);
    const layouts = new Map(compiled.layouts);
    const instance = freeze({
      ...layout.instance,
      placements: layout.instance.placements.filter((scope) => scope !== id),
    });
    layouts.set(root, { ...layout, instance });
    const records = freeze({
      definitions: state.records.definitions,
      instances: [...layouts.values()].map(({ instance }) => instance),
      ...(state.records.detached?.length ? { detached: state.records.detached } : {}),
    });
    return {
      pose: { x: node.pose.x, y: node.pose.y },
      next: sealState(records, compiled.library, layouts),
    };
  }
  return reusableFailure("managed", id);
}

export function checkReusableReferences(state: ReusableState, anchors: readonly Anchor[]) {
  const compiled = compiledStates.get(state);
  if (!compiled) return reusableFailure("schema", "state");
  const managed = (id: string) =>
    state.hasRoot(id) || (isReusableMemberId(id) && !isDetachedMember(state.records, id));
  for (const anchor of anchors) {
    if (!managed(anchor.node) && !managed(anchor.scope)) continue;
    const key = anchorKey(anchor);
    if (
      ![...compiled.layouts.values()].some(({ named }) =>
        [...named.values()].some((declared) => anchorKey(declared) === key),
      )
    )
      return reusableFailure("managed", anchor.node, anchor.scope);
  }
}

/** Read a declared occurrence anchor without deriving identity from array order. */
export function reusableAnchor(
  records: ReusableRecords | undefined,
  root: string,
  occurrence: readonly string[],
  name: string,
  repeatSlot?: number,
): Anchor | undefined | ReusableRejected {
  const state = restoreReusables(records);
  return state instanceof ReusableRejected
    ? state
    : freeze(
        compiledStates
          .get(state)
          ?.layouts.get(root)
          ?.named.get(keyOf(occurrence, name, repeatSlot ?? null)),
      );
}
