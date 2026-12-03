import {
  captureSemanticDependencies,
  describeSelectionReads,
  evaluateNamedSelection,
  invalidateNamedSelection,
  NamedSelectionSchema,
  resolveSemanticMembers,
  SelectionId,
  type CompiledSemanticQuery,
  type NamedSelectionReference,
  type SemanticReference,
  type SemanticResult,
  type SemanticTarget,
  type SemanticView,
} from "./semantic-query";

export {
  describeSelectionReads,
  evaluateNamedSelection,
  invalidateNamedSelection,
  NamedSelectionSchema,
  SelectionId,
};
export type { NamedSelection } from "./semantic-query";
export const selectionId = (value: string): SelectionId => SelectionId.make(value);

type Resolve = (view: SemanticView) => SemanticResult;
export type CapturedSelection = Readonly<{ kind: "captured"; resolve: Resolve }>;
export type LiveSelection = Readonly<{ kind: "live"; resolve: Resolve }>;
export type Selection =
  | CapturedSelection
  | LiveSelection
  | Readonly<{ kind: "named"; reference: NamedSelectionReference }>;

const copyTarget = (target: SemanticTarget) => Object.freeze({ ...target });
function copyReference(reference: SemanticReference): SemanticReference {
  let onMissing = reference.onMissing;
  if (onMissing?.kind === "remap") {
    onMissing = Object.freeze({ ...onMissing, target: copyTarget(onMissing.target) });
  } else if (onMissing) onMissing = Object.freeze({ ...onMissing });
  return Object.freeze({ ...reference, target: copyTarget(reference.target), onMissing });
}

/** Captures exact reference generations and order. Name-following must be authored explicitly. */
export function captureSelection(
  view: SemanticView,
  members: readonly (SemanticReference | SemanticTarget)[],
): CapturedSelection {
  const copied = members.map((member) => {
    if ("target" in member) return copyReference(member);
    return copyReference({ target: member });
  });
  const dependencies = captureSemanticDependencies(view, copied);
  return Object.freeze({
    kind: "captured",
    resolve: (current) => resolveSemanticMembers(current, copied, dependencies),
  });
}

export function liveSelection(view: SemanticView, query: CompiledSemanticQuery): LiveSelection {
  return Object.freeze({ kind: "live", resolve: query.bind(view) });
}

/** Captures the named record's identity but reads its current authored members. */
export function bindNamedSelection(
  view: SemanticView,
  reference: NamedSelectionReference,
): LiveSelection {
  const fixed = structuredClone(reference);
  const dependencies = captureSemanticDependencies(view, [fixed]);
  return Object.freeze({
    kind: "live",
    resolve: (current) => evaluateNamedSelection(current, fixed, dependencies),
  });
}

/** A direct named lookup resolves in the supplied view; bind it first to keep the same incarnation across views. */
export function resolveSelection(view: SemanticView, selection: Selection): SemanticResult {
  if (selection.kind === "named") return evaluateNamedSelection(view, selection.reference);
  return selection.resolve(view);
}
