import {
  AngleJoint,
  Body,
  BodyType,
  CbEvent,
  CbType,
  Circle,
  ConstraintListener,
  DistanceJoint,
  FluidProperties,
  InteractionFilter,
  InteractionListener,
  InteractionType,
  LineJoint,
  Material,
  MotorJoint,
  PivotJoint,
  Polygon,
  Space,
  SpringJoint,
  Vec2,
  WeldJoint,
  fractureBody,
  type Constraint,
} from "@newkrok/nape-js";
import { Data, Effect, Schema } from "effect";
import { createActor, setup, types } from "xstate";
import {
  nodeId,
  runtimeTick,
  type DefinitionId,
  type NodeId,
  type Revision,
  type RuntimeTick,
  type WorldId,
} from "./contracts";
import { similarityOf, type CollisionFilter } from "./collision-geometry";
import { reusableAnchor } from "./reusable-construction";
import {
  appendAffine,
  applyAffine,
  identityAffine,
  localAffine,
  type Affine,
  type LocalTransform,
  type Point,
} from "./spatial-affine";
import type { AuthoringEdit } from "./world-construction";
import type { WorldDocument } from "./world-document";
import { WorldRejected } from "./world-document";
import type { WorldCheckpoint, WorldSnapshot } from "./world-execution";

const Positive = Schema.Finite.check(Schema.isGreaterThan(0));
const Ratio = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
const PointValue = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
const Vec = Schema.Struct({ x: Schema.Finite, y: Schema.Finite });
const Filter = Schema.Struct({
  category: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 0xffff })),
  mask: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffff })),
});
const Fluid = Schema.Struct({
  density: Positive,
  viscosity: Ratio,
  gravity: Schema.optionalKey(Vec),
});
const ShapeSpec = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("circle"), radius: Positive }),
  Schema.Struct({ kind: Schema.Literal("box"), halfWidth: Positive, halfHeight: Positive }),
]);
const MaterialSpec = Schema.Struct({
  elasticity: Schema.optionalKey(Schema.Finite),
  dynamicFriction: Schema.optionalKey(Ratio),
  staticFriction: Schema.optionalKey(Ratio),
  density: Schema.optionalKey(Positive),
  rollingFriction: Schema.optionalKey(Ratio),
});
const AnchorRef = Schema.Struct({
  instance: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  occurrence: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});
const BodySpec = Schema.Struct({
  id: Schema.NonEmptyString,
  /** A concrete node or an exposed reusable anchor (exactly one). */
  node: Schema.optionalKey(Schema.NonEmptyString),
  anchor: Schema.optionalKey(AnchorRef),
  type: Schema.Literals(["dynamic", "kinematic", "static"]),
  center: Schema.optionalKey(PointValue),
  rotation: Schema.optionalKey(Schema.Finite),
  shapes: Schema.Array(
    Schema.Struct({
      shape: ShapeSpec,
      material: Schema.optionalKey(MaterialSpec),
      filter: Schema.optionalKey(Filter),
      sensor: Schema.optionalKey(Schema.Boolean),
      fluid: Schema.optionalKey(Fluid),
      center: Schema.optionalKey(PointValue),
      rotation: Schema.optionalKey(Schema.Finite),
    }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  velocity: Schema.optionalKey(Vec),
  angularVelocity: Schema.optionalKey(Schema.Finite),
  allowMovement: Schema.optionalKey(Schema.Boolean),
  allowRotation: Schema.optionalKey(Schema.Boolean),
  bullet: Schema.optionalKey(Schema.Boolean),
});
const JointBase = {
  id: Schema.NonEmptyString,
  body1: Schema.NonEmptyString,
  body2: Schema.NonEmptyString,
  stiff: Schema.optionalKey(Schema.Boolean),
  frequency: Schema.optionalKey(Positive),
  damping: Schema.optionalKey(Ratio),
  maxForce: Schema.optionalKey(Positive),
  maxError: Schema.optionalKey(Positive),
  breakUnderForce: Schema.optionalKey(Schema.Boolean),
  breakUnderError: Schema.optionalKey(Schema.Boolean),
  removeOnBreak: Schema.optionalKey(Schema.Boolean),
};
const JointSpec = Schema.Union([
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("pivot"),
    anchor1: PointValue,
    anchor2: PointValue,
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("distance"),
    anchor1: PointValue,
    anchor2: PointValue,
    jointMin: Ratio,
    jointMax: Positive,
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("spring"),
    anchor1: PointValue,
    anchor2: PointValue,
    restLength: Ratio,
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("line"),
    anchor1: PointValue,
    anchor2: PointValue,
    direction: Vec,
    jointMin: Schema.Finite,
    jointMax: Positive,
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("angle"),
    jointMin: Schema.Finite,
    jointMax: Positive,
    ratio: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("motor"),
    rate: Schema.Finite,
    ratio: Schema.optionalKey(Schema.Finite),
  }),
  Schema.Struct({
    ...JointBase,
    kind: Schema.Literal("weld"),
    anchor1: PointValue,
    anchor2: PointValue,
    phase: Schema.optionalKey(Schema.Finite),
  }),
]);
export const PhysicalDefinitionSchema = Schema.Struct({
  id: Schema.NonEmptyString,
  version: Schema.Literal(1),
  world: Schema.NonEmptyString,
  gravity: Vec,
  bodies: Schema.Array(BodySpec).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  joints: Schema.Array(JointSpec).check(Schema.isMaxLength(64)),
});
export type PhysicalDefinition = typeof PhysicalDefinitionSchema.Type;
export type PhysicalBodySpec = typeof BodySpec.Type;
export type PhysicalJointSpec = typeof JointSpec.Type;
export type PhysicalShapeSpec = typeof ShapeSpec.Type;

const Command = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("impulse"),
    body: Schema.NonEmptyString,
    impulse: Vec,
    at: Schema.optionalKey(PointValue),
  }),
  Schema.Struct({ kind: Schema.Literal("force"), body: Schema.NonEmptyString, force: Vec }),
  Schema.Struct({ kind: Schema.Literal("velocity"), body: Schema.NonEmptyString, velocity: Vec }),
  Schema.Struct({
    kind: Schema.Literal("motor"),
    joint: Schema.NonEmptyString,
    rate: Schema.Finite,
  }),
]);
export type PhysicalCommand = typeof Command.Type;
const Config = Schema.Struct({
  seed: Schema.optionalKey(Schema.Int),
  maxEvents: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4096 }))),
});
export type PhysicalConfig = typeof Config.Type;

export class PhysicalRejected extends Data.TaggedError("PhysicalRejected")<{
  readonly reason:
    | "definition"
    | "config"
    | "identity"
    | "transform"
    | "shape"
    | "joint"
    | "command"
    | "phase"
    | "overrun"
    | "stale"
    | "checkpoint"
    | "fracture"
    | "range";
  readonly detail?: string;
}> {}
const reject = (reason: PhysicalRejected["reason"], detail?: string) =>
  new PhysicalRejected({ reason, detail });
const decodeDefinition = Schema.decodeUnknownResult(PhysicalDefinitionSchema);
const decodeConfig = Schema.decodeUnknownResult(Config);
const decodeCommands = Schema.decodeUnknownResult(
  Schema.Array(Command).check(Schema.isMaxLength(256)),
  { onExcessProperty: "error" },
);
const zero: Point = Object.freeze({ x: 0, y: 0 });
const add = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const subtract = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export type PlacedShape = Readonly<{
  shape: PhysicalShapeSpec;
  center: Point;
  rotation: number;
  sensor: boolean;
  fluid?: typeof Fluid.Type;
  material?: typeof MaterialSpec.Type;
  filter?: CollisionFilter;
}>;
export type PlacedBody = Readonly<{
  id: string;
  node: NodeId;
  type: "dynamic" | "kinematic" | "static";
  /** Authored node transform and parent world matrix; checkpoint rotation replays them. */
  local: LocalTransform;
  parent: Affine;
  /** Node-local body center used to verify and publish the rigid pose. */
  localCenter: Point;
  center: Point;
  rotation: number;
  scale: number;
  shapes: readonly PlacedShape[];
  velocity: Point;
  angularVelocity: number;
  allowMovement: boolean;
  allowRotation: boolean;
  bullet: boolean;
}>;
export type CompiledPhysical = Readonly<{
  _tag: "CompiledPhysical";
  definition: PhysicalDefinition;
  /** The exact committed snapshot this compilation was bound to. */
  base: WorldSnapshot;
  bodies: readonly PlacedBody[];
  joints: readonly PhysicalJointSpec[];
}>;

/** Nape simulation always advances by one declared fixed step. */
export const PHYSICAL_STEP_MS = 1000 / 60;

/**
 * Bind one authored physical definition to a committed construction. Pure
 * placement: no native object exists until a trial opens.
 */
export function compilePhysical(
  input: unknown,
  view: WorldSnapshot,
): CompiledPhysical | PhysicalRejected {
  const decoded = decodeDefinition(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return reject("definition");
  const definition = decoded.success;
  if (definition.world !== view.document.id) return reject("transform", "world");
  const known = new Set(definition.bodies.map(({ id }) => id));
  for (const joint of definition.joints)
    if (!known.has(joint.body1) || !known.has(joint.body2)) return reject("joint", joint.id);
  const bodies: PlacedBody[] = [];
  const seen = new Set<string>();
  for (const body of [...definition.bodies].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    if (seen.has(body.id)) return reject("identity", body.id);
    seen.add(body.id);
    if ((body.node === undefined) === (body.anchor === undefined))
      return reject("transform", body.id);
    let node = body.node;
    let basePoint: Point = zero;
    if (body.anchor) {
      const anchor = reusableAnchor(
        view.document.reusables,
        body.anchor.instance,
        body.anchor.occurrence ?? [],
        body.anchor.name,
      );
      if (!anchor || anchor instanceof Error) return reject("transform", body.id);
      node = anchor.node;
      basePoint = anchor.point;
    }
    if (node === undefined) return reject("transform", body.id);
    const pose = view.poses.find(({ id }) => id === node);
    if (!pose) return reject("transform", body.id);
    const transform = similarityOf(pose.matrix);
    if (!transform || !(transform.scale > 0)) return reject("transform", body.id);
    const origin = applyAffine(pose.matrix, zero);
    const anchor = applyAffine(pose.matrix, add(basePoint, body.center ?? zero));
    if (!Number.isFinite(anchor.x) || !Number.isFinite(anchor.y))
      return reject("transform", body.id);
    const rotation = (body.rotation ?? 0) + transform.angle;
    if (!Number.isFinite(rotation)) return reject("transform", body.id);
    const shapes: PlacedShape[] = [];
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    for (const shape of body.shapes) {
      const shapeOrigin = applyAffine(pose.matrix, add(basePoint, shape.center ?? zero));
      const scaled: PhysicalShapeSpec =
        shape.shape.kind === "circle"
          ? { kind: "circle", radius: shape.shape.radius * transform.scale }
          : {
              kind: "box",
              halfWidth: shape.shape.halfWidth * transform.scale,
              halfHeight: shape.shape.halfHeight * transform.scale,
            };
      const valid =
        scaled.kind === "circle"
          ? Number.isFinite(scaled.radius) && scaled.radius > 0
          : Number.isFinite(scaled.halfWidth) &&
            Number.isFinite(scaled.halfHeight) &&
            scaled.halfWidth > 0 &&
            scaled.halfHeight > 0;
      if (!valid) return reject("shape", body.id);
      const offset = subtract(shapeOrigin, anchor);
      shapes.push({
        shape: scaled,
        // Nape rotates the body and its shape together, so the stored offset and
        // the polygon's own rotation must be expressed in body-local coordinates.
        center: {
          x: offset.x * cos + offset.y * sin,
          y: -offset.x * sin + offset.y * cos,
        },
        rotation: shape.rotation ?? 0,
        sensor: shape.sensor ?? false,
        ...(shape.fluid ? { fluid: shape.fluid } : {}),
        ...(shape.material ? { material: shape.material } : {}),
        ...(shape.filter ? { filter: shape.filter } : {}),
      });
    }
    bodies.push({
      id: body.id,
      node: nodeId(node),
      type: body.type,
      local: view.document.nodes.find(({ id }) => id === node)!.pose,
      parent: (() => {
        const parent = view.document.nodes.find(({ id }) => id === node)!.parent;
        if (parent === null) return identityAffine;
        return view.poses.find(({ id }) => id === parent)?.matrix ?? identityAffine;
      })(),
      localCenter: add(basePoint, body.center ?? zero),
      center: anchor,
      rotation,
      scale: transform.scale,
      shapes,
      velocity: body.velocity ?? zero,
      angularVelocity: body.angularVelocity ?? 0,
      allowMovement: body.allowMovement ?? true,
      allowRotation: body.allowRotation ?? true,
      bullet: body.bullet ?? false,
    });
  }
  return Object.freeze({
    _tag: "CompiledPhysical" as const,
    definition,
    base: view,
    bodies: Object.freeze(bodies),
    joints: Object.freeze(definition.joints),
  });
}

export type PhysicalBodyRead = Readonly<{
  id: string;
  node: NodeId;
  x: number;
  y: number;
  rotation: number;
  velocity: Point;
  angularVelocity: number;
  sleeping: boolean;
  fractured: boolean;
}>;
export type PhysicalEventBody =
  | Readonly<{
      kind: "contact" | "sensor" | "fluid";
      phase: "begin" | "end";
      a: string;
      b: string;
    }>
  | Readonly<{ kind: "break"; joint: string }>
  | Readonly<{ kind: "fracture"; body: string; fragments: number }>;
export type PhysicalEvent = Readonly<{ tick: RuntimeTick }> & PhysicalEventBody;
export type PhysicalSample = Readonly<{
  kind: "physical";
  definition: DefinitionId;
  world: WorldId;
  /** Fixed step used to date every event in a batched advance. */
  stepMs: number;
  tick: RuntimeTick;
  elapsedMs: number;
  bodies: readonly PhysicalBodyRead[];
  events: readonly PhysicalEvent[];
  fractured: readonly string[];
  baseRevision: Revision | undefined;
  /** Runtime-only provenance: the trial token and compilation that produced this read. */
  token: object;
  compiled: CompiledPhysical;
}>;
export type PhysicalPhase = "ready" | "running" | "paused" | "stale" | "stopped";
export type PhysicalBinding = Readonly<{ port: WorldCheckpoint }>;

const phaseMachine = setup({
  schemas: {
    events: {
      START: types<Record<never, never>>(),
      PAUSE: types<Record<never, never>>(),
      RESUME: types<Record<never, never>>(),
      STALE: types<Record<never, never>>(),
      STOP: types<Record<never, never>>(),
    },
  },
}).createMachine({
  id: "physical-trial",
  initial: "ready",
  states: {
    ready: {
      on: {
        START: { target: "running" },
        STALE: { target: "stale" },
        STOP: { target: "stopped" },
      },
    },
    running: {
      on: {
        PAUSE: { target: "paused" },
        STALE: { target: "stale" },
        STOP: { target: "stopped" },
      },
    },
    paused: {
      on: {
        RESUME: { target: "running" },
        STALE: { target: "stale" },
        STOP: { target: "stopped" },
      },
    },
    stale: { on: { STOP: { target: "stopped" } } },
    stopped: { type: "final" },
  },
});

const bodyType = (type: PlacedBody["type"]) =>
  type === "static"
    ? BodyType.STATIC
    : type === "kinematic"
      ? BodyType.KINEMATIC
      : BodyType.DYNAMIC;
const materialFor = (spec: PlacedShape["material"]) =>
  spec
    ? new Material(
        spec.elasticity ?? 0,
        spec.dynamicFriction ?? 1,
        spec.staticFriction ?? 2,
        spec.density ?? 1,
        spec.rollingFriction ?? 0.001,
      )
    : new Material();
const filterFor = (filter: CollisionFilter | undefined) =>
  filter
    ? new InteractionFilter(
        filter.category,
        filter.mask,
        filter.category,
        filter.mask,
        filter.category,
        filter.mask,
      )
    : undefined;

function localBox(halfWidth: number, halfHeight: number, center: Point, rotation: number) {
  const corners = [
    { x: -halfWidth, y: -halfHeight },
    { x: halfWidth, y: -halfHeight },
    { x: halfWidth, y: halfHeight },
    { x: -halfWidth, y: halfHeight },
  ];
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return corners.map(
    ({ x, y }) => new Vec2(center.x + x * cos - y * sin, center.y + x * sin + y * cos),
  );
}

function jointOf(
  spec: PhysicalJointSpec,
  first: Body,
  second: Body,
): Constraint | PhysicalRejected {
  const at = (value: Point) => new Vec2(value.x, value.y);
  const shape = (joint: Constraint) => {
    if (spec.stiff !== undefined) joint.stiff = spec.stiff;
    if (spec.frequency !== undefined) joint.frequency = spec.frequency;
    if (spec.damping !== undefined) joint.damping = spec.damping;
    if (spec.maxForce !== undefined) joint.maxForce = spec.maxForce;
    if (spec.maxError !== undefined) joint.maxError = spec.maxError;
    if (spec.breakUnderForce !== undefined) joint.breakUnderForce = spec.breakUnderForce;
    if (spec.breakUnderError !== undefined) joint.breakUnderError = spec.breakUnderError;
    if (spec.removeOnBreak !== undefined) joint.removeOnBreak = spec.removeOnBreak;
    return joint;
  };
  try {
    switch (spec.kind) {
      case "pivot":
        return shape(new PivotJoint(first, second, at(spec.anchor1), at(spec.anchor2)));
      case "distance":
        return shape(
          new DistanceJoint(
            first,
            second,
            at(spec.anchor1),
            at(spec.anchor2),
            spec.jointMin,
            spec.jointMax,
          ),
        );
      case "spring": {
        const spring = new SpringJoint(
          first,
          second,
          at(spec.anchor1),
          at(spec.anchor2),
          spec.restLength,
        );
        spring.frequency = spec.frequency ?? 4;
        spring.damping = spec.damping ?? 0.5;
        return shape(spring);
      }
      case "line":
        return shape(
          new LineJoint(
            first,
            second,
            at(spec.anchor1),
            at(spec.anchor2),
            at(spec.direction),
            spec.jointMin,
            spec.jointMax,
          ),
        );
      case "angle":
        return shape(new AngleJoint(first, second, spec.jointMin, spec.jointMax, spec.ratio ?? 1));
      case "motor":
        return shape(new MotorJoint(first, second, spec.rate, spec.ratio ?? 1));
      case "weld":
        return shape(
          new WeldJoint(first, second, at(spec.anchor1), at(spec.anchor2), spec.phase ?? 0),
        );
    }
  } catch (error) {
    return reject("joint", error instanceof Error ? error.message : spec.id);
  }
}

/** Deterministic runtime randomness; never wall-clock or `Math.random`. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * One independent physical trial over a compiled definition. The trial owns a
 * private Space and fixed-step clock. It never writes structural poses; an
 * explicit checkpoint leaves through the caller's authority.
 */
export function startPhysicalTrial(
  compiled: CompiledPhysical,
  binding: PhysicalBinding,
  input?: unknown,
) {
  return Effect.gen(function* () {
    const config = decodeConfig(input ?? {}, { onExcessProperty: "error" });
    if (config._tag === "Failure") return yield* reject("config");
    const settings = config.success;
    const world = compiled.definition.world as WorldId;
    if (binding.port.world !== world) return yield* reject("definition", "binding");
    const base = binding.port.read();
    if (!base || base.document.id !== world) return yield* reject("stale");
    // A compilation is bound to one exact committed snapshot. A later base needs
    // a fresh compilation, which prevents stale pose deltas from publishing.
    if (base !== compiled.base) return yield* reject("stale");

    const token = Object.freeze({ trial: Symbol("physical-trial") });
    let tick = 0;
    let accumulator = 0;
    let baseRevision: Revision | undefined = base.revision;
    let seed = settings.seed ?? 1;
    let dropped = 0;
    let disposed = false;
    const pending: PhysicalEvent[] = [];
    const fractured = new Set<string>();
    const limit = settings.maxEvents ?? 512;
    const space = new Space(new Vec2(compiled.definition.gravity.x, compiled.definition.gravity.y));
    space.deterministic = true;
    const bodies = new Map<string, Body>();
    const byNape = new Map<number, string>();
    const constraints = new Map<string, Constraint>();

    const push = (event: PhysicalEventBody) => {
      if (pending.length >= limit) {
        dropped++;
        return;
      }
      pending.push({ ...event, tick: runtimeTick(tick) });
    };

    for (const spec of compiled.bodies) {
      const body = new Body(bodyType(spec.type), new Vec2(spec.center.x, spec.center.y));
      body.rotation = spec.rotation;
      body.allowMovement = spec.allowMovement;
      body.allowRotation = spec.allowRotation;
      body.isBullet = spec.bullet;
      if (spec.type !== "static") {
        body.velocity = new Vec2(spec.velocity.x, spec.velocity.y);
        body.angularVel = spec.angularVelocity;
      }
      for (const entry of spec.shapes) {
        const shape =
          entry.shape.kind === "circle"
            ? new Circle(entry.shape.radius, new Vec2(entry.center.x, entry.center.y))
            : new Polygon(
                localBox(
                  entry.shape.halfWidth,
                  entry.shape.halfHeight,
                  entry.center,
                  entry.rotation,
                ),
              );
        shape.material = materialFor(entry.material);
        const filter = filterFor(entry.filter);
        if (filter) shape.filter = filter;
        if (entry.sensor) shape.sensorEnabled = true;
        if (entry.fluid) {
          shape.fluidEnabled = true;
          shape.fluidProperties = new FluidProperties(entry.fluid.density, entry.fluid.viscosity);
          if (entry.fluid.gravity)
            shape.fluidProperties.gravity = new Vec2(entry.fluid.gravity.x, entry.fluid.gravity.y);
        }
        body.shapes.add(shape);
      }
      body.space = space;
      bodies.set(spec.id, body);
      byNape.set(body.id, spec.id);
    }

    const breakType = new CbType();
    for (const spec of compiled.joints) {
      const first = bodies.get(spec.body1);
      const second = bodies.get(spec.body2);
      if (!first || !second) return yield* reject("joint", spec.id);
      const joint = jointOf(spec, first, second);
      if (joint instanceof PhysicalRejected) return yield* joint;
      (joint.cbTypes as { add: (type: CbType) => void }).add(breakType);
      joint.space = space;
      constraints.set(spec.id, joint);
    }
    const joined = new Map<number, string>();
    for (const [id, constraint] of constraints)
      joined.set((constraint as unknown as { id: number }).id, id);

    const listeners: unknown[] = [];
    for (const [event, interaction, phase] of [
      [CbEvent.BEGIN, InteractionType.COLLISION, "begin"],
      [CbEvent.END, InteractionType.COLLISION, "end"],
      [CbEvent.BEGIN, InteractionType.SENSOR, "begin"],
      [CbEvent.END, InteractionType.SENSOR, "end"],
      [CbEvent.BEGIN, InteractionType.FLUID, "begin"],
      [CbEvent.END, InteractionType.FLUID, "end"],
    ] as const) {
      const listener = new InteractionListener(
        event,
        interaction,
        CbType.ANY_BODY,
        CbType.ANY_BODY,
        (callback) => {
          const a = byNape.get((callback.int1 as Body).id);
          const b = byNape.get((callback.int2 as Body).id);
          if (!a || !b) return;
          push({ kind: kindOf(interaction), phase, a, b });
        },
      );
      listeners.push(listener);
      space.listeners.add(listener);
    }
    const breaks = new ConstraintListener(CbEvent.BREAK, breakType, (callback) => {
      const id = joined.get((callback.constraint as unknown as { id: number }).id);
      if (id) push({ kind: "break", joint: id });
    });
    listeners.push(breaks);
    space.listeners.add(breaks);

    const actor = createActor(phaseMachine);
    actor.start();
    const phase = () => actor.getSnapshot().value as PhysicalPhase;
    const markStale = () => {
      if (phase() !== "stale" && phase() !== "stopped") actor.send({ type: "STALE" });
    };
    const unsubscribe = binding.port.observe(() => {
      if (binding.port.read()?.revision !== baseRevision) markStale();
    });
    const close = () => {
      if (disposed) return;
      disposed = true;
      if (phase() !== "stopped") actor.send({ type: "STOP" });
      unsubscribe();
      space.listeners.clear();
      space.clear();
      actor.stop();
    };

    const readBodies = (): PhysicalBodyRead[] =>
      [...bodies].map(([id, body]) => ({
        id,
        node: compiled.bodies.find((entry) => entry.id === id)?.node ?? nodeId(id),
        x: body.position.x,
        y: body.position.y,
        rotation: body.rotation,
        velocity: { x: body.velocity.x, y: body.velocity.y },
        angularVelocity: body.angularVel,
        // A body removed by runtime fracture has no Space and therefore no sleep state.
        sleeping: body.space === null ? false : body.isSleeping,
        fractured: fractured.has(id),
      }));

    const materialize = (): PhysicalSample =>
      Object.freeze({
        kind: "physical" as const,
        definition: compiled.definition.id as DefinitionId,
        world,
        stepMs: PHYSICAL_STEP_MS,
        token,
        compiled,
        tick: runtimeTick(tick),
        elapsedMs: tick * PHYSICAL_STEP_MS,
        bodies: Object.freeze(readBodies()),
        events: Object.freeze(pending.splice(0, pending.length)),
        fractured: Object.freeze([...fractured]),
        baseRevision,
      });

    let last = materialize();

    const apply = (commands: readonly PhysicalCommand[]) => {
      // Validate the complete batch before touching the Space: a later rejection
      // must not leave an earlier command applied.
      for (const command of commands) {
        if (command.kind === "motor") {
          const joint = constraints.get(command.joint);
          if (!(joint instanceof MotorJoint)) return reject("command", command.joint);
          continue;
        }
        const body = bodies.get(command.body);
        if (!body) return reject("command", command.body);
        if (body.type !== BodyType.DYNAMIC) return reject("command", command.body);
      }
      for (const command of commands) {
        if (command.kind === "motor") {
          (constraints.get(command.joint) as MotorJoint).rate = command.rate;
          continue;
        }
        const body = bodies.get(command.body)!;
        if (command.kind === "impulse") {
          body.applyImpulse(
            new Vec2(command.impulse.x, command.impulse.y),
            command.at ? new Vec2(command.at.x, command.at.y) : undefined,
          );
        } else if (command.kind === "force") {
          body.force = new Vec2(command.force.x, command.force.y);
        } else {
          body.velocity = new Vec2(command.velocity.x, command.velocity.y);
        }
      }
    };

    const step = (commands: readonly PhysicalCommand[] = []) => {
      if (phase() !== "running") return reject("phase", phase());
      const decoded = decodeCommands(commands);
      if (decoded._tag === "Failure") return reject("command", "schema");
      const current = binding.port.read();
      if (!current || current.document.id !== world) return reject("stale");
      if (current.revision !== baseRevision) {
        markStale();
        return reject("stale");
      }
      const applied = apply(decoded.success);
      if (applied instanceof PhysicalRejected) return applied;
      try {
        space.step(PHYSICAL_STEP_MS / 1000, 10, 10);
      } catch (error) {
        return reject("shape", error instanceof Error ? error.message : "step");
      }
      tick++;
      last = materialize();
      return last;
    };

    const session = {
      definition: compiled.definition,
      compiled,
      token,
      port: binding.port,
      phase,
      snapshot: () => last,
      step,
      advance: (elapsedMs: number, commands: readonly PhysicalCommand[] = []) => {
        if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return reject("range");
        if (phase() !== "running") return reject("phase", phase());
        const total = accumulator + elapsedMs;
        const whole = Math.floor(total / PHYSICAL_STEP_MS);
        if (whole > 240) return reject("overrun");
        accumulator = Math.max(0, total - whole * PHYSICAL_STEP_MS);
        if (whole === 0) {
          // Events belong to exactly one accepted read. No step means no events,
          // never a replay of the previous step's events.
          const idle = Object.freeze({ ...last, events: Object.freeze([]) });
          last = idle;
          return idle;
        }
        let result: PhysicalSample | PhysicalRejected = last;
        const collected: PhysicalEvent[] = [];
        for (let index = 0; index < whole; index++) {
          result = step(index === 0 ? commands : []);
          if (result instanceof PhysicalRejected) return result;
          collected.push(...result.events);
        }
        if (!(result instanceof PhysicalRejected)) {
          // Intermediate steps are one admitted advance; do not drop their events.
          result = Object.freeze({ ...result, events: Object.freeze(collected) });
          last = result;
        }
        return result;
      },
      fracture: (bodyId: string, options?: unknown) => {
        if (phase() !== "running") return reject("phase", phase());
        const body = bodies.get(bodyId);
        if (!body) return reject("fracture", bodyId);
        if (fractured.has(bodyId)) return reject("fracture", "already fractured");
        const polygon = body.shapes.toArray().find((shape) => shape.isPolygon());
        if (!polygon) return reject("fracture", "polygon only");
        const decode = Schema.decodeUnknownResult(
          Schema.Struct({
            fragments: Schema.optionalKey(
              Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 16 })),
            ),
            impulse: Schema.optionalKey(Ratio),
          }),
          { onExcessProperty: "error" },
        );
        const decoded = decode(options ?? {});
        if (decoded._tag === "Failure") return reject("fracture", "options");
        const random = seeded(seed++);
        const sites = fractureSites(
          polygon as unknown as {
            readonly localVerts: {
              readonly length: number;
              at(index: number): { x: number; y: number };
            };
          },
          decoded.success.fragments ?? 4,
          random,
        );
        let result;
        try {
          result = fractureBody(body, new Vec2(body.position.x, body.position.y), {
            sites,
            fragmentCount: sites.length,
            explosionImpulse: decoded.success.impulse ?? 0,
            addToSpace: false,
            random,
          });
        } catch (error) {
          return reject("fracture", error instanceof Error ? error.message : "fracture");
        }
        if (!result.fragments.length) return reject("fracture", "no fragments");
        body.space = null;
        const ids: string[] = [];
        result.fragments.forEach((fragment, index) => {
          const id = `@fracture/${bodyId}/${index}`;
          fragment.space = space;
          bodies.set(id, fragment);
          byNape.set(fragment.id, id);
          ids.push(id);
        });
        fractured.add(bodyId);
        push({ kind: "fracture", body: bodyId, fragments: ids.length });
        last = materialize();
        return Object.freeze({ ids, sample: last });
      },
      start: () => {
        if (phase() !== "ready") return reject("phase", phase());
        actor.send({ type: "START" });
        return last;
      },
      pause: () => {
        if (phase() !== "running") return reject("phase", phase());
        actor.send({ type: "PAUSE" });
        return last;
      },
      resume: () => {
        if (phase() !== "paused") return reject("phase", phase());
        actor.send({ type: "RESUME" });
        return last;
      },
      stop: () => {
        close();
        return last;
      },
      droppedEvents: () => dropped,
      dispose: close,
    };
    trialRegistry.set(session, {
      token,
      compiled,
      port: binding.port,
      snapshot: () => last,
    });
    yield* Effect.addFinalizer(() => Effect.sync(close));
    return session;
  });
}
export type PhysicalTrial = Effect.Success<ReturnType<typeof startPhysicalTrial>>;

// Authority lives in this private registry, not in copyable fields. A fabricated
// session object is not a trial; a real one always reads its own last sample.
const trialRegistry = new WeakMap<
  object,
  Readonly<{
    token: object;
    compiled: CompiledPhysical;
    port: WorldCheckpoint;
    snapshot: () => PhysicalSample;
  }>
>();

/**
 * Deterministic fracture sites along the polygon's horizontal midline. Sites
 * are inside a convex authored polygon, so every generated cell is usable.
 */
function fractureSites(
  polygon: {
    readonly localVerts: { readonly length: number; at(index: number): { x: number; y: number } };
  },
  count: number,
  random: () => number,
) {
  const verts: Point[] = [];
  for (let index = 0; index < polygon.localVerts.length; index++)
    verts.push(polygon.localVerts.at(index));
  const sum = verts.reduce((total, point) => add(total, point), zero);
  const center = { x: sum.x / verts.length, y: sum.y / verts.length };
  const crossings: number[] = [];
  for (let index = 0; index < verts.length; index++) {
    const a = verts[index]!;
    const b = verts[(index + 1) % verts.length]!;
    const low = Math.min(a.y, b.y);
    const high = Math.max(a.y, b.y);
    if (center.y < low || center.y > high) continue;
    if (a.y === b.y) {
      crossings.push(a.x, b.x);
      continue;
    }
    const t = (center.y - a.y) / (b.y - a.y);
    crossings.push(a.x + (b.x - a.x) * t);
  }
  const min = Math.min(...crossings);
  const max = Math.max(...crossings);
  const span = max - min;
  if (!Number.isFinite(span) || span <= 0) return [{ x: center.x, y: center.y }];
  const sites: Point[] = [];
  for (let index = 0; index < count; index++) {
    // A seeded jitter inside each band keeps fragments distinct while every site
    // stays on the polygon's interior midline.
    const fraction = (index + 0.15 + 0.7 * random()) / count;
    sites.push({ x: min + span * fraction, y: center.y });
  }
  return sites;
}

function kindOf(interaction: InteractionType) {
  return interaction === InteractionType.SENSOR
    ? ("sensor" as const)
    : interaction === InteractionType.FLUID
      ? ("fluid" as const)
      : ("contact" as const);
}

/**
 * Prepare exact structural edits that publish an accepted rigid trial pose.
 * Only dynamic, unfractured bodies are eligible. This is a pure preparation:
 * `checkpointPhysical` owns the authority, lineage and revision check.
 */
export type PhysicalCheckpointEdit = Extract<AuthoringEdit, { kind: "move" }>;
export function physicalCheckpoint(
  compiled: CompiledPhysical,
  sample: PhysicalSample,
  ids: readonly string[],
): readonly PhysicalCheckpointEdit[] | PhysicalRejected {
  if (sample.compiled !== compiled) return reject("checkpoint", "compilation");
  if (sample.baseRevision !== compiled.base.revision) return reject("stale");
  const unique = new Set(ids);
  if (unique.size !== ids.length) return reject("checkpoint", "duplicate body");
  const edits: PhysicalCheckpointEdit[] = [];
  for (const id of ids) {
    const authored = compiled.bodies.find((body) => body.id === id);
    const read = sample.bodies.find((body) => body.id === id);
    if (!authored || !read) return reject("checkpoint", id);
    if (authored.type !== "dynamic") return reject("checkpoint", `${id} is not dynamic`);
    if (read.fractured) return reject("checkpoint", `${id} is fractured`);
    const turn = wrapAngle(read.rotation - authored.rotation);
    // Replay the node's authored local transform with the accepted turn, then
    // solve the world translation that lands the body center on the read pose.
    // This accounts for pivot, origin, skew, scale and any parent transform.
    const turned = { ...authored.local, rotation: authored.local.rotation + turn };
    const predicted = applyAffine(
      appendAffine(authored.parent, localAffine(turned)),
      authored.localCenter,
    );
    const translate = subtract({ x: read.x, y: read.y }, predicted);
    if (!Number.isFinite(translate.x) || !Number.isFinite(translate.y) || !Number.isFinite(turn))
      return reject("checkpoint", id);
    if (translate.x === 0 && translate.y === 0 && turn === 0) continue;
    edits.push({
      kind: "move",
      id: authored.node,
      edit: {
        ...(translate.x === 0 && translate.y === 0 ? {} : { translate }),
        ...(turn === 0 ? {} : { turn }),
      },
    });
  }
  return Object.freeze(edits);
}

/**
 * Commit an accepted pose through the exact trial's lineage-bound port. The
 * sample must come from this trial, this compilation and the current committed
 * revision; a stale or foreign sample never publishes.
 */
export function checkpointPhysical(
  port: WorldCheckpoint,
  trial: PhysicalTrial,
  ids: readonly string[],
): PhysicalRejected | WorldRejected | readonly WorldSnapshot[] {
  const entry = trialRegistry.get(trial);
  if (!entry || entry.port !== port) return reject("checkpoint", "authority");
  if (entry.token !== trial.token) return reject("checkpoint", "authority");
  const sample = entry.snapshot();
  const current = port.read();
  if (!current || current.revision !== sample.baseRevision) return reject("stale");
  const edits = physicalCheckpoint(entry.compiled, sample, ids);
  if (edits instanceof PhysicalRejected) return edits;
  if (!edits.length) return Object.freeze([]);
  const prepared = port.prepare(edits);
  if (prepared instanceof WorldRejected) return prepared;
  return port.commit(prepared);
}
