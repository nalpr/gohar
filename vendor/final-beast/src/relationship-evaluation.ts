import { Effect } from "effect";
import { type Revision, type WorldId } from "./contracts";
import { compileDependencyEvaluation } from "./dependency-evaluation";
import {
  bindParticipantAnchors,
  withParticipants,
  type ParticipantStatus,
  type RelationshipParticipants,
} from "./relationship-participants";
import { resolveSelection } from "./selection";
import {
  describeSelectionReads,
  semanticQueryDependencies,
  semanticTargetKey,
  type NamedSelectionReference,
} from "./semantic-query";
import type { Construction, ConstructionEdit } from "./world-construction";
import { WorldRejected } from "./world-document";
import type { WorldSnapshot } from "./world-execution";

type RevisionEdit = Extract<ConstructionEdit, { kind: "revise-relationship" }>;
type Refresh = Readonly<{
  committed: ReadonlyMap<WorldId, WorldSnapshot>;
  staged: Map<WorldId, Construction>;
  reads: Set<WorldId>;
  validateRecorded: ReadonlySet<WorldId>;
  revise: (
    world: WorldId,
    current: Construction,
    edit: RevisionEdit,
  ) => Construction | WorldRejected;
}>;

const signature = (status: ParticipantStatus) =>
  JSON.stringify([
    status.attempted,
    status.failure?.reason,
    status.failure?.detail,
    status.failure?.blockers,
    status.failure?.denied,
    status.failure?.dependency,
    status.failure?.semanticIssues,
    status.failure?.participant,
  ]);

function participantFailure(
  world: WorldId,
  binding: RelationshipParticipants,
  detail: string,
  why: Pick<WorldRejected, "semanticIssues" | "participant">,
) {
  return new WorldRejected({
    world,
    reason: "dependency",
    detail,
    blockers: [{ kind: "relationship", id: binding.relationship }],
    ...why,
  });
}

/** One dependency pass over the proposed coherent views, using the ordinary edge revision. */
export function reconcileParticipants({
  committed,
  staged,
  reads,
  validateRecorded,
  revise,
}: Refresh) {
  const get = (world: WorldId) => staged.get(world) ?? committed.get(world);
  const worldIds = [...committed.keys()];
  const all = () =>
    worldIds.flatMap((world) => {
      const found = get(world);
      if (found) return [found];
      return [];
    });
  const candidates = all().flatMap(({ document }) =>
    (document.relationshipParticipants ?? []).map((binding) => ({
      id: JSON.stringify([document.id, binding.relationship]),
      owner: document.id,
      binding,
    })),
  );
  const view = { worlds: all() };
  const named = view.worlds.flatMap(({ document }) =>
    (document.selections ?? []).map((record) => {
      const target = { kind: "selection" as const, world: document.id, id: record.id };
      const id = semanticTargetKey(target);
      const reads = new Set<string>();
      if ("query" in record) {
        for (const reference of semanticQueryDependencies(record.query).selections) {
          if (!reference.invalidated) reads.add(semanticTargetKey(reference.target));
          if (reference.onMissing?.kind === "remap" && !reference.remapInvalidated)
            reads.add(semanticTargetKey(reference.onMissing.target));
        }
      }
      return { id, reads: [...reads], writes: [id] };
    }),
  );
  if (!candidates.length && !named.length) return;

  const operations = candidates.map((entry) => {
    const reference: NamedSelectionReference = {
      target: {
        kind: "selection",
        world: entry.binding.selection.world,
        id: entry.binding.selection.id,
      },
      binding: entry.binding.selection.binding,
      invalidated: entry.binding.selection.invalidated,
    };
    const descriptor = describeSelectionReads(view, reference);
    if (reference.invalidated)
      return {
        ...entry,
        reference,
        descriptor: { ...descriptor, geometry: [], relationships: [] },
      };
    return { ...entry, reference, descriptor };
  });
  const byId = new Map(operations.map((op) => [op.id, op]));
  const compiled = Effect.runSync(
    Effect.result(
      compileDependencyEvaluation({
        operations: [
          ...named,
          ...operations.map(({ id, descriptor }) => ({
            id,
            reads: operations.flatMap((writer) => {
              if (writer.reference.invalidated) return [];
              const causes: string[] = [];
              if (descriptor.relationships.includes(writer.owner)) causes.push(writer.id + "/edge");
              if (descriptor.geometry.some(({ world }) => world === writer.owner))
                causes.push(writer.id + "/pose");
              return causes;
            }),
            writes: [id + "/edge", id + "/pose"],
          })),
        ],
      }),
    ),
  );
  if (compiled._tag === "Failure")
    return new WorldRejected({
      world: "",
      reason: "dependency",
      detail: compiled.failure.reason,
      dependency: compiled.failure,
    });

  const dirty = new Set(staged.keys());
  const statuses = new Map<WorldId, ParticipantStatus[]>();
  for (const { id } of compiled.success.order) {
    const operation = byId.get(id);
    if (!operation) continue;
    const { owner, binding, reference, descriptor } = operation;
    const current = get(owner)!;
    const prior = committed
      .get(owner)
      ?.participantStatus?.find(({ relationship }) => relationship === binding.relationship);
    const dependencies = new Set([
      owner,
      ...descriptor.worlds,
      ...(binding.mappings ?? []).map(({ world }) => world),
    ]);
    const next = statuses.get(owner) ?? [];
    statuses.set(owner, next);
    if (prior && ![...dependencies].some((world) => dirty.has(world))) {
      next.push(prior);
      continue;
    }
    const worlds: Construction[] = [];
    const missingWorlds: WorldId[] = [];
    const sources: { world: WorldId; revision: Revision; staged: boolean }[] = [];
    for (const world of dependencies) {
      const visible = get(world);
      const base = committed.get(world);
      if (!visible || !base) {
        missingWorlds.push(world);
        continue;
      }
      worlds.push(visible);
      sources.push({ world, revision: base.revision, staged: visible !== base });
      reads.add(world);
    }
    if (reference.invalidated) {
      next.push({
        relationship: binding.relationship,
        attempted: [],
        sources,
        failure: participantFailure(owner, binding, "Participant selection was deleted", {
          participant: { kind: "selection-retired" },
        }),
      });
      continue;
    }
    const result = resolveSelection(
      { worlds, missingWorlds, mappings: binding.mappings },
      { kind: "named", reference },
    );
    const status = {
      relationship: binding.relationship,
      attempted: result.members,
      sources,
    };
    const record = current.document.edges.find(({ id }) => id === binding.relationship)!;
    const bound = bindParticipantAnchors(binding, result.members);
    if (result.issues.length) {
      next.push({
        ...status,
        failure: participantFailure(owner, binding, "Participant selection is unresolved", {
          semanticIssues: result.issues,
        }),
      });
      continue;
    }
    if (bound.missing) {
      next.push({
        ...status,
        failure: participantFailure(
          owner,
          binding,
          `No participant role for ${semanticTargetKey(bound.missing)}`,
          { participant: { kind: "missing-role", target: bound.missing } },
        ),
      });
      continue;
    }
    const resolved = withParticipants(record, bound.anchors);
    if (!resolved) {
      next.push({
        ...status,
        failure: participantFailure(owner, binding, "Invalid participant count", {
          participant: { kind: "invalid-count" },
        }),
      });
      continue;
    }
    if (JSON.stringify(resolved) === JSON.stringify(record)) {
      next.push(status);
      continue;
    }
    if (validateRecorded.has(owner)) {
      next.push({
        ...status,
        failure: participantFailure(
          owner,
          binding,
          "Recorded participants differ from the current selection",
          { participant: { kind: "recorded-mismatch" } },
        ),
      });
      continue;
    }
    const candidate = revise(owner, current, {
      kind: "revise-relationship",
      edge: resolved,
      ...(binding.retain && { retain: binding.retain }),
    });
    if (candidate instanceof WorldRejected) {
      next.push({ ...status, failure: candidate });
      continue;
    }
    staged.set(owner, candidate);
    dirty.add(owner);
    next.push(status);
  }

  for (const [world, status] of statuses) {
    const current = get(world)!;
    const prior = committed.get(world)?.participantStatus;
    const unchanged =
      prior?.length === status.length &&
      prior.every(
        (old, index) =>
          old.relationship === status[index]?.relationship &&
          signature(old) === signature(status[index]!),
      );
    if (unchanged && !staged.has(world)) continue;
    staged.set(world, { ...current, participantStatus: status });
  }
}
