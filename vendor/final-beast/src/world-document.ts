import { Schema, SchemaIssue } from "effect";
import {
  Allocation,
  EntranceId,
  NodeId,
  RejectionReason,
  WorldId,
  WorldPermission,
  allocation,
  worldId,
} from "./contracts";
import { ConstructionRecords } from "./construction-records";
import { AreaSchema, AreaPolicySchema } from "./areas";
import { AttachmentRejected } from "./constraints";
import { PointSchema } from "./spatial-affine";
import { PathRunsSchema } from "./path-run";
import { ReusableRecordsSchema, ReusableRejected } from "./reusable-construction";
import { RelationshipParticipants } from "./relationship-participants";
import { NamedSelectionSchema } from "./selection";
import { AuthoredAnchorSchema, SemanticIssueSchema, SemanticTargetSchema } from "./semantic-query";
import { DependencyRejected } from "./dependency-evaluation";

export const WORLD_DOCUMENT_VERSION = 2;

export const WorldEntranceSchema = Schema.Struct({
  id: EntranceId,
  object: NodeId,
  destination: WorldId,
  point: PointSchema,
  focus: PointSchema,
  zoom: Schema.Finite,
  radius: Schema.Finite,
  apertureRadius: Schema.Finite,
});

export const WorldDocumentSchema = Schema.Struct({
  version: Schema.Literal(WORLD_DOCUMENT_VERSION),
  id: WorldId,
  nextRelation: Allocation,
  ...ConstructionRecords.fields,
  pathRuns: Schema.optionalKey(PathRunsSchema),
  reusables: Schema.optionalKey(ReusableRecordsSchema),
  areas: Schema.Array(AreaSchema),
  areaPolicy: AreaPolicySchema,
  entrances: Schema.Array(WorldEntranceSchema),
  anchors: Schema.optionalKey(Schema.Array(AuthoredAnchorSchema)),
  selections: Schema.optionalKey(Schema.Array(NamedSelectionSchema)),
  relationshipParticipants: Schema.optionalKey(Schema.Array(RelationshipParticipants)),
});

export type WorldDocument = typeof WorldDocumentSchema.Type;
export type WorldSource = typeof WorldDocumentSchema.Encoded;
export type WorldNode = WorldDocument["nodes"][number];
export type WorldPath = WorldDocument["paths"][number];
export type WorldEntrance = WorldDocument["entrances"][number];

const Blocker = Schema.Struct({
  kind: Schema.Literals([
    "child",
    "path",
    "entrance",
    "participant",
    "scope",
    "frame",
    "managed",
    "placement",
    "relationship",
    "anchor",
    "selection",
  ]),
  id: Schema.String,
});
export type StructuralBlocker = typeof Blocker.Type;
const Denial = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("world") }),
  Schema.Struct({ kind: Schema.Literal("permission"), permission: WorldPermission }),
  Schema.Struct({ kind: Schema.Literal("node"), id: NodeId }),
  Schema.Struct({ kind: Schema.Literal("instance"), id: Schema.String }),
]);
const ParticipantProblem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literals(["selection-retired", "invalid-count", "recorded-mismatch"]),
  }),
  Schema.Struct({ kind: Schema.Literal("missing-role"), target: SemanticTargetSchema }),
]);

export class WorldRejected extends Schema.TaggedError<
  WorldRejected,
  { readonly brand: unique symbol }
>()("FinalBeast/World/Rejected", {
  world: Schema.String, // Empty when input could not yet identify a World.
  reason: RejectionReason,
  detail: Schema.optional(Schema.String),
  issues: Schema.optional(Schema.Array(Schema.declare(SchemaIssue.isIssue))),
  relationship: Schema.optional(Schema.instanceOf(AttachmentRejected)),
  reusable: Schema.optional(Schema.instanceOf(ReusableRejected)),
  blockers: Schema.optional(Schema.Array(Blocker)),
  denied: Schema.optional(Denial),
  dependency: Schema.optional(Schema.instanceOf(DependencyRejected)),
  semanticIssues: Schema.optional(Schema.Array(SemanticIssueSchema)),
  participant: Schema.optional(ParticipantProblem),
}) {}

const decode = Schema.decodeUnknownResult(WorldDocumentSchema);
const encode = Schema.encodeSync(WorldDocumentSchema);

export const writeWorld = (document: WorldDocument) => JSON.stringify(encode(document));

export function decodeWorld(value: unknown): WorldDocument | WorldRejected {
  if (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    value.version !== WORLD_DOCUMENT_VERSION
  )
    return new WorldRejected({
      world: "",
      reason: "document-version",
      detail: `Expected World v${WORLD_DOCUMENT_VERSION}.`,
    });
  const result = decode(value, { onExcessProperty: "error" });
  return result._tag === "Success"
    ? result.success
    : new WorldRejected({ world: "", reason: "document", issues: [result.failure.issue] });
}

export function readWorld(text: string): WorldDocument | WorldRejected {
  try {
    return decodeWorld(JSON.parse(text));
  } catch {
    return new WorldRejected({ world: "", reason: "document" });
  }
}

export function emptyWorld(id: string): WorldDocument {
  return {
    version: WORLD_DOCUMENT_VERSION,
    id: worldId(id),
    nextRelation: allocation(1),
    nodes: [],
    edges: [],
    paths: [],
    areas: [],
    areaPolicy: "strongest",
    entrances: [],
  };
}
