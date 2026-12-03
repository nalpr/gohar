import { Schema } from "effect";
import { NodeId, RelationshipId, WorldId, Revision } from "./contracts";
import { SpatialAnchor, SpatialEdge } from "./construction-records";
import { SelectionId } from "./selection";
import {
  SemanticMappingSchema,
  SemanticBindingSchema,
  SemanticTargetSchema,
  semanticDependencyKey,
  semanticTargetKey,
  type SemanticTarget,
} from "./semantic-query";
import type { WorldRejected } from "./world-document";

/** The existing edge remains the last validated participants and parameters. */
export class RelationshipParticipants extends Schema.Class<
  RelationshipParticipants,
  { readonly brand: unique symbol }
>("FinalBeast/RelationshipParticipants")({
  relationship: RelationshipId,
  referenceEpoch: Schema.optionalKey(Revision),
  selection: Schema.Struct({
    world: WorldId,
    id: SelectionId,
    binding: Schema.optionalKey(SemanticBindingSchema),
    invalidated: Schema.optionalKey(Schema.Literal(true)),
  }),
  bindings: Schema.Array(
    Schema.Struct({
      target: SemanticTargetSchema,
      anchor: SpatialAnchor,
      binding: Schema.optionalKey(SemanticBindingSchema),
      invalidated: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  mappings: Schema.optionalKey(Schema.Array(SemanticMappingSchema)),
  retain: Schema.optionalKey(Schema.Array(NodeId)),
}) {}

export type ParticipantStatus = Readonly<{
  relationship: RelationshipId;
  attempted: readonly SemanticTarget[];
  /** Inputs at the last recorded assessment; an unchanged outcome may retain its prior assessment. */
  sources: readonly Readonly<{ world: WorldId; revision: Revision; staged: boolean }>[];
  failure?: WorldRejected;
}>;

export function bindParticipantAnchors(
  binding: RelationshipParticipants,
  targets: readonly SemanticTarget[],
) {
  const byTarget = new Map(
    binding.bindings.flatMap(({ target, anchor, invalidated }) => {
      if (invalidated) return [];
      return [[semanticTargetKey(target), anchor] as const];
    }),
  );
  const anchors: (typeof SpatialAnchor.Type)[] = [];
  for (const target of targets) {
    const anchor = byTarget.get(semanticTargetKey(target));
    if (!anchor) return { missing: target } as const;
    anchors.push(anchor);
  }
  return { anchors } as const;
}

export function invalidateParticipantBinding(
  record: RelationshipParticipants,
  owner: WorldId,
  lost: Pick<ReadonlySet<string>, "has">,
) {
  let { selection } = record;
  const selected = semanticDependencyKey({
    kind: "selection",
    world: selection.world,
    id: selection.id,
  });
  if (!selection.invalidated && selection.binding !== "name" && lost.has(selected))
    selection = { ...selection, invalidated: true };
  let changed = selection !== record.selection;
  const bindings = record.bindings.map((entry) => {
    if (entry.invalidated) return entry;
    const node = semanticTargetKey({ kind: "node", world: owner, id: entry.anchor.node });
    const scope = semanticTargetKey({ kind: "node", world: owner, id: entry.anchor.scope });
    const sourceLost = entry.binding !== "name" && lost.has(semanticTargetKey(entry.target));
    if (!sourceLost && !lost.has(node) && !lost.has(scope)) return entry;
    changed = true;
    return { ...entry, invalidated: true as const };
  });
  if (changed)
    return new RelationshipParticipants({
      relationship: record.relationship,
      ...(record.referenceEpoch !== undefined && { referenceEpoch: record.referenceEpoch }),
      selection,
      bindings,
      ...(record.mappings && { mappings: record.mappings }),
      ...(record.retain && { retain: record.retain }),
    });
  return record;
}

export function withParticipants(
  current: typeof SpatialEdge.Type,
  anchors: readonly (typeof SpatialAnchor.Type)[],
): typeof SpatialEdge.Type | undefined {
  if (new Set(anchors.map(({ node }) => node)).size !== anchors.length) return;
  if (current.kind === "distribution") {
    if (anchors.length < 2) return;
    return { ...current, anchors };
  }
  if (anchors.length !== 2) return;
  return { ...current, a: anchors[0]!, b: anchors[1]! };
}
