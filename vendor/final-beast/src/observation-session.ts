import { Data } from "effect";
import type { RuntimeTick, WorldId } from "./contracts";
import type { Lens, Viewport } from "./lens";
import { createObservation, type InspectionTarget, type Observation } from "./observation";
import { SemanticFocusRejected } from "./semantic-focus";
import type { Point } from "./spatial-affine";
import type { Construction } from "./world-construction";
import type { WorldSnapshot } from "./world-execution";

/** A runtime sample is not a committed snapshot or an authoring baseline. */
export type RuntimeObservation = Construction & Readonly<{ kind: "runtime"; tick: RuntimeTick }>;
export type ObservedWorld = WorldSnapshot | RuntimeObservation;

export type ObservationAccess = Readonly<{
  world: WorldId;
  role: "foreground" | "secondary";
  readWorld: () => ObservedWorld | undefined;
}>;
export type SecondaryObservation = ObservationAccess & Observation;
export type WorldInteraction = "interact" | "entrance";

export class ObservationRejected extends Data.TaggedError("ObservationRejected")<{
  readonly reason: "foreign" | "read-only" | "inactive";
  readonly action: WorldInteraction;
}> {}

type Source = {
  read: () => ObservedWorld | undefined;
  targets: (world: ObservedWorld) => readonly InspectionTarget[];
};
type Frame = {
  foreground: ObservationAccess;
  secondaries: Map<string, SecondaryObservation>;
};
type Binding = {
  suspend: (frame: Frame) => void;
  resume: (frame: Frame) => void;
};

/** The existing visit stack owns Frames. This controller does not keep another stack. */
export function createObservationSessions(home: WorldId) {
  const sources = new Map<WorldId, Source>();
  const bindings = new Map<WorldId, Set<Binding>>();
  const issued = new WeakSet<ObservationAccess>();
  function readWorld(world: WorldId) {
    const snapshot = sources.get(world)?.read();
    return snapshot?.document.id === world ? snapshot : undefined;
  }
  function frame(world: WorldId): Frame {
    const foreground = Object.freeze({
      world,
      role: "foreground" as const,
      readWorld: () => readWorld(world),
    });
    issued.add(foreground);
    return { foreground, secondaries: new Map() };
  }
  const homeFrame = frame(home);
  let active = homeFrame;
  let suspended = false;
  const available = (candidate: Frame) => !suspended && active === candidate;

  const observations = {
    foreground: () => active.foreground,
    bind(world: WorldId, source: Source) {
      if (sources.has(world)) throw new Error(`Observation source already bound: ${world}`);
      sources.set(world, source);
      return () => {
        if (sources.get(world) === source) sources.delete(world);
      };
    },
    /** A name identifies one secondary per visit. Initial framing is used only on creation. */
    secondary(name: string, initial: Lens): SecondaryObservation | undefined {
      if (suspended) return;
      const existing = active.secondaries.get(name);
      if (existing) return existing;
      const owner = active;
      const { world, readWorld } = owner.foreground;
      const local = createObservation(
        { ...initial },
        () => {
          const snapshot = readWorld();
          if (!snapshot) return [];
          return sources.get(world)?.targets(snapshot) ?? [];
        },
        () => {
          const snapshot = readWorld();
          if (!snapshot) return { worlds: [], missingWorlds: [world] };
          return { worlds: [snapshot] };
        },
      );
      const next = Object.freeze({
        ...local,
        world,
        readWorld,
        role: "secondary" as const,
        pan: (delta: Point) => {
          if (available(owner)) local.pan(delta);
        },
        zoom: (point: Point, viewport: Viewport, delta: number) => {
          if (available(owner)) local.zoom(point, viewport, delta);
        },
        inspect: (point: Point, viewport: Viewport) => {
          if (available(owner)) local.inspect(point, viewport);
        },
        inspectQuery: (...args: Parameters<Observation["inspectQuery"]>) => {
          if (!available(owner)) return new SemanticFocusRejected({ reason: "inactive" });
          return local.inspectQuery(...args);
        },
        frameQuery: (...args: Parameters<Observation["frameQuery"]>) => {
          if (!available(owner)) return new SemanticFocusRejected({ reason: "inactive" });
          return local.frameQuery(...args);
        },
        toggleGlyph: () => {
          if (available(owner)) local.toggleGlyph();
        },
      });
      issued.add(next);
      owner.secondaries.set(name, next);
      return next;
    },
    /** Preserve adapter-local presentation without putting it in the World document. */
    preserve<State>(
      world: WorldId,
      hook: {
        capture: () => State;
        restore: (state: State | undefined) => void;
        leave?: () => void;
      },
    ) {
      const saved = new WeakMap<Frame, State>();
      const binding = {
        suspend: (owner: Frame) => {
          saved.set(owner, hook.capture());
          hook.leave?.();
        },
        resume: (owner: Frame) => hook.restore(saved.get(owner)),
      };
      const group = bindings.get(world) ?? new Set<Binding>();
      bindings.set(world, group);
      group.add(binding);
      if (available(active) && active.foreground.world === world) binding.resume(active);
      return () => {
        group.delete(binding);
        if (!group.size && bindings.get(world) === group) bindings.delete(world);
      };
    },
  };
  return {
    frame,
    home: homeFrame,
    observations,
    suspend() {
      suspended = true;
      for (const binding of bindings.get(active.foreground.world) ?? []) binding.suspend(active);
    },
    resume(owner: Frame) {
      active = owner;
      suspended = false;
      for (const binding of bindings.get(active.foreground.world) ?? []) binding.resume(active);
    },
    authorize(owner: ObservationAccess, action: WorldInteraction) {
      if (!issued.has(owner)) return new ObservationRejected({ reason: "foreign", action });
      if (owner.role === "secondary")
        return new ObservationRejected({ reason: "read-only", action });
      if (suspended || owner !== active.foreground)
        return new ObservationRejected({ reason: "inactive", action });
    },
  };
}
