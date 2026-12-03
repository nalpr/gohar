import { Schema } from "effect";
import { InstanceId, NodeId, WorldId, WorldPermission, nodeId, worldId } from "./contracts";
import type { EditFootprint } from "./world-construction";
import { WorldRejected } from "./world-document";

export const GrantSchema = Schema.Struct({
  world: WorldId,
  nodes: Schema.Array(NodeId),
  permissions: Schema.optionalKey(Schema.Array(WorldPermission)),
  instances: Schema.optionalKey(Schema.Array(InstanceId)),
});
export type Grant = typeof GrantSchema.Type;

/** Trusted authored-literal grant constructor. Grants remain externally supplied. */
export function grant(
  world: string,
  nodes: readonly string[],
  permissions?: readonly WorldPermission[],
  instances?: readonly InstanceId[],
): Grant {
  return {
    world: worldId(world),
    nodes: nodes.map(nodeId),
    ...(permissions && { permissions }),
    ...(instances && { instances }),
  };
}

export function fixedGrant({ world, nodes, permissions, instances }: Grant): Grant {
  return Object.freeze({
    world,
    nodes: Object.freeze([...nodes]),
    ...(permissions && { permissions: Object.freeze([...permissions]) }),
    ...(instances && { instances: Object.freeze([...instances]) }),
  });
}

export function authorizeFootprint(
  grant: Grant | undefined,
  world: WorldId | undefined,
  { direct, changed, world: required, instances, owned }: EditFootprint,
): WorldRejected | undefined {
  const deny = (detail: string, denied: NonNullable<WorldRejected["denied"]>) =>
    new WorldRejected({ world: world ?? "", reason: "authority", detail, denied });
  if (!grant || grant.world !== world) return deny("grant World", { kind: "world" });
  const deniedWorld = required.find((permission) => !grant.permissions?.includes(permission));
  if (deniedWorld !== undefined)
    return deny(`World permission: ${deniedWorld}`, {
      kind: "permission",
      permission: deniedWorld,
    });
  const allowed = new Set(grant.nodes);
  const denied =
    direct.find((id) => !allowed.has(id)) ??
    changed.find((id) => !allowed.has(id) && !owned.includes(id));
  if (denied !== undefined) return deny(denied, { kind: "node", id: denied });
  const deniedInstance = instances.find((id) => !grant.instances?.includes(id));
  if (deniedInstance !== undefined)
    return deny(`Reusable instance: ${deniedInstance}`, { kind: "instance", id: deniedInstance });
}
