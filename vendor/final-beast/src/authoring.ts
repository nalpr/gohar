import { Effect, Schema } from "effect";
import { NodeId, OperationId, Revision, WorldId, operationId } from "./contracts";
import type { InstanceId, WorldPermission } from "./contracts";
import { axisSchema, SpacingSchema, StructuralEditSchema } from "./construction-records";
import type { AnchorOf } from "./constraints";
import { authorizeFootprint, fixedGrant, GrantSchema, type Grant } from "./authoring-grant";
import { openReview, openWorldReview } from "./authoring-review";
import { PointSchema } from "./spatial-affine";
import { transformAt, zero } from "./spatial-affine";
import {
  AuthoringEditSchema,
  type AuthoringEdit,
  type Construction,
  type ConstructionEdit,
  type EditFootprint,
} from "./world-construction";
import { WorldRejected } from "./world-document";
import type {
  WorldChange,
  WorldMutation,
  PreparedWorlds,
  WorldReadRevision,
  WorldSnapshot,
} from "./world-execution";

export { grant, GrantSchema, type Grant } from "./authoring-grant";

const Role = Schema.NonEmptyString;
const AxisRole = axisSchema(Role);
const AnchorRole = Schema.Struct({
  node: Role,
  scope: Schema.optionalKey(Role),
  point: Schema.optionalKey(PointSchema),
});

/**
 * Ordinary authored intentions. A node kind is presentation data; a compound
 * composition such as a planter row is an `arrange` plus `group`/`attach`
 * steps, not a foundation-specific command.
 */
const Step = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("place"),
    id: Role,
    parent: Schema.NullOr(Role),
    nodeKind: Schema.NonEmptyString,
  }),
  Schema.Struct({ kind: Schema.Literal("group"), group: Role, members: Schema.Array(Role) }),
  Schema.Struct({ kind: Schema.Literal("attach"), a: AnchorRole, b: AnchorRole }),
  Schema.Struct({
    kind: Schema.Literal("arrange"),
    distribution: Schema.Struct({
      anchors: Schema.Array(AnchorRole).check(Schema.isMinLength(2)),
      axis: AxisRole,
      spacing: SpacingSchema,
    }),
    alignments: Schema.Array(Schema.Struct({ a: AnchorRole, b: AnchorRole, axis: AxisRole })),
    references: Schema.Array(AnchorRole).check(Schema.isMinLength(1)),
    persist: Schema.optionalKey(
      Schema.Struct({
        alignments: Schema.optionalKey(Schema.Boolean),
        distribution: Schema.optionalKey(Schema.Boolean),
      }),
    ),
  }),
  Schema.Struct({ kind: Schema.Literal("translate"), node: Role, delta: Role }),
  Schema.Struct({ kind: Schema.Literal("line-end"), frame: Role, end: Role }),
]);

export const OperationDefinitionSchema = Schema.Struct({
  id: OperationId,
  version: Schema.Literal(1),
  steps: Schema.Array(Step).check(Schema.isMinLength(1)),
});
export const OperationValuesSchema = Schema.Struct({
  world: WorldId,
  targets: Schema.Record(Role, NodeId),
  points: Schema.Record(Role, PointSchema),
});
export const StructuralCommandSchema = Schema.Struct({
  world: WorldId,
  edits: Schema.Array(StructuralEditSchema).check(Schema.isMinLength(1)),
});

export type OperationDefinition = typeof OperationDefinitionSchema.Type;
export type OperationSource = typeof OperationDefinitionSchema.Encoded;
export type OperationValues = typeof OperationValuesSchema.Type;
export type OperationInput = typeof OperationValuesSchema.Encoded;
export type StructuralCommand = typeof StructuralCommandSchema.Type;

type BoundStep = Readonly<{ edit: ConstructionEdit; intent: string }>;
export class Invocation extends Schema.TaggedClass<Invocation, { readonly brand: unique symbol }>()(
  "FinalBeast/Authoring/Invocation",
  {
    definition: OperationId,
    version: Schema.Literal(1),
    world: WorldId,
    revision: Revision,
  },
) {}
export type StepEffect = Readonly<{
  intent: string;
  changed: readonly NodeId[];
  indirect: readonly NodeId[];
  world: readonly WorldPermission[];
  instances: readonly InstanceId[];
}>;
const candidateBrand: unique symbol = Symbol("FinalBeast/Authoring/Candidate");
/** Inspectable proposal, not publication authority. */
export type Candidate = Readonly<{
  invocation: Invocation;
  preview: Construction;
  steps: readonly StepEffect[];
  worlds: readonly WorldReviewView[];
  readonly [candidateBrand]: "Candidate";
}>;
export type CompiledOperation = Readonly<{
  stage: (values: unknown, expected?: WorldSnapshot) => Candidate | WorldRejected;
}>;
export type ReviewedOperation = Readonly<{
  stage: (values: unknown, expected: WorldSnapshot) => Candidate | WorldRejected;
}>;

const options = { onExcessProperty: "error" } as const;
const decodeDefinition = Schema.decodeUnknownResult(OperationDefinitionSchema);
const decodeValues = Schema.decodeUnknownResult(OperationValuesSchema);
const decodeGrant = Schema.decodeResult(GrantSchema);
const decodeStructural = Schema.decodeUnknownResult(StructuralCommandSchema);
const Edits = Schema.Array(AuthoringEditSchema).check(Schema.isMinLength(1));
const decodeEdits = Schema.decodeUnknownResult(Edits);
const WorldChangeSchema = Schema.Struct({ world: WorldId, edits: Edits });
const decodeWorldChanges = Schema.decodeUnknownResult(
  Schema.Array(WorldChangeSchema).check(Schema.isMinLength(1)),
);
const decodeGrants = Schema.decodeUnknownResult(Schema.Array(GrantSchema));

export type AuthoringWorldChange = typeof WorldChangeSchema.Type;
export type WorldReviewView = Readonly<{
  world: WorldId;
  revision: Revision;
  view: Construction;
  footprint: readonly EditFootprint[];
}>;

function grantsByWorld(grants: readonly Grant[]) {
  const decoded = decodeGrants(grants, options);
  if (decoded._tag === "Failure")
    return new WorldRejected({
      world: "",
      reason: "authority",
      detail: "grants",
      issues: [decoded.failure.issue],
    });
  const fixed = new Map<WorldId, Grant>();
  for (const grant of decoded.success) {
    if (fixed.has(grant.world))
      return new WorldRejected({
        world: grant.world,
        reason: "authority",
        detail: "duplicate grant",
      });
    fixed.set(grant.world, fixedGrant(grant));
  }
  return fixed;
}

function bindEdit(edit: AuthoringEdit, grant: Grant): ConstructionEdit {
  if (edit.kind === "reusable") return { ...edit, grant: grant.nodes };
  return edit;
}

function reviewViews(token: PreparedWorlds, bases: readonly WorldSnapshot[] = []) {
  const prior = new Map<WorldId, Construction>(bases.map((base) => [base.document.id, base]));
  const revisions = new Map(token.sources.map(({ world, revision }) => [world, revision]));
  const staged = new Set(token.worlds);
  const views: WorldReviewView[] = [];
  for (const world of new Set([...prior.keys(), ...staged])) {
    let view = token.preview(world);
    if (!view && !staged.has(world)) view = prior.get(world);
    const revision = revisions.get(world);
    if (!view || revision === undefined)
      return new WorldRejected({ world, reason: "proposal", detail: "Missing staged view" });
    views.push(
      Object.freeze({
        world,
        revision,
        view,
        footprint: token.footprint(world) ?? Object.freeze([]),
      }),
    );
  }
  return Object.freeze(views);
}

function bind(
  definition: OperationDefinition,
  values: OperationValues,
): BoundStep[] | WorldRejected {
  const world = values.world;
  const invalid = (detail: string) => new WorldRejected({ world, reason: "operation", detail });
  const target = (role: string): NodeId => {
    if (!Object.hasOwn(values.targets, role)) throw invalid(`Unknown target role ${role}`);
    return values.targets[role]!;
  };
  const point = (role: string) => {
    if (!Object.hasOwn(values.points, role)) throw invalid(`Unknown point role ${role}`);
    return values.points[role]!;
  };
  const axis = (role: typeof AxisRole.Type) =>
    role.kind === "local" ? { ...role, frame: target(role.frame) } : role;
  const anchor = (role: {
    node: string;
    scope?: string;
    point?: { x: number; y: number };
  }): AnchorOf<NodeId> => {
    const node = target(role.node);
    const scope = role.scope === undefined ? node : target(role.scope);
    return { node, scope, point: role.point ? { ...role.point } : zero };
  };
  try {
    return definition.steps.map((step): BoundStep => {
      switch (step.kind) {
        case "place": {
          const id = target(step.id);
          const parent = step.parent === null ? null : target(step.parent);
          return {
            intent: "place",
            edit: {
              kind: "place",
              node: { id, kind: step.nodeKind, parent, pose: transformAt(0, 0) },
            },
          };
        }
        case "group": {
          const id = target(step.group);
          const members = step.members.map(target);
          return {
            intent: "group",
            edit: { kind: "group", id, parent: null, members },
          };
        }
        case "attach":
          return {
            intent: "attach",
            edit: { kind: "attach", a: anchor(step.a), b: anchor(step.b) },
          };
        case "arrange": {
          const distribution = {
            anchors: step.distribution.anchors.map(anchor),
            axis: axis(step.distribution.axis),
            spacing: step.distribution.spacing,
          };
          if (
            new Set(distribution.anchors.map(({ node }) => node)).size !==
            distribution.anchors.length
          )
            throw invalid("Distribution anchors must be distinct");
          const alignments = step.alignments.map(({ a, b, axis: spec }) => ({
            a: anchor(a),
            b: anchor(b),
            axis: axis(spec),
          }));
          return {
            intent: "arrange",
            edit: {
              kind: "arrange",
              spec: {
                distribution,
                alignments,
                references: step.references.map(anchor),
                ...(step.persist ? { persist: step.persist } : {}),
              },
            },
          };
        }
        case "translate":
          return {
            intent: "translate",
            edit: { kind: "move", id: target(step.node), edit: { translate: point(step.delta) } },
          };
        case "line-end": {
          const frame = target(step.frame);
          return {
            intent: "line-end",
            edit: { kind: "line-end", frame, end: point(step.end) },
          };
        }
      }
    });
  } catch (error) {
    if (error instanceof WorldRejected) return error;
    throw error;
  }
}

/**
 * One grant-bound authoring interface over the committed World authority.
 * Callers choose grants; definitions, commands and tools cannot grant
 * themselves access. Staging checks direct targets and every changed identity,
 * including descendants and solver followers.
 */
export class Authoring {
  readonly #candidates = new WeakMap<Candidate, PreparedWorlds>();
  readonly #execution: WorldMutation;

  constructor(execution: WorldMutation) {
    this.#execution = execution;
  }

  /** Issue detached capabilities only at the composition root. Copy the grant before handing off. */
  reviewed(grant: Grant): ReviewPorts {
    const fixed = fixedGrant(grant);
    // This issuer is not shared with automation (or another reviewed handle).
    const scoped = new Authoring(this.#execution);
    const stale = () => new WorldRejected({ world: fixed.world, reason: "stale" });
    const current = (expected: WorldSnapshot) =>
      !!expected && scoped.#execution.read(fixed.world) === expected;
    const authoring: ReviewedAuthoring = Object.freeze({
      compile: (definition: unknown) => {
        const compiled = scoped.compile(definition, fixed);
        return compiled instanceof WorldRejected
          ? compiled
          : Object.freeze({
              stage: (values: unknown, expected: WorldSnapshot) =>
                current(expected) ? compiled.stage(values, expected) : stale(),
            });
      },
      stageEdits: (edits: readonly AuthoringEdit[], expected: WorldSnapshot) =>
        current(expected) ? scoped.stageEdits(edits, fixed, expected) : stale(),
      stageStructural: (command: unknown, expected: WorldSnapshot) =>
        current(expected) ? scoped.stageStructural(command, fixed, expected) : stale(),
    });
    return Object.freeze({
      authoring,
      review: (base: WorldSnapshot) =>
        openReview(
          base,
          () => scoped.#execution.read(fixed.world),
          (candidate) => scoped.#admit(candidate, base),
        ),
    });
  }

  automation(grant: Grant): Automation {
    const fixed = fixedGrant(grant);
    const scoped = new Authoring(this.#execution);
    return Object.freeze({
      perform: (definition: unknown, values: unknown) => scoped.perform(definition, values, fixed),
      apply: (edits: readonly AuthoringEdit[], expected: WorldSnapshot) => {
        const candidate = scoped.stageEdits(edits, fixed, expected);
        return candidate instanceof WorldRejected ? candidate : scoped.commit(candidate);
      },
    });
  }

  reviewedWorlds(grants: readonly Grant[]): ReviewedWorldAuthoring {
    const fixed = grantsByWorld(grants);
    return Object.freeze({
      checkAvailability: (requirements: readonly DirectRequirements[]) => {
        if (fixed instanceof WorldRejected) return fixed;
        for (const { world, nodes, permissions = [], instances = [] } of requirements) {
          const denied = authorizeFootprint(fixed.get(world), world, {
            direct: nodes,
            changed: [],
            world: permissions,
            instances,
            owned: [],
          });
          if (denied) return denied;
        }
      },
      preflight: (
        changes: readonly AuthoringWorldChange[],
        bases: readonly WorldSnapshot[],
      ): Feasibility => {
        const result = this.#inspectWorlds(changes, bases, fixed);
        if (result instanceof WorldRejected) return { kind: "blocked", cause: result };
        return Object.freeze({ kind: "feasible", ...result });
      },
      review: (bases: readonly WorldSnapshot[]) => {
        const captured = Object.freeze([...bases]);
        return openWorldReview(
          captured[0]?.document?.id ?? "",
          () => this.#checkBases(captured),
          (changes, sources) => {
            const outdated = sources?.find(
              ({ world, revision }) => this.#execution.read(world)?.revision !== revision,
            );
            if (outdated) return new WorldRejected({ world: outdated.world, reason: "stale" });
            const token = this.#prepareWorlds(changes, captured, fixed);
            if (token instanceof WorldRejected) return token;
            if (sources) {
              const expected = new Map(sources.map(({ world, revision }) => [world, revision]));
              const changed = token.sources.find(
                ({ world, revision }) => expected.get(world) !== revision,
              );
              if (changed || expected.size !== token.sources.length) {
                this.#execution.discard(token);
                return new WorldRejected({
                  world: changed?.world ?? "",
                  reason: "stale",
                  detail: "Preflight dependencies changed",
                });
              }
            }
            const worlds = reviewViews(token, captured);
            if (worlds instanceof WorldRejected) {
              this.#execution.discard(token);
              return worlds;
            }
            return {
              worlds,
              sources: token.sources,
              publish: () => {
                const committed = this.#execution.commit(token);
                if (committed instanceof WorldRejected) return committed;
              },
              discard: () => this.#execution.discard(token),
            };
          },
        );
      },
    });
  }

  automationWorlds(grants: readonly Grant[]): WorldAutomation {
    const fixed = grantsByWorld(grants);
    return Object.freeze({
      preview: (changes: readonly AuthoringWorldChange[], bases: readonly WorldSnapshot[]) => {
        const result = this.#inspectWorlds(changes, bases, fixed);
        if (result instanceof WorldRejected) return result;
        return result.worlds;
      },
      apply: (changes: readonly AuthoringWorldChange[], bases: readonly WorldSnapshot[]) => {
        const token = this.#prepareWorlds(changes, Object.freeze([...bases]), fixed);
        if (token instanceof WorldRejected) return token;
        return this.#execution.commit(token);
      },
    });
  }

  #inspectWorlds(
    changes: readonly AuthoringWorldChange[],
    bases: readonly WorldSnapshot[],
    grants: ReadonlyMap<WorldId, Grant> | WorldRejected,
  ) {
    const captured = Object.freeze([...bases]);
    const token = this.#prepareWorlds(changes, captured, grants);
    if (token instanceof WorldRejected) return token;
    try {
      const worlds = reviewViews(token, captured);
      if (worlds instanceof WorldRejected) return worlds;
      return { worlds, sources: token.sources };
    } finally {
      this.#execution.discard(token);
    }
  }

  #checkBases(bases: readonly WorldSnapshot[]) {
    if (!bases.length)
      return new WorldRejected({ world: "", reason: "proposal", detail: "Expected World bases" });
    const seen = new Set<WorldId>();
    for (const base of bases) {
      const world = base?.document?.id;
      if (!world || this.#execution.read(world) !== base)
        return new WorldRejected({ world: world ?? "", reason: "stale" });
      if (seen.has(world))
        return new WorldRejected({ world, reason: "proposal", detail: "Duplicate World base" });
      seen.add(world);
    }
  }

  #prepareWorlds(
    changes: readonly AuthoringWorldChange[],
    bases: readonly WorldSnapshot[],
    grants: ReadonlyMap<WorldId, Grant> | WorldRejected,
  ) {
    if (grants instanceof WorldRejected) return grants;
    const decoded = decodeWorldChanges(changes, options);
    if (decoded._tag === "Failure")
      return new WorldRejected({
        world: "",
        reason: "operation",
        detail: "construction edits",
        issues: [decoded.failure.issue],
      });
    const stale = this.#checkBases(bases);
    if (stale) return stale;
    const observed = bases.map(({ document }) => document.id);
    const bound: WorldChange[] = [];
    for (const { world, edits } of decoded.success) {
      const permitted = grants.get(world);
      if (!permitted)
        return new WorldRejected({
          world,
          reason: "authority",
          detail: "grant World",
          denied: { kind: "world" },
        });
      if (!observed.includes(world))
        return new WorldRejected({ world, reason: "stale", detail: "Missing expected World base" });
      bound.push({ world, edits: edits.map((edit) => bindEdit(edit, permitted)) });
    }
    const token = this.#execution.prepare(bound, observed, (effect, world) => {
      const denied = authorizeFootprint(grants.get(world), world, effect);
      if (denied) throw denied;
      if (!observed.includes(world))
        throw new WorldRejected({ world, reason: "stale", detail: "Missing expected World base" });
    });
    if (token instanceof WorldRejected) return token;
    const unavailable = this.#checkBases(bases);
    if (unavailable) {
      this.#execution.discard(token);
      return unavailable;
    }
    return token;
  }

  compile(definition: unknown, grant: Grant): CompiledOperation | WorldRejected {
    const permitted = decodeGrant(grant, options);
    if (permitted._tag === "Failure")
      return new WorldRejected({
        world: "",
        reason: "authority",
        detail: "grant",
        issues: [permitted.failure.issue],
      });
    const authored = decodeDefinition(definition);
    if (authored._tag === "Failure")
      return new WorldRejected({
        world: permitted.success.world,
        reason: "operation",
        detail: "definition",
        issues: [authored.failure.issue],
      });
    return Object.freeze({
      stage: (values, expected) =>
        this.#stageOperation(authored.success, permitted.success, values, expected),
    });
  }

  #stageOperation(
    definition: OperationDefinition,
    grant: Grant,
    values: unknown,
    expected?: WorldSnapshot,
  ) {
    const input = decodeValues(values);
    if (input._tag === "Failure")
      return new WorldRejected({
        world: grant.world,
        reason: "operation",
        detail: "command",
        issues: [input.failure.issue],
      });
    if (input.success.world !== grant.world)
      return new WorldRejected({
        world: input.success.world,
        reason: "authority",
        detail: "grant World",
      });
    const bound = bind(definition, input.success);
    if (bound instanceof WorldRejected) return bound;
    return this.#stageBound(definition.id, definition.version, grant, bound, expected);
  }

  /** One-shot compile and stage, preserving the granted World and expected revision. */
  begin(definition: unknown, grant: Grant, values: unknown, expected?: WorldSnapshot) {
    const compiled = this.compile(definition, grant);
    return compiled instanceof WorldRejected ? compiled : compiled.stage(values, expected);
  }

  /**
   * Stage ordinary construction edits with an externally supplied grant. The
   * grant is checked against direct targets and the complete staged footprint;
   * a changed identity never authorizes itself.
   */
  stageEdits(edits: readonly AuthoringEdit[], grant: Grant, expected: WorldSnapshot) {
    const permitted = decodeGrant(grant, options);
    if (permitted._tag === "Failure")
      return new WorldRejected({
        world: grant.world,
        reason: "authority",
        detail: "grant",
        issues: [permitted.failure.issue],
      });
    const decoded = decodeEdits(edits, options);
    if (decoded._tag === "Failure")
      return new WorldRejected({
        world: grant.world,
        reason: "operation",
        detail: "construction edits",
        issues: [decoded.failure.issue],
      });
    return this.#stageBound(
      operationId("construction.edit"),
      1,
      permitted.success,
      decoded.success.map((edit) => ({
        edit: bindEdit(edit, permitted.success),
        intent: edit.kind,
      })),
      expected,
    );
  }

  /** Stage direct authoring intent with the same grants and effects as compiled operations. */
  stageStructural(command: unknown, grant: Grant, expected: WorldSnapshot) {
    const input = decodeStructural(command);
    if (input._tag === "Failure")
      return new WorldRejected({
        world: expected.document.id,
        reason: "operation",
        detail: "structural command",
        issues: [input.failure.issue],
      });
    const { world, edits } = input.success;
    if (grant.world !== world)
      return new WorldRejected({ world, reason: "authority", detail: "grant World" });
    return this.stageEdits(edits, grant, expected);
  }

  #stageBound(
    definition: OperationId,
    version: 1,
    grant: Grant,
    bound: readonly BoundStep[],
    expected: WorldSnapshot | undefined,
  ) {
    const { world } = grant;
    const base = this.#execution.read(world);
    if (expected && base !== expected) return new WorldRejected({ world, reason: "stale" });
    if (!base) return new WorldRejected({ world, reason: "unknown-world" });
    const token = this.#execution.prepare(
      [{ world, edits: bound.map(({ edit }) => edit) }],
      [],
      (effect, affected) => {
        const denied = authorizeFootprint(grant, affected, effect);
        if (denied) throw denied;
      },
    );
    if (token instanceof WorldRejected) return token;
    if (this.#execution.read(world) !== base) {
      this.#execution.discard(token);
      return new WorldRejected({ world, reason: "stale" });
    }
    const worlds = reviewViews(token);
    const preview = token.preview(world);
    if (worlds instanceof WorldRejected || !preview) {
      this.#execution.discard(token);
      if (worlds instanceof WorldRejected) return worlds;
      return new WorldRejected({ world, reason: "proposal", detail: "Missing staged view" });
    }
    const invocation = Object.freeze(
      new Invocation({
        definition,
        version,
        world,
        revision: base.revision,
      }),
    );
    const steps: StepEffect[] = [];
    let index = 0;
    for (const { direct, changed, world: permissions, instances, automatic } of token.footprint(
      world,
    ) ?? []) {
      const intent = automatic ?? bound[index++]?.intent ?? "unattributed";
      steps.push(
        Object.freeze({
          intent,
          changed,
          world: permissions,
          instances,
          indirect: Object.freeze(changed.filter((id) => !direct.includes(id))),
        }),
      );
    }
    const candidate = Object.freeze<Candidate>({
      invocation,
      steps: Object.freeze(steps),
      preview,
      worlds,
      [candidateBrand]: "Candidate",
    });
    this.#candidates.set(candidate, token);
    return candidate;
  }

  commit(candidate: Candidate) {
    const token = this.#candidates.get(candidate);
    if (!token)
      return new WorldRejected({ world: candidate?.invocation?.world ?? "", reason: "proposal" });
    this.#candidates.delete(candidate);
    const result = this.#execution.commit(token);
    return result instanceof WorldRejected ? result : result[0]!;
  }

  discard(candidate: Candidate) {
    const token = this.#candidates.get(candidate);
    if (token) this.#execution.discard(token);
    this.#candidates.delete(candidate);
  }

  /** Compile and execute one operation without retaining a caller-visible candidate. */
  perform(definition: unknown, values: unknown, grant: Grant) {
    const compiled = this.compile(definition, grant);
    return compiled instanceof WorldRejected
      ? Effect.fail(compiled)
      : this.execute(compiled, values);
  }

  execute(operation: CompiledOperation, values: unknown) {
    return Effect.scoped(
      Effect.gen({ self: this }, function* () {
        const candidate = yield* Effect.acquireRelease(
          Effect.suspend(() => {
            const staged = operation.stage(values);
            return staged instanceof WorldRejected ? Effect.fail(staged) : Effect.succeed(staged);
          }),
          (staged) => Effect.sync(() => this.discard(staged)),
        );
        const result = this.commit(candidate);
        return result instanceof WorldRejected ? yield* result : result;
      }),
    );
  }

  #admit(candidate: Candidate, base: WorldSnapshot): ViewProposal | WorldRejected {
    const token = this.#candidates.get(candidate);
    const world = base.document.id;
    if (
      !token ||
      candidate.invocation.world !== world ||
      candidate.invocation.revision !== base.revision
    )
      return new WorldRejected({ world, reason: "proposal" });
    // A candidate can enter only one review. No other holder gains a publication callback.
    this.#candidates.delete(candidate);
    return {
      view: candidate.preview,
      worlds: candidate.worlds,
      publish: () => {
        const committed = this.#execution.commit(token);
        if (committed instanceof WorldRejected) return committed;
      },
      discard: () => this.#execution.discard(token),
    };
  }
}

export type ViewProposal = Readonly<{
  view: Construction;
  worlds: readonly WorldReviewView[];
  publish: () => WorldRejected | undefined;
  discard: () => void;
}>;

export type ReviewedAuthoring = Readonly<{
  compile: (definition: unknown) => ReviewedOperation | WorldRejected;
  stageEdits: (
    edits: readonly AuthoringEdit[],
    expected: WorldSnapshot,
  ) => Candidate | WorldRejected;
  stageStructural: (command: unknown, expected: WorldSnapshot) => Candidate | WorldRejected;
}>;
export type OpenReview = (base: WorldSnapshot) => ReturnType<typeof openReview>;
export type ReviewPorts = Readonly<{ authoring: ReviewedAuthoring; review: OpenReview }>;
export type DirectRequirements = Readonly<{
  world: WorldId;
  nodes: readonly NodeId[];
  permissions?: readonly WorldPermission[];
  instances?: readonly InstanceId[];
}>;
export type Feasibility =
  | Readonly<{
      kind: "feasible";
      worlds: readonly WorldReviewView[];
      sources: readonly WorldReadRevision[];
    }>
  | Readonly<{ kind: "blocked"; cause: WorldRejected }>;
export type ReviewedWorldAuthoring = Readonly<{
  checkAvailability: (requirements: readonly DirectRequirements[]) => WorldRejected | undefined;
  preflight: (
    changes: readonly AuthoringWorldChange[],
    bases: readonly WorldSnapshot[],
  ) => Feasibility;
  review: (bases: readonly WorldSnapshot[]) => ReturnType<typeof openWorldReview>;
}>;
export type WorldAutomation = Readonly<{
  preview: (
    changes: readonly AuthoringWorldChange[],
    bases: readonly WorldSnapshot[],
  ) => readonly WorldReviewView[] | WorldRejected;
  apply: (
    changes: readonly AuthoringWorldChange[],
    bases: readonly WorldSnapshot[],
  ) => readonly WorldSnapshot[] | WorldRejected;
}>;

export type Automation = Readonly<{
  perform: (definition: unknown, values: unknown) => Effect.Effect<WorldSnapshot, WorldRejected>;
  apply: (
    edits: readonly AuthoringEdit[],
    expected: WorldSnapshot,
  ) => WorldSnapshot | WorldRejected;
}>;
