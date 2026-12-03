import { Schema, SchemaIssue } from "effect";

/**
 * Shared semantic vocabulary. Brands are compile-time only: encoded documents
 * remain ordinary strings and numbers. Authored literals at trusted definition
 * sites use the constructor helpers below; persisted and external input goes
 * through the corresponding Schema.
 */
export const WorldId = Schema.NonEmptyString.pipe(
  Schema.brand("WorldId"),
  Schema.annotate({ description: "Stable identity of one independently committed World." }),
);
export const NodeId = Schema.NonEmptyString.pipe(
  Schema.brand("NodeId"),
  Schema.annotate({ description: "Authored or generated spatial node within one World." }),
);
export const RelationshipId = Schema.NonEmptyString.pipe(
  Schema.brand("RelationshipId"),
  Schema.annotate({ description: "System-allocated persistent relationship identity." }),
);
export const DefinitionId = Schema.NonEmptyString.pipe(
  Schema.brand("DefinitionId"),
  Schema.annotate({ description: "Identity of an authored versioned definition." }),
);
export const InstanceId = Schema.NonEmptyString.pipe(
  Schema.brand("InstanceId"),
  Schema.annotate({ description: "Authored reusable or path-run instance identity." }),
);
export const AreaId = Schema.NonEmptyString.pipe(
  Schema.brand("AreaId"),
  Schema.annotate({ description: "Authored Area identity within one World." }),
);
export const EntranceId = Schema.NonEmptyString.pipe(
  Schema.brand("EntranceId"),
  Schema.annotate({ description: "Authored entrance binding identity within one World." }),
);
export const DefinitionVersion = Schema.Int.check(Schema.isGreaterThan(0)).pipe(
  Schema.brand("DefinitionVersion"),
  Schema.annotate({ description: "Positive authored definition version, not a live revision." }),
);
export const Revision = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.brand("Revision"),
  Schema.annotate({ description: "Committed revision within a running World's lineage." }),
);
export const Allocation = Schema.Int.check(Schema.isGreaterThan(0)).pipe(
  Schema.brand("Allocation"),
  Schema.annotate({ description: "Lineage-local allocation serial or high-water mark." }),
);
export const OperationId = Schema.NonEmptyString.pipe(Schema.brand("OperationId"));
export const RuntimeTick = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).pipe(
  Schema.brand("RuntimeTick"),
  Schema.annotate({ description: "Fixed-step runtime position, not a committed revision." }),
);
export class DefinitionRef extends Schema.Class<DefinitionRef, { readonly brand: unique symbol }>(
  "FinalBeast/DefinitionRef",
)({
  id: DefinitionId,
  version: DefinitionVersion,
}) {}

export type WorldId = typeof WorldId.Type;
export type NodeId = typeof NodeId.Type;
export type RelationshipId = typeof RelationshipId.Type;
export type DefinitionId = typeof DefinitionId.Type;
export type InstanceId = typeof InstanceId.Type;
export type AreaId = typeof AreaId.Type;
export type EntranceId = typeof EntranceId.Type;
export type DefinitionVersion = typeof DefinitionVersion.Type;
export type Revision = typeof Revision.Type;
export type Allocation = typeof Allocation.Type;
export type OperationId = typeof OperationId.Type;
export type RuntimeTick = typeof RuntimeTick.Type;

/** Trusted authored-literal constructors; not a substitute for Schema decoding at a boundary. */
export const worldId = (value: string): WorldId => value as WorldId;
export const nodeId = (value: string): NodeId => value as NodeId;
export const relationshipId = (value: string): RelationshipId => value as RelationshipId;
export const definitionId = (value: string): DefinitionId => value as DefinitionId;
export const instanceId = (value: string): InstanceId => value as InstanceId;
/** A reusable instance intentionally materializes a root node with the same wire spelling. */
export const reusableRootNode = (value: InstanceId): NodeId => nodeId(value);
export const areaId = (value: string): AreaId => value as AreaId;
export const entranceId = (value: string): EntranceId => value as EntranceId;
export const definitionVersion = (value: number): DefinitionVersion => value as DefinitionVersion;
export const definitionRef = (id: string, version: number) =>
  new DefinitionRef({ id: definitionId(id), version: definitionVersion(version) });
export const revision = (value: number): Revision => value as Revision;
export const allocation = (value: number): Allocation => value as Allocation;
export const operationId = (value: string): OperationId => value as OperationId;
export const runtimeTick = (value: number): RuntimeTick => value as RuntimeTick;

export const WorldPermission = Schema.Literals([
  "area-policy",
  "entrances",
  "path-run-library",
  "reusable-library",
  "selections",
  "relationship-participants",
]);
export type WorldPermission = typeof WorldPermission.Type;

/** Objective rejection categories callers can switch on. Detail is explanatory only. */
export const RejectionReason = Schema.Literals([
  "document",
  "document-version",
  "unknown-world",
  "identity",
  "hierarchy",
  "dependency",
  "transform",
  "relationship",
  "path",
  "path-run",
  "reusable",
  "area",
  "entrance",
  "stale",
  "operation",
  "gesture",
  "authority",
  "proposal",
  "schedule",
]);
export type RejectionReason = typeof RejectionReason.Type;

const defaultFormat = SchemaIssue.makeFormatterDefault();

/** Human-readable diagnostics for terminals, tools and test failures. */
export function explain(error: {
  readonly world: string;
  readonly reason: string;
  readonly detail?: string;
  readonly issues?: readonly SchemaIssue.Issue[];
}): string {
  const head = `${error.reason}${error.world ? ` in ${error.world}` : ""}${error.detail ? `: ${error.detail}` : ""}`;
  if (!error.issues?.length) return head;
  return `${head}\n${error.issues.map(defaultFormat).join("\n")}`;
}
