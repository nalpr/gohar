import { expect, test } from "bun:test";
import type { Candidate, ReviewedAuthoring } from "./authoring";
import type {
  Allocation,
  AreaId,
  DefinitionId,
  DefinitionVersion,
  EntranceId,
  InstanceId,
  NodeId,
  RelationshipId,
  Revision,
  RuntimeTick,
  WorldId,
} from "./contracts";
import type { RuntimeObservation } from "./observation-session";
import type { PathRunInstance } from "./path-run";
import type { AuthoringEdit } from "./world-construction";
import type { WorldEntrance, WorldNode } from "./world-document";
import type { WorldMutation, WorldReader, WorldSnapshot } from "./world-execution";

test("the negative controls are checked by the compiler, not executed", () => {
  const controls = (
    reader: WorldReader,
    tool: ReviewedAuthoring,
    node: WorldNode,
    entrance: WorldEntrance,
    run: PathRunInstance,
    world: WorldId,
    relation: RelationshipId,
    area: AreaId,
    entry: EntranceId,
    instance: InstanceId,
    definition: DefinitionId,
    version: DefinitionVersion,
    revision: Revision,
    tick: RuntimeTick,
    snapshot: WorldSnapshot,
    sample: RuntimeObservation,
    candidate: Candidate,
    edit: AuthoringEdit,
    authority: WorldMutation,
  ) => {
    reader.read(world);
    tool.stageEdits([edit], snapshot);
    // @ts-expect-error a node ID cannot name a World
    reader.read(node.id);
    // @ts-expect-error a reader does not prepare
    const missingPrepare = reader.prepare;
    // @ts-expect-error mutable authority cannot be passed as a reader
    const leakedAuthority: WorldReader = authority;
    // @ts-expect-error a tool cannot publish candidates
    tool.commit(candidate);
    // @ts-expect-error the staging port does not take a grant
    tool.stageEdits([edit], snapshot, { world, nodes: [node.id] });
    // @ts-expect-error observations do not carry committed revision authority
    tool.stageEdits([edit], sample);
    // @ts-expect-error all candidate fields except its issuance brand are correct
    const forged: Candidate = {
      invocation: candidate.invocation,
      preview: candidate.preview,
      steps: candidate.steps,
    };
    // @ts-expect-error a relationship ID does not name a node
    const parent: WorldNode["parent"] = relation;
    // @ts-expect-error an Area ID is not an entrance ID
    const wrongEntry: WorldEntrance["id"] = area;
    // @ts-expect-error destination must be a World
    const wrongDestination: WorldEntrance["destination"] = entry;
    // @ts-expect-error an instance does not identify its definition
    const wrongDefinition: PathRunInstance["definition"] = instance;
    // @ts-expect-error definition ID is not a path frame
    const wrongFrame: NodeId = definition;
    // @ts-expect-error a runtime tick is not a committed revision
    const wrongRevision: Revision = tick;
    // @ts-expect-error allocation is not a definition version
    const wrongAllocation: Allocation = version;
    // @ts-expect-error a committed revision is not a definition version
    const wrongVersion: PathRunInstance["resolved"] = revision;
    return [
      forged,
      parent,
      wrongEntry,
      wrongDestination,
      wrongDefinition,
      wrongFrame,
      wrongRevision,
      wrongAllocation,
      wrongVersion,
      missingPrepare,
      leakedAuthority,
      entrance,
      run,
    ];
  };
  expect(typeof controls).toBe("function");
});
