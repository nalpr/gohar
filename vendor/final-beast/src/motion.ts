import {
  nodeId,
  DefinitionId,
  NodeId,
  runtimeTick,
  type RuntimeTick,
  type WorldId,
} from "./contracts";
import { Schema } from "effect";
import type { CollisionSweep } from "./collision-query";
import { stageBlockingMove, validateBlockingMotion, type BlockingMotion } from "./motion-blocking";
import type { ObservedWorld } from "./observation-session";
import { PointSchema } from "./spatial-affine";
import {
  compileSimulation,
  SimulationDefinitionSchema,
  SimulationRejected,
  type CompiledSimulation,
  type SimulationBinding,
  type SimulationProgram,
} from "./simulation";
import { constructionPoint, stageConstruction, type Construction } from "./world-construction";
import { WorldRejected } from "./world-document";
import { checkpoint, type WorldMutation } from "./world-execution";

const Space = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("world") }),
  Schema.Struct({ kind: Schema.Literal("frame"), frame: NodeId }),
]);
const Participant = Schema.Struct({
  node: NodeId,
  space: Space,
  velocity: PointSchema,
  acceleration: PointSchema,
  maxSpeed: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThan(0))),
});
export const MotionDefinitionSchema = Schema.Struct({
  id: DefinitionId,
  version: Schema.Literal(1),
  participants: Schema.Array(Participant).check(Schema.isMinLength(1)),
});
export type MotionDefinition = typeof MotionDefinitionSchema.Type;
export const MotionIntentSchema = Schema.Struct({
  node: NodeId,
  velocity: Schema.optionalKey(PointSchema),
  acceleration: Schema.optionalKey(PointSchema),
});
export type MotionIntent = typeof MotionIntentSchema.Type;

export { SimulationRejected as MotionRejected };

type Body = typeof Participant.Type;
export type CompiledMotion = Readonly<{
  _tag: "CompiledMotion";
  definition: MotionDefinition;
  participants: readonly Body[];
}>;
export type MotionBodies = Readonly<
  Record<
    string,
    Readonly<{ velocity: { x: number; y: number }; acceleration: { x: number; y: number } }>
  >
>;
export type MotionOutcome = Readonly<{
  node: NodeId;
  requested: { x: number; y: number };
  resolved: { x: number; y: number };
  residual: { x: number; y: number };
  adjusted: boolean;
  obstruction?: CollisionSweep;
}>;
export type MotionState = Readonly<{
  construction: Construction;
  bodies: MotionBodies;
  outcomes: readonly MotionOutcome[];
  tick: RuntimeTick;
}>;

const decodeDefinition = Schema.decodeUnknownResult(MotionDefinitionSchema);
const decodeIntent = Schema.decodeUnknownResult(MotionIntentSchema);
const reject = (reason: SimulationRejected["reason"], detail?: string) =>
  new SimulationRejected({ reason, detail });
const epsilon = 1e-7;
const finite = ({ x, y }: { x: number; y: number }) => Number.isFinite(x) && Number.isFinite(y);
const add = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
  x: a.x + b.x,
  y: a.y + b.y,
});
const subtract = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
  x: a.x - b.x,
  y: a.y - b.y,
});
const scale = (a: { x: number; y: number }, by: number) => ({ x: a.x * by, y: a.y * by });
const magnitude = ({ x, y }: { x: number; y: number }) => Math.hypot(x, y);
const clampSpeed = (velocity: { x: number; y: number }, max?: number) => {
  if (max === undefined) return velocity;
  const length = magnitude(velocity);
  return length > max ? scale(velocity, max / length) : velocity;
};
const linear = (
  matrix: Readonly<{ a: number; b: number; c: number; d: number }>,
  point: { x: number; y: number },
) => ({ x: matrix.a * point.x + matrix.c * point.y, y: matrix.b * point.x + matrix.d * point.y });

/** Compile explicit motion participants against one committed World shape. */
export function compileMotion(
  input: unknown,
  world: ObservedWorld,
): CompiledMotion | SimulationRejected {
  const decoded = decodeDefinition(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return reject("definition");
  const nodes = new Map(world.document.nodes.map((node) => [node.id, node]));
  const anchors = new Set(world.document.paths.flatMap((path) => path.anchors.map(({ id }) => id)));
  const seen = new Set<string>();
  const participants: Body[] = [];
  for (const participant of decoded.success.participants) {
    if (seen.has(participant.node)) return reject("definition", participant.node);
    seen.add(participant.node);
    if (anchors.has(nodeId(participant.node)))
      return reject("space", "A derived path anchor cannot own motion.");
    const node = nodes.get(nodeId(participant.node));
    if (!node) return reject("node", participant.node);
    if (node.kind === "path-anchor")
      return reject("space", "A derived path anchor cannot own motion.");
    if (participant.space.kind === "frame") {
      const frame = participant.space.frame;
      if (frame === participant.node || !nodes.has(nodeId(frame))) return reject("space", frame);
    }
    participants.push({ ...participant });
  }
  return { _tag: "CompiledMotion", definition: decoded.success, participants };
}

export type MotionProgram = SimulationProgram<MotionState, readonly MotionIntent[]>;

/** A fixed-step motion program. All intents resolve against the step-start construction. */
export function createMotionProgram(
  compiled: CompiledMotion,
  fixedStepMs: number,
  blocking?: BlockingMotion,
): MotionProgram {
  if (!Number.isFinite(fixedStepMs) || !(fixedStepMs > 0)) {
    return {
      initial: () => reject("number", "fixedStepMs"),
      step: () => reject("number", "fixedStepMs"),
    };
  }
  const dt = fixedStepMs / 1000;
  return {
    initial: ({ base }) => {
      if (!base) return reject("world", "No committed World to initialize motion.");
      if (blocking) {
        const issue = validateBlockingMotion(blocking, compiled.participants.length, base);
        if (issue) return issue;
      }
      return {
        construction: base,
        bodies: Object.fromEntries(
          compiled.participants.map(({ node, velocity, acceleration }) => [
            node,
            { velocity: { ...velocity }, acceleration: { ...acceleration } },
          ]),
        ),
        outcomes: [],
        tick: runtimeTick(0),
      };
    },
    step: (state, input, tick) => {
      const bodies = new Map(Object.entries(state.bodies));
      for (const intent of input ?? []) {
        const decoded = decodeIntent(intent, { onExcessProperty: "error" });
        if (decoded._tag === "Failure") return reject("definition", "intent");
        const current = bodies.get(decoded.success.node);
        if (!current) return reject("node", decoded.success.node);
        const velocity = decoded.success.velocity ?? current.velocity;
        const acceleration = decoded.success.acceleration ?? current.acceleration;
        if (!finite(velocity) || !finite(acceleration))
          return reject("number", decoded.success.node);
        bodies.set(decoded.success.node, { velocity, acceleration });
      }
      const edits: { kind: "move"; id: NodeId; edit: { translate: { x: number; y: number } } }[] =
        [];
      const requested = new Map<string, { x: number; y: number }>();
      const nextBodies: Record<
        string,
        { velocity: { x: number; y: number }; acceleration: { x: number; y: number } }
      > = {};
      for (const participant of compiled.participants) {
        const current = bodies.get(participant.node)!;
        const nextVelocity = clampSpeed(
          add(current.velocity, scale(current.acceleration, dt)),
          participant.maxSpeed,
        );
        if (!finite(nextVelocity)) return reject("number", participant.node);
        const space = participant.space;
        if (space.kind === "frame") {
          const frame = state.construction.poses.find(({ id }) => id === space.frame)?.matrix;
          if (!frame) return reject("space", space.frame);
          const worldVelocity = linear(frame, nextVelocity);
          if (!finite(worldVelocity)) return reject("space", space.frame);
          const delta = scale(worldVelocity, dt);
          requested.set(participant.node, delta);
          if (magnitude(delta) > 0)
            edits.push({ kind: "move", id: participant.node, edit: { translate: delta } });
        } else {
          const delta = scale(nextVelocity, dt);
          requested.set(participant.node, delta);
          if (magnitude(delta) > 0)
            edits.push({ kind: "move", id: participant.node, edit: { translate: delta } });
        }
        nextBodies[participant.node] = {
          velocity: nextVelocity,
          acceleration: { ...current.acceleration },
        };
      }
      const staged = blocking
        ? stageBlockingMove(blocking, state.construction, edits[0])
        : stageConstruction(state.construction.document, edits);
      if (staged instanceof SimulationRejected) return staged;
      if (staged instanceof WorldRejected) return reject("constraint", staged.reason);
      const next = "construction" in staged ? staged.construction : staged;
      const obstruction = "obstruction" in staged ? staged.obstruction : undefined;
      const outcomes: MotionOutcome[] = [];
      for (const participant of compiled.participants) {
        const before = constructionPoint(state.construction, participant.node, { x: 0, y: 0 });
        const after = constructionPoint(next, participant.node, { x: 0, y: 0 });
        if (!before || !after) return reject("node", participant.node);
        const resolved = subtract(after, before);
        const request = requested.get(participant.node) ?? { x: 0, y: 0 };
        const residual = subtract(request, resolved);
        outcomes.push({
          node: participant.node,
          requested: request,
          resolved,
          residual,
          adjusted: magnitude(residual) > epsilon,
          ...(obstruction ? { obstruction } : {}),
        });
      }
      return { construction: next, bodies: nextBodies, outcomes, tick: runtimeTick(tick + 1) };
    },
    observe: ({ construction: { document, poses } }, tick) => ({
      document,
      poses,
      kind: "runtime",
      tick,
    }),
  };
}

/** A motion consumer publishes its detached candidate only through this transaction port. */
export function motionBinding(
  execution: WorldMutation,
  world: WorldId,
): SimulationBinding<MotionState> {
  const port = checkpoint(execution, world);
  return {
    port,
    prepare: (state) => port.replace(state.construction.document),
  };
}

/** Compile the simulation and motion definitions together so the step size cannot drift. */
export function compileMotionSimulation(
  simulationInput: unknown,
  motionInput: unknown,
  world: ObservedWorld,
  blocking?: BlockingMotion,
): CompiledSimulation<MotionState, readonly MotionIntent[]> | SimulationRejected {
  const definition = Schema.decodeUnknownResult(SimulationDefinitionSchema)(simulationInput, {
    onExcessProperty: "error",
  });
  if (definition._tag === "Failure") return new SimulationRejected({ reason: "definition" });
  const motion = compileMotion(motionInput, world);
  if (motion instanceof SimulationRejected) return motion;
  if (blocking) {
    const issue = validateBlockingMotion(blocking, motion.participants.length, world);
    if (issue) return issue;
  }
  return compileSimulation(
    definition.success,
    createMotionProgram(motion, definition.success.fixedStepMs, blocking),
  );
}
