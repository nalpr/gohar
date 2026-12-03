import {
  DefinitionId,
  runtimeTick,
  type Revision,
  type RuntimeTick,
  type WorldId,
} from "./contracts";
import { Data, Effect, Schema } from "effect";
import { createActor, setup, types } from "xstate";
import type { RuntimeObservation } from "./observation-session";
import { WorldRejected } from "./world-document";
import type { PreparedWorlds, WorldCheckpoint, WorldSnapshot } from "./world-execution";

const Millis = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }));
const Steps = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 }));

export const SimulationDefinitionSchema = Schema.Struct({
  id: DefinitionId,
  version: Schema.Literal(1),
  fixedStepMs: Millis,
  maxStepsPerAdvance: Steps,
});
export type SimulationDefinition = typeof SimulationDefinitionSchema.Type;

export const SimulationConfigSchema = Schema.Struct({
  seed: Schema.optionalKey(Schema.Int),
});
export type SimulationConfig = typeof SimulationConfigSchema.Type;

export type SimulationPhase = "ready" | "running" | "paused" | "stale" | "stopped";

export class SimulationRejected extends Data.TaggedError("SimulationRejected")<{
  readonly reason:
    | "definition"
    | "config"
    | "state"
    | "lifecycle"
    | "overrun"
    | "stale"
    | "commit"
    | "number"
    | "node"
    | "space"
    | "world"
    | "constraint"
    | "collision";
  readonly detail?: string;
}> {}

export type SimulationProgram<State, Input> = Readonly<{
  initial: (context: SimulationInit) => State | SimulationRejected;
  /** Derive the next state without mutating the current state. A rejection installs no state. */
  step: (state: State, input: Input | undefined, tick: RuntimeTick) => State | SimulationRejected;
  /** A read-only runtime world for Lenses. It must not step or commit the session. */
  observe?: (state: State, tick: RuntimeTick) => RuntimeObservation | undefined;
}>;

export type SimulationInit = Readonly<{
  world: WorldId;
  definition: SimulationDefinition;
  config: SimulationConfig;
  base: WorldSnapshot | undefined;
}>;

export type CompiledSimulation<State, Input> = Readonly<{
  _tag: "CompiledSimulation";
  definition: SimulationDefinition;
  program: SimulationProgram<State, Input>;
}>;

export type SimulationSnapshot<State> = Readonly<{
  id: DefinitionId;
  tick: RuntimeTick;
  elapsedMs: number;
  phase: SimulationPhase;
  state: State;
  baseRevision: Revision | undefined;
}>;

export type SimulationBinding<State> = Readonly<{
  /** Lineage-bound read, observation and publication; never the general mutation authority. */
  port: WorldCheckpoint;
  /** Build a transaction from runtime state. The session commits it; a step never does. */
  prepare: (state: State, base: WorldSnapshot) => PreparedWorlds | WorldRejected;
}>;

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
  id: "simulation-session",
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
    stale: {
      on: {
        STOP: { target: "stopped" },
      },
    },
    stopped: { type: "final" },
  },
});

const decodeDefinition = Schema.decodeUnknownResult(SimulationDefinitionSchema);
const decodeConfig = Schema.decodeUnknownResult(SimulationConfigSchema);
const reject = (reason: SimulationRejected["reason"], detail?: string) =>
  new SimulationRejected({ reason, detail });

export function compileSimulation<State, Input>(
  input: unknown,
  program: SimulationProgram<State, Input>,
): CompiledSimulation<State, Input> | SimulationRejected {
  const decoded = decodeDefinition(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return reject("definition");
  return { _tag: "CompiledSimulation", definition: decoded.success, program };
}

/**
 * Open one deterministic fixed-step session. Runtime state is separate from the
 * committed World; only `commit` publishes through the supplied WorldExecution.
 */
export function startSimulationSession<State, Input>(
  compiled: CompiledSimulation<State, Input>,
  binding: SimulationBinding<State>,
  input?: unknown,
) {
  return Effect.gen(function* () {
    const decoded = decodeConfig(input ?? {}, { onExcessProperty: "error" });
    if (decoded._tag === "Failure") return yield* reject("config");
    const config = decoded.success;
    const base = binding.port.read();
    if (base && base.document.id !== binding.port.world)
      return yield* reject("state", "Binding read returned another World.");
    const initial = compiled.program.initial({
      world: binding.port.world,
      definition: compiled.definition,
      config,
      base,
    });
    if (initial instanceof SimulationRejected) return yield* initial;

    const actor = createActor(phaseMachine);
    actor.start();
    const phase = () => actor.getSnapshot().value as SimulationPhase;
    let tick = 0;
    let accumulator = 0;
    let state = initial;
    let baseRevision = base?.revision;
    let observedState: State | undefined;
    let observedWorld: RuntimeObservation | undefined;

    const markStale = () => {
      if (phase() !== "stopped" && phase() !== "stale") actor.send({ type: "STALE" });
    };
    const unsubscribe = binding.port.observe(() => {
      // Delivery is deferred: an older notification might precede a newer own checkpoint.
      if (binding.port.read()?.revision !== baseRevision) markStale();
    });
    const close = () => {
      if (phase() === "stopped") return;
      actor.send({ type: "STOP" });
      unsubscribe();
      actor.stop();
    };
    const currentBase = () => {
      const current = binding.port.read();
      if (!current || current.document.id !== binding.port.world) return;
      if (current.revision !== baseRevision) {
        markStale();
        return;
      }
      return current;
    };
    const snapshot = (): SimulationSnapshot<State> =>
      Object.freeze({
        id: compiled.definition.id,
        tick: runtimeTick(tick),
        elapsedMs: tick * compiled.definition.fixedStepMs,
        phase: phase(),
        state,
        baseRevision,
      });
    const step = (event?: Input): SimulationSnapshot<State> | SimulationRejected => {
      if (phase() === "stale") return reject("stale");
      if (phase() !== "running") return reject("lifecycle", phase());
      const base = currentBase();
      if (!base) return reject("stale");
      const next = compiled.program.step(state, event, runtimeTick(tick));
      if (next instanceof SimulationRejected) return next;
      const published = next;
      state = published;
      tick++;
      observedState = undefined;
      return snapshot();
    };
    const advance = (elapsedMs: number, event?: Input) => {
      if (phase() === "stale") return reject("stale");
      if (phase() !== "running") return reject("lifecycle", phase());
      if (!Number.isFinite(elapsedMs) || elapsedMs < 0) return reject("state", "elapsedMs");
      const stepMs = compiled.definition.fixedStepMs;
      const total = accumulator + elapsedMs;
      const whole = Math.floor(total / stepMs);
      if (whole > compiled.definition.maxStepsPerAdvance) return reject("overrun");
      // A typed step rejection preserves the accepted prefix, but none of this call's whole-step
      // budget is carried forward to a different input. Only the fractional tail survives.
      accumulator = Math.max(0, total - whole * stepMs);
      let result: SimulationSnapshot<State> | SimulationRejected = snapshot();
      for (let i = 0; i < whole; i++) {
        result = step(event);
        if (result instanceof SimulationRejected) return result;
      }
      return result;
    };
    const commit = () => {
      if (phase() === "stale") return reject("stale");
      if (phase() === "stopped") return reject("lifecycle", phase());
      const base = currentBase();
      if (!base) return reject("stale");
      const prepared = binding.prepare(state, base);
      if (prepared instanceof WorldRejected) return reject("commit", prepared.reason);
      const result = binding.port.commit(prepared);
      if (result instanceof WorldRejected) {
        if (result.reason === "stale") markStale();
        return reject("commit", result.reason);
      }
      const committed = result.find(({ document }) => document.id === binding.port.world);
      if (committed) baseRevision = committed.revision;
      return result;
    };
    const session = {
      definition: compiled.definition,
      snapshot,
      observe: () => {
        if (!compiled.program.observe) return;
        if (observedState !== state) {
          observedState = state;
          observedWorld = compiled.program.observe(state, runtimeTick(tick));
        }
        return observedWorld;
      },
      start: () => {
        if (phase() !== "ready") return reject("lifecycle", phase());
        actor.send({ type: "START" });
        return snapshot();
      },
      pause: () => {
        if (phase() !== "running") return reject("lifecycle", phase());
        actor.send({ type: "PAUSE" });
        return snapshot();
      },
      resume: () => {
        if (phase() !== "paused") return reject("lifecycle", phase());
        actor.send({ type: "RESUME" });
        return snapshot();
      },
      stop: () => {
        if (phase() === "stopped") return reject("lifecycle", phase());
        close();
        return snapshot();
      },
      step,
      advance,
      commit,
      dispose: close,
    };
    yield* Effect.addFinalizer(() => Effect.sync(close));
    return session;
  });
}
export type SimulationSession<State, Input> = Effect.Success<
  ReturnType<typeof startSimulationSession<State, Input>>
>;
