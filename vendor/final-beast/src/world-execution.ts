import {
  stageConstruction,
  type Construction,
  type ConstructionEdit,
  type EditFootprint,
} from "./world-construction";
import { decodeWorld, readWorld, writeWorld, WorldRejected } from "./world-document";
import {
  revision,
  type InstanceId,
  type Revision,
  type WorldId,
  type WorldPermission,
} from "./contracts";
import { authorizeFootprint, fixedGrant, GrantSchema, type Grant } from "./authoring-grant";
import { Schema } from "effect";
import {
  invalidateNamedSelection,
  semanticDependencyKey,
  semanticTargets,
  type NamedSelection,
  type SemanticDependency,
} from "./semantic-query";
import { reconcileParticipants } from "./relationship-evaluation";
import {
  invalidateParticipantBinding,
  RelationshipParticipants,
} from "./relationship-participants";
import { sameAffine, type Affine } from "./spatial-affine";
import type { NodeId } from "./contracts";

const committed: unique symbol = Symbol("FinalBeast/World/Committed");
export type WorldSnapshot = Construction &
  Readonly<{ kind: "committed"; revision: Revision; [committed]: true }>;
function commitSnapshot(construction: Construction, value: number): WorldSnapshot {
  const { generation, lineage, ...visible } = construction;
  const snapshot: WorldSnapshot = {
    ...visible,
    kind: "committed",
    revision: revision(value),
    [committed]: true,
  };
  // Runtime lineage is carried by the view without becoming authored data,
  // observable result equality, or an authority that a caller can serialize.
  Object.defineProperties(snapshot, {
    generation: { value: generation },
    lineage: { value: lineage },
  });
  return freeze(snapshot);
}

interface WorldQueries {
  read(world: WorldId): WorldSnapshot | undefined;
  observe(world: WorldId, receive: (snapshot: WorldSnapshot) => void): () => void;
  export(world: WorldId): string | WorldRejected;
}

const readerPort: unique symbol = Symbol("FinalBeast/World/Reader");
/** A detached read port, not a structural subset of the mutable authority. */
export type WorldReader = WorldQueries & Readonly<{ [readerPort]: true }>;

/** Trusted mutation authority. Only the application composition root supplies it. */
export interface WorldMutation extends WorldQueries {
  prepare(
    changes: readonly WorldChange[],
    observe?: readonly WorldId[],
    trace?: true | ((effect: EditFootprint, world: WorldId) => void),
  ): PreparedWorlds | WorldRejected;
  prepareRestore(world: WorldId, text: string): PreparedWorlds | WorldRejected;
  commit(prepared: PreparedWorlds): readonly WorldSnapshot[] | WorldRejected;
  discard(prepared: PreparedWorlds): void;
}
export type WorldChange = Readonly<{
  world: WorldId;
  edits: readonly ConstructionEdit[];
}>;
export type WorldExecutionOptions = Readonly<{
  /** Fixed independently of the operation that triggers participant revalidation. */
  relationshipGrants?: readonly Grant[];
}>;
export type WorldReadRevision = Readonly<{ world: WorldId; revision: Revision }>;
const preparedBrand: unique symbol = Symbol("PreparedWorlds");
/** Issued publication authority; constructing one by hand is a compile-time error. */
export type PreparedWorlds = Readonly<{
  worlds: readonly WorldId[];
  preview: (world: WorldId) => Construction | undefined;
  footprint: (world: WorldId) => readonly EditFootprint[] | undefined;
  sources: readonly WorldReadRevision[];
  readonly [preparedBrand]: "Prepared";
}>;

const checkpointBrand: unique symbol = Symbol("FinalBeast/World/Checkpoint");
/**
 * A lineage-bound publication port issued at the composition root. It can read
 * and publish exactly one World; it is not the general mutation authority and
 * it cannot address another lineage or restore a different identity.
 */
export type WorldCheckpoint = Readonly<{
  readonly world: WorldId;
  readonly read: () => WorldSnapshot | undefined;
  readonly observe: (receive: (snapshot: WorldSnapshot) => void) => () => void;
  readonly prepare: (edits: readonly ConstructionEdit[]) => PreparedWorlds | WorldRejected;
  /** Replace this lineage's committed construction with a validated full record. */
  readonly replace: (document: unknown) => PreparedWorlds | WorldRejected;
  readonly commit: (prepared: PreparedWorlds) => readonly WorldSnapshot[] | WorldRejected;
  readonly [checkpointBrand]: "Checkpoint";
}>;

export const checkpoint = (execution: WorldMutation, world: WorldId): WorldCheckpoint => {
  // The port can only publish transactions it issued for its own World. A
  // foreign or mixed transaction never reaches the general authority.
  const issued = new WeakSet<PreparedWorlds>();
  const issue = (token: PreparedWorlds | WorldRejected) => {
    if (token instanceof WorldRejected) return token;
    if (token.worlds.length !== 1 || token.worlds[0] !== world) {
      execution.discard(token);
      return rejection(world, "proposal", "A checkpoint cannot change another World.");
    }
    issued.add(token);
    return token;
  };
  return Object.freeze<WorldCheckpoint>({
    [checkpointBrand]: "Checkpoint",
    world,
    read: () => execution.read(world),
    observe: (receive) => execution.observe(world, receive),
    prepare: (edits) =>
      issue(edits.length ? execution.prepare([{ world, edits }]) : rejection(world, "proposal")),
    replace: (document) => {
      const decoded = decodeWorld(document);
      return decoded instanceof WorldRejected
        ? decoded
        : issue(execution.prepareRestore(world, writeWorld(decoded)));
    },
    commit: (prepared) =>
      !issued.has(prepared) || prepared.preview(world) === undefined
        ? rejection(world, "proposal")
        : execution.commit(prepared),
  });
};
type Drafts = Readonly<{
  reads: ReadonlyMap<WorldId, Revision>;
  staged: ReadonlyMap<WorldId, Construction>;
  topology: number;
  replaced: ReadonlySet<string>;
}>;

// The codec gives us detached data, not objects owned by a caller or renderer.
function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freeze(child);
  }
  return value;
}

const rejection = (world: string, reason: WorldRejected["reason"], detail?: string) =>
  new WorldRejected({ world, reason, detail });

function semanticKeys(construction: Construction) {
  const { document } = construction;
  return [
    ...semanticTargets({ worlds: [construction] }),
    ...(document.selections ?? []).map(({ id }) => ({
      kind: "selection" as const,
      world: document.id,
      id,
    })),
  ];
}

type ReferenceRecord = NamedSelection | RelationshipParticipants;
function referenceSignature(world: WorldId, record: ReferenceRecord) {
  return JSON.stringify([world, record]);
}

/** Owns committed Worlds. Preparation never writes here; publication never yields or calls adapters. */
export class WorldExecution implements WorldMutation {
  readonly #worlds = new Map<WorldId, WorldSnapshot>();
  readonly #prepared = new WeakMap<PreparedWorlds, Drafts>();
  readonly #observers = new Map<
    WorldId,
    Set<{ readonly receive: (snapshot: WorldSnapshot) => void; active: boolean }>
  >();
  /** Member high-water marks outlive restored documents and removed instances in this lineage. */
  readonly #memberHighWater = new Map<WorldId, Map<InstanceId, number>>();
  readonly #lineage = Object.freeze({});
  readonly #relationshipGrants = new Map<WorldId, Grant>();
  readonly #retired = new Map<string, Revision>();
  // A wire epoch alone cannot attest that a record was explicitly rebound.
  readonly #issuedReferences = new Set<string>();
  #topology = 0;

  private constructor() {}

  /** No mutable authority or prototype links escape through this port. */
  readonly reader: WorldReader = Object.freeze<WorldReader>({
    [readerPort]: true,
    read: (world) => this.read(world),
    observe: (world, receive) => this.observe(world, receive),
    export: (world) => this.export(world),
  });

  static open(
    documents: readonly unknown[],
    options: WorldExecutionOptions = {},
  ): WorldExecution | WorldRejected {
    const execution = new WorldExecution();
    for (const input of documents) {
      const document = decodeWorld(input);
      if (document instanceof WorldRejected) return document;
      const { id } = document;
      if (execution.#worlds.has(id)) return rejection(id, "identity");
      const staged = stageConstruction(document);
      if (staged instanceof WorldRejected) return staged;
      for (const record of [
        ...(document.selections ?? []),
        ...(document.relationshipParticipants ?? []),
      ]) {
        execution.#topology = Math.max(execution.#topology, record.referenceEpoch ?? 0);
        if (record.referenceEpoch !== undefined)
          execution.#issuedReferences.add(referenceSignature(id, record));
      }
      execution.#worlds.set(id, commitSnapshot(execution.semanticView(staged), 0));
      execution.remember(staged);
    }
    for (const { document } of execution.#worlds.values()) {
      const invalid = document.entrances.find(
        ({ destination }) => !execution.#worlds.has(destination),
      );
      if (invalid) return rejection(document.id, "entrance", invalid.destination);
    }
    const isGrant = Schema.is(GrantSchema);
    for (const grant of options.relationshipGrants ?? []) {
      if (!isGrant(grant) || !execution.#worlds.has(grant.world))
        return rejection("", "authority", "Relationship grant World");
      if (execution.#relationshipGrants.has(grant.world))
        return rejection(grant.world, "authority", "Duplicate relationship grant");
      execution.#relationshipGrants.set(grant.world, fixedGrant(grant));
    }
    const recorded = new Map<WorldId, Construction>(execution.#worlds);
    execution.invalidateSelections(recorded);
    const diagnostic = execution.reconcile(
      recorded,
      new Set(),
      undefined,
      new Set(recorded.keys()),
    );
    if (diagnostic) return diagnostic;
    for (const [world, construction] of recorded)
      execution.#worlds.set(world, commitSnapshot(execution.semanticView(construction), 0));
    return execution;
  }

  private semanticView(
    construction: Construction,
    previous?: WorldSnapshot,
    replaced?: ReadonlySet<string>,
  ): Construction {
    const generations = new Map<string, number>();
    let next = 0;
    if (previous) next = previous.revision + 1;
    for (const target of semanticKeys(construction)) {
      const key = semanticDependencyKey(target);
      let generation = next;
      if (!replaced?.has(key)) generation = previous?.generation?.(target) ?? next;
      generations.set(key, generation);
    }
    return {
      ...construction,
      lineage: this.#lineage,
      generation: (target: SemanticDependency) => generations.get(semanticDependencyKey(target)),
    };
  }

  private invalidateSelections(
    staged: Map<WorldId, Construction>,
    footprints?: Map<WorldId, EditFootprint[]>,
    restored?: WorldId,
    authorize?: (effect: EditFootprint, world: WorldId) => void,
    replaced?: ReadonlySet<string>,
  ) {
    let present: Set<string> | undefined;
    const contains = (key: string) => {
      if (!present) {
        present = new Set();
        for (const [world, before] of this.#worlds) {
          for (const target of semanticKeys(staged.get(world) ?? before))
            present.add(semanticDependencyKey(target));
        }
      }
      return present.has(key);
    };
    for (const [world, committed] of this.#worlds) {
      const view = staged.get(world) ?? committed;
      const invalidFor = (record: ReferenceRecord) => {
        let epoch = 0;
        if (
          world === restored &&
          record.referenceEpoch !== undefined &&
          this.#issuedReferences.has(referenceSignature(world, record))
        )
          epoch = record.referenceEpoch;
        return {
          has: (key: string) =>
            !contains(key) ||
            Boolean(replaced?.has(key)) ||
            (world === restored && (this.#retired.get(key) ?? -1) >= epoch),
        };
      };
      const { selections, relationshipParticipants } = view.document;
      const invalidated = selections?.map((selection) =>
        invalidateNamedSelection(selection, invalidFor(selection)),
      );
      const bindings = relationshipParticipants?.map((binding) =>
        invalidateParticipantBinding(binding, world, invalidFor(binding)),
      );
      const selectionChanged = invalidated?.some(
        (selection, index) => selection !== selections?.[index],
      );
      const bindingChanged = bindings?.some(
        (binding, index) => binding !== relationshipParticipants?.[index],
      );
      if (!selectionChanged && !bindingChanged) continue;
      const next = {
        ...view,
        document: {
          ...view.document,
          ...(selectionChanged && { selections: invalidated }),
          ...(bindingChanged && { relationshipParticipants: bindings }),
        },
      };
      const required: WorldPermission[] = [];
      if (selectionChanged) required.push("selections");
      if (bindingChanged) required.push("relationship-participants");
      const effect: EditFootprint = {
        automatic: "selection-invalidation",
        invalidatedReferences: [
          ...(invalidated ?? []).flatMap((record, index) => {
            if (record === selections?.[index]) return [];
            return [semanticDependencyKey({ kind: "selection", world, id: record.id })];
          }),
          ...(bindings ?? []).flatMap((record, index) => {
            if (record === relationshipParticipants?.[index]) return [];
            return [
              semanticDependencyKey({ kind: "relationship", world, id: record.relationship }),
            ];
          }),
        ],
        direct: [],
        changed: [],
        world: required,
        instances: [],
        owned: [],
      };
      authorize?.(effect, world);
      staged.set(world, this.semanticView(next, committed));
      if (footprints) {
        const entries = footprints.get(world) ?? [];
        entries.push(effect);
        footprints.set(world, entries);
      }
    }
  }

  private reconcile(
    staged: Map<WorldId, Construction>,
    reads: Set<WorldId>,
    footprints?: Map<WorldId, EditFootprint[]>,
    validateRecorded: ReadonlySet<WorldId> = new Set(),
    pins?: ReadonlyMap<WorldId, ReadonlyMap<NodeId, Affine>>,
  ) {
    return reconcileParticipants({
      committed: this.#worlds,
      staged,
      reads,
      validateRecorded,
      revise: (world, current, edit) => {
        const grant = this.#relationshipGrants.get(world);
        if (!grant?.permissions?.includes("relationship-participants"))
          return rejection(world, "authority", "Relationship participant grant");
        const trace: EditFootprint[] = [];
        const pinned = pins?.get(world);
        const candidate = stageConstruction(
          current.document,
          [edit],
          trace,
          { members: this.#memberHighWater.get(world) },
          (footprint) => {
            const denied = authorizeFootprint(grant, world, footprint);
            if (denied) throw denied;
          },
          pinned && new Set(pinned.keys()),
        );
        if (candidate instanceof WorldRejected) return candidate;
        for (const [id, expected] of pinned ?? []) {
          const matrix = candidate.poses.find((pose) => pose.id === id)?.matrix;
          if (!matrix || !sameAffine(matrix, expected))
            return new WorldRejected({
              world,
              reason: "relationship",
              detail: `Participant revision would change collective driver ${id}`,
              blockers: [{ kind: "relationship", id: edit.edge.id }],
            });
        }
        if (footprints) {
          const entries = footprints.get(world) ?? [];
          for (const effects of trace)
            entries.push({ ...effects, automatic: "relationship-participants" });
          footprints.set(world, entries);
        }
        return this.semanticView(candidate, this.read(world));
      },
    });
  }

  private remember({ document }: Pick<Construction, "document">) {
    let floors = this.#memberHighWater.get(document.id);
    if (!floors) {
      floors = new Map();
      this.#memberHighWater.set(document.id, floors);
    }
    for (const instance of document.reusables?.instances ?? []) {
      const prior = floors.get(instance.id) ?? 1;
      if (instance.nextMember > prior) floors.set(instance.id, instance.nextMember);
    }
  }

  read(world: WorldId): WorldSnapshot | undefined {
    return this.#worlds.get(world);
  }

  /**
   * Ordered, post-publication observations. Registrations have independent
   * lifetimes; a consumer defect cannot suppress later delivery.
   */
  observe(world: WorldId, receive: (snapshot: WorldSnapshot) => void) {
    const group = this.#observers.get(world) ?? new Set();
    this.#observers.set(world, group);
    const observer = { receive, active: true };
    group.add(observer);
    return () => {
      if (!observer.active) return;
      observer.active = false;
      group.delete(observer);
      if (!group.size && this.#observers.get(world) === group) this.#observers.delete(world);
    };
  }

  export(world: WorldId): string | WorldRejected {
    const snapshot = this.read(world);
    return snapshot ? writeWorld(snapshot.document) : rejection(world, "unknown-world");
  }

  prepare(
    changes: readonly WorldChange[],
    observe: readonly WorldId[] = [],
    trace?: true | ((effect: EditFootprint, world: WorldId) => void),
  ): PreparedWorlds | WorldRejected {
    if (!changes.length) return rejection("", "proposal");
    const staged = new Map<WorldId, Construction>();
    let footprints: Map<WorldId, EditFootprint[]> | undefined;
    if (trace) footprints = new Map();
    const pins = new Map<WorldId, ReadonlyMap<NodeId, Affine>>();
    for (const { world, edits } of changes) {
      if (staged.has(world) || !edits.length) return rejection(world, "proposal");
      const current = this.read(world);
      if (!current) return rejection(world, "unknown-world");
      const footprint: EditFootprint[] | undefined = footprints ? [] : undefined;
      const referenceEpoch = revision(this.#topology + 1);
      const authored = edits.map((edit): ConstructionEdit => {
        if (edit.kind === "put-selection")
          return {
            ...edit,
            selection: { ...edit.selection, referenceEpoch },
          };
        if (edit.kind === "bind-participants") {
          const { relationship, selection, bindings, mappings, retain } = edit.binding;
          return {
            kind: "bind-participants",
            binding: new RelationshipParticipants({
              relationship,
              referenceEpoch,
              selection,
              bindings,
              ...(mappings && { mappings }),
              ...(retain && { retain }),
            }),
          };
        }
        return edit;
      });
      let authorize: ((effect: EditFootprint) => void) | undefined;
      if (typeof trace === "function") authorize = (effect) => trace(effect, world);
      const result = stageConstruction(
        current.document,
        authored,
        footprint,
        {
          members: this.#memberHighWater.get(world),
        },
        authorize,
      );
      if (result instanceof WorldRejected) return result;
      staged.set(world, this.semanticView(result, current));
      const drivers = new Set<NodeId>();
      for (const edit of edits) {
        if (edit.kind === "transform-collective") for (const id of edit.drivers) drivers.add(id);
      }
      if (drivers.size)
        pins.set(
          world,
          new Map(
            result.poses.filter(({ id }) => drivers.has(id)).map(({ id, matrix }) => [id, matrix]),
          ),
        );
      if (footprint) footprints?.set(world, footprint);
    }
    try {
      let authorize: ((effect: EditFootprint, world: WorldId) => void) | undefined;
      if (typeof trace === "function") authorize = trace;
      this.invalidateSelections(staged, footprints, undefined, authorize);
    } catch (error) {
      if (error instanceof WorldRejected) return error;
      throw error;
    }
    const reads = new Set(observe);
    const invalid = this.reconcile(staged, reads, footprints, undefined, pins);
    if (invalid) return invalid;
    return this.proposal(staged, [...reads], footprints);
  }

  prepareRestore(world: WorldId, text: string): PreparedWorlds | WorldRejected {
    const current = this.read(world);
    if (!current) return rejection(world, "unknown-world");
    const decoded = readWorld(text);
    if (decoded instanceof WorldRejected) return rejection(world, decoded.reason, decoded.detail);
    if (decoded.id !== world) return rejection(world, "identity", decoded.id);
    const { selections, relationshipParticipants, ...records } = decoded;
    const issued = (record: ReferenceRecord) =>
      record.referenceEpoch === undefined ||
      this.#issuedReferences.has(referenceSignature(world, record));
    const document = {
      ...records,
      ...(selections && {
        selections: selections.map((record) => {
          if (issued(record)) return record;
          const { referenceEpoch: _unissued, ...authored } = record;
          return authored;
        }),
      }),
      ...(relationshipParticipants && {
        relationshipParticipants: relationshipParticipants.map((record) => {
          if (issued(record)) return record;
          const { relationship, selection, bindings, mappings, retain } = record;
          return new RelationshipParticipants({
            relationship,
            selection,
            bindings,
            ...(mappings && { mappings }),
            ...(retain && { retain }),
          });
        }),
      }),
    };
    const staged = stageConstruction(document, [], undefined, {
      relation: current.document.nextRelation,
      members: this.#memberHighWater.get(world),
    });
    if (staged instanceof WorldRejected) return staged;
    const replaced = new Set<string>();
    const present = new Set(semanticKeys(staged).map(semanticDependencyKey));
    const authoredBefore = new Set(current.document.anchors?.map(({ id }) => id));
    const authoredAfter = new Set(staged.document.anchors?.map(({ id }) => id));
    for (const target of semanticKeys(current)) {
      const key = semanticDependencyKey(target);
      if (!present.has(key)) continue;
      // World v2 cannot attest to the incarnation of a previously recycled
      // name. A restored name is also a replacement if its anchor kind changes.
      if (
        this.#retired.has(key) ||
        (target.kind === "anchor" && authoredBefore.has(target.id) !== authoredAfter.has(target.id))
      )
        replaced.add(key);
    }
    const views = new Map([[world, this.semanticView(staged, current)]]);
    this.invalidateSelections(views, undefined, world, undefined, replaced);
    const reads = new Set<WorldId>();
    const invalid = this.reconcile(views, reads, undefined, new Set([world]));
    if (invalid) return invalid;
    return this.proposal(views, [...reads], undefined, replaced);
  }

  private proposal(
    staged: ReadonlyMap<WorldId, Construction>,
    observe: readonly WorldId[],
    footprints?: ReadonlyMap<WorldId, readonly EditFootprint[]>,
    replaced: ReadonlySet<string> = new Set(),
  ): PreparedWorlds | WorldRejected {
    const affected = new Set([...observe, ...staged.keys()]);
    for (const { document } of staged.values()) {
      for (const { destination } of document.entrances) {
        if (!this.#worlds.has(destination)) return rejection(document.id, "entrance", destination);
        affected.add(destination);
      }
    }
    const reads = new Map<WorldId, Revision>();
    for (const id of affected) {
      const entry = this.#worlds.get(id);
      if (!entry) return rejection(id, "unknown-world");
      reads.set(id, entry.revision);
    }
    const views = new Map<WorldId, Construction>();
    for (const [world, construction] of staged) {
      let view = construction;
      if (!construction.generation || replaced.size)
        view = this.semanticView(construction, this.read(world), replaced);
      views.set(world, freeze(view));
    }
    for (const footprint of footprints?.values() ?? []) freeze(footprint);
    const token = freeze<PreparedWorlds>({
      [preparedBrand]: "Prepared",
      worlds: [...views.keys()],
      preview: (id: WorldId) => views.get(id),
      footprint: (id: WorldId) => footprints?.get(id),
      sources: [...reads].map(([world, revision]) => ({ world, revision })),
    });
    this.#prepared.set(token, { reads, staged: views, topology: this.#topology, replaced });
    return token;
  }

  commit(token: PreparedWorlds): readonly WorldSnapshot[] | WorldRejected {
    const drafts = this.#prepared.get(token);
    if (!drafts) return rejection("", "proposal");
    this.#prepared.delete(token);
    for (const [world, revision] of drafts.reads) {
      if (this.read(world)?.revision !== revision) return rejection(world, "stale");
    }
    if (drafts.topology !== this.#topology)
      return rejection("", "stale", "Semantic dependency topology changed");
    const publication = Object.freeze(
      [...drafts.staged].map(([id, construction]) =>
        commitSnapshot(construction, drafts.reads.get(id)! + 1),
      ),
    );
    let topologyChanged = false;
    for (const snapshot of publication) {
      const prior = this.read(snapshot.document.id)!;
      const present = new Set(semanticKeys(snapshot).map(semanticDependencyKey));
      for (const target of semanticKeys(prior)) {
        const key = semanticDependencyKey(target);
        if (present.has(key) && !drafts.replaced.has(key)) continue;
        this.#retired.set(key, revision(this.#topology + 1));
        topologyChanged = true;
      }
      if (
        JSON.stringify(prior.document.selections) !==
          JSON.stringify(snapshot.document.selections) ||
        JSON.stringify(prior.document.relationshipParticipants) !==
          JSON.stringify(snapshot.document.relationshipParticipants)
      )
        topologyChanged = true;
      for (const record of [
        ...(snapshot.document.selections ?? []),
        ...(snapshot.document.relationshipParticipants ?? []),
      ]) {
        if (record.referenceEpoch === this.#topology + 1)
          this.#issuedReferences.add(referenceSignature(snapshot.document.id, record));
      }
    }
    if (topologyChanged) this.#topology++;
    for (const snapshot of publication) this.#worlds.set(snapshot.document.id, snapshot);
    for (const snapshot of publication) this.remember(snapshot);
    for (const snapshot of publication) {
      const group = this.#observers.get(snapshot.document.id);
      if (!group?.size) continue;
      const admitted = [...group];
      queueMicrotask(() => {
        for (const observer of admitted) {
          if (!observer.active) continue;
          try {
            observer.receive(snapshot);
          } catch {
            // Delivery isolation belongs to the authority, not each consumer.
          }
        }
      });
    }
    return publication;
  }

  discard(token: PreparedWorlds) {
    this.#prepared.delete(token);
  }
}

export type ScheduledEdit = Readonly<{
  tick: number;
  order: number;
  changes: readonly WorldChange[];
}>;

/** A bounded batch of due events, supplied by an explicit logical clock, not a renderer. */
export function runScheduled(execution: WorldMutation, due: readonly ScheduledEdit[]) {
  const events = [...due].sort((a, b) => a.tick - b.tick || a.order - b.order);
  if (
    events.some(
      ({ tick, order }, i) =>
        !Number.isSafeInteger(tick) ||
        tick < 0 ||
        !Number.isSafeInteger(order) ||
        order < 0 ||
        (i > 0 && tick === events[i - 1]!.tick && order === events[i - 1]!.order),
    )
  )
    return rejection("", "schedule");
  return events.map(({ tick, order, changes }) => {
    const prepared = execution.prepare(changes);
    return {
      tick,
      order,
      outcome: prepared instanceof WorldRejected ? prepared : execution.commit(prepared),
    };
  });
}
