import { Data, Effect, Graph, Order, Schema } from "effect";

const Id = Schema.NonEmptyString;
const Operation = Schema.Struct({ id: Id, reads: Schema.Array(Id), writes: Schema.Array(Id) });
const Boundary = Schema.Struct({
  id: Id,
  // Earlier definitions may still carry a label. The graph has one delayed-read rule.
  mode: Schema.optionalKey(Schema.Literals(["discrete", "temporal", "convergence"])),
  reads: Schema.NonEmptyArray(Schema.Struct({ operation: Id, value: Id })),
});
export const DependencyDefinitionSchema = Schema.Struct({
  operations: Schema.Array(Operation),
  boundaries: Schema.optionalKey(Schema.Array(Boundary)),
});

export type DependencyOperation = typeof Operation.Type;
export type FeedbackBoundary = typeof Boundary.Type;
export type DependencyEdge = Readonly<{
  from: string;
  to: string;
  value: string;
  boundary?: string;
}>;

type Cycle = Readonly<{ path: readonly string[]; edges: readonly DependencyEdge[] }>;

export class DependencyRejected extends Data.TaggedError("DependencyRejected")<{
  readonly reason:
    | "definition"
    | "duplicate-operation"
    | "duplicate-access"
    | "multiple-writers"
    | "boundary"
    | "cycle"
    | "missing-program"
    | "invalid-input"
    | "missing-read"
    | "invalid-write";
  readonly operation?: string;
  readonly value?: string;
  readonly boundary?: string;
  readonly cycle?: Cycle;
}> {}

const compiled = Symbol("DependencyEvaluation");

export type DependencyEvaluation = Readonly<{
  [compiled]: true;
  order: readonly DependencyOperation[];
  edges: readonly DependencyEdge[];
  /** Strongly connected components of the full graph, including delayed causes. */
  components: readonly (readonly string[])[];
  boundaries: readonly FeedbackBoundary[];
}>;
const delayedReads = new WeakMap<
  DependencyEvaluation,
  ReadonlyMap<string, ReadonlyMap<string, string>>
>();

const decode = Schema.decodeUnknownResult(DependencyDefinitionSchema);
const compare = Order.String;
const byId = <A extends { readonly id: string }>(left: A, right: A) => compare(left.id, right.id);

function dependencyGraph(
  operations: readonly DependencyOperation[],
  edges: readonly DependencyEdge[],
) {
  const index = new Map<string, Graph.NodeIndex>();
  return Graph.directed<DependencyOperation, DependencyEdge>((graph) => {
    for (const operation of operations) index.set(operation.id, Graph.addNode(graph, operation));
    for (const edge of edges)
      Graph.addEdge(graph, index.get(edge.from)!, index.get(edge.to)!, edge);
  });
}

/**
 * Infer writer → reader causes from declared values. Unwritten reads are
 * external inputs. Cutting a boundary read leaves other causes between the
 * same operations intact; every instantaneous cause must still be acyclic.
 */
export const compileDependencyEvaluation = Effect.fnUntraced(function* (input: unknown) {
  const decoded = decode(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return yield* new DependencyRejected({ reason: "definition" });
  const operations = decoded.success.operations
    .map(({ id, reads, writes }) =>
      Object.freeze({
        id,
        reads: Object.freeze([...reads].sort()),
        writes: Object.freeze([...writes].sort()),
      }),
    )
    .sort(byId);
  const byOperation = new Map<string, DependencyOperation>();
  const writers = new Map<string, string>();
  for (const operation of operations) {
    const { id, reads, writes } = operation;
    if (byOperation.has(id)) {
      return yield* new DependencyRejected({ reason: "duplicate-operation", operation: id });
    }
    byOperation.set(id, operation);
    if (new Set(reads).size !== reads.length || new Set(writes).size !== writes.length) {
      return yield* new DependencyRejected({ reason: "duplicate-access", operation: id });
    }
    for (const value of writes) {
      if (writers.has(value)) {
        return yield* new DependencyRejected({ reason: "multiple-writers", operation: id, value });
      }
      writers.set(value, id);
    }
  }

  const boundaries = [...(decoded.success.boundaries ?? [])].sort(byId);
  const boundaryIds = new Set<string>();
  const delayed = new Map<string, Map<string, string>>();
  for (const boundary of boundaries) {
    if (boundaryIds.has(boundary.id)) {
      return yield* new DependencyRejected({ reason: "boundary", boundary: boundary.id });
    }
    boundaryIds.add(boundary.id);
    for (const { operation, value } of boundary.reads) {
      const causes = delayed.get(operation) ?? new Map<string, string>();
      if (
        !byOperation.get(operation)?.reads.includes(value) ||
        !writers.has(value) ||
        causes.has(value)
      ) {
        return yield* new DependencyRejected({
          reason: "boundary",
          boundary: boundary.id,
          operation,
          value,
        });
      }
      causes.set(value, boundary.id);
      delayed.set(operation, causes);
    }
  }

  const edges: DependencyEdge[] = [];
  for (const { id, reads } of operations) {
    for (const value of reads) {
      const from = writers.get(value);
      if (from === undefined) continue;
      const boundary = delayed.get(id)?.get(value);
      edges.push(Object.freeze({ from, to: id, value, boundary }));
    }
  }
  const full = dependencyGraph(operations, edges);
  const components = Graph.stronglyConnectedComponents(full)
    .map((indices) => Object.freeze(indices.map((i) => operations[i]!.id).sort()))
    .sort((left, right) => compare(left[0]!, right[0]!));
  const componentOf = new Map<string, readonly string[]>();
  for (const component of components) {
    for (const id of component) componentOf.set(id, component);
  }
  for (const edge of edges) {
    if (edge.boundary !== undefined && componentOf.get(edge.from) !== componentOf.get(edge.to)) {
      return yield* new DependencyRejected({
        reason: "boundary",
        boundary: edge.boundary,
        operation: edge.to,
        value: edge.value,
      });
    }
  }

  const immediate = edges.filter((edge) => edge.boundary === undefined);
  let graph = full;
  if (immediate.length !== edges.length) graph = dependencyGraph(operations, immediate);
  const cycle = Graph.findCycle(graph);
  if (cycle._tag === "Some") {
    return yield* new DependencyRejected({
      reason: "cycle",
      cycle: {
        path: cycle.value.path.map((i) => operations[i]!.id),
        edges: cycle.value.edges.map((i) => immediate[i]!),
      },
    });
  }
  const plan: DependencyEvaluation = Object.freeze({
    [compiled]: true,
    order: Object.freeze(Array.from(Graph.values(Graph.topo(graph)))),
    edges: Object.freeze(edges),
    components: Object.freeze(components),
    boundaries: Object.freeze(
      boundaries.map((boundary): FeedbackBoundary => {
        const reads = boundary.reads
          .map((read) => Object.freeze(read))
          .sort(
            (left, right) =>
              compare(left.operation, right.operation) || compare(left.value, right.value),
          );
        return Object.freeze({
          ...boundary,
          reads: Object.freeze([reads[0]!, ...reads.slice(1)] as const),
        });
      }),
    ),
  });
  delayedReads.set(plan, delayed);
  return plan;
});

const Values = Schema.Record(Schema.String, Schema.Json);
const isValues = Schema.is(Values);
export type DependencyValues = typeof Values.Type;
export type DependencyProgram = (reads: DependencyValues) => DependencyValues | DependencyRejected;

/**
 * Evaluate one detached pass. A delayed cause reads only its boundary's
 * supplied prior snapshot, never a current pass write. The caller owns when a
 * successful pass becomes that boundary's next accepted snapshot.
 */
export function evaluateDependencies(
  plan: DependencyEvaluation,
  input: Readonly<{
    current: DependencyValues;
    previous?: ReadonlyMap<string, DependencyValues>;
    programs: ReadonlyMap<string, DependencyProgram>;
  }>,
): DependencyValues | DependencyRejected {
  const delayed = delayedReads.get(plan);
  if (!delayed) return new DependencyRejected({ reason: "definition" });
  if (!isValues(input.current)) return new DependencyRejected({ reason: "invalid-input" });
  for (const [boundary, snapshot] of input.previous ?? []) {
    if (!isValues(snapshot)) return new DependencyRejected({ reason: "invalid-input", boundary });
  }
  const values = new Map(Object.entries(structuredClone(input.current)));
  const previous = structuredClone(input.previous);
  const programs = new Map(input.programs);
  for (const { id, reads, writes } of plan.order) {
    const program = programs.get(id);
    if (!program) return new DependencyRejected({ reason: "missing-program", operation: id });
    const supplied = new Map<string, Schema.Json>();
    for (const value of reads) {
      const boundary = delayed.get(id)?.get(value);
      let datum: Schema.Json | undefined;
      if (boundary === undefined) {
        datum = values.get(value);
      } else {
        const snapshot = previous?.get(boundary);
        if (snapshot && Object.hasOwn(snapshot, value)) datum = snapshot[value];
      }
      if (datum === undefined) {
        return new DependencyRejected({
          reason: "missing-read",
          operation: id,
          value,
          boundary,
        });
      }
      supplied.set(value, structuredClone(datum));
    }
    const granted = Object.fromEntries(supplied);
    Object.setPrototypeOf(granted, null);
    const output = program(granted);
    if (output instanceof DependencyRejected) return output;
    if (!isValues(output)) {
      return new DependencyRejected({ reason: "invalid-write", operation: id });
    }
    for (const value of Object.keys(output)) {
      if (!writes.includes(value)) {
        return new DependencyRejected({ reason: "invalid-write", operation: id, value });
      }
    }
    for (const value of writes) {
      if (!Object.hasOwn(output, value)) {
        return new DependencyRejected({ reason: "invalid-write", operation: id, value });
      }
      values.set(value, structuredClone(output[value]!));
    }
  }
  return Object.fromEntries(values);
}
