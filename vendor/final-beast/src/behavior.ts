import { createEffectActor, createEffectLogic, setupEffect } from "@xstate/effect";
import { Cause, Clock, Context, Data, Deferred, Effect, Exit, Option, Queue, Schema } from "effect";
import { types } from "xstate";
import type { WorldRejected } from "./world-document";

const Name = Schema.NonEmptyString;
const StateId = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]*$/));
const Service = Schema.Literals(["expression", "construction", "progress"]);
const Controls = Schema.Struct({
  PLAY: Schema.optionalKey(StateId),
  PAUSE: Schema.optionalKey(StateId),
  STOP: Schema.optionalKey(StateId),
  RESET: Schema.optionalKey(StateId),
});
const Millis = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }));
const Phrase = Schema.Struct({
  done: StateId,
  interval: Millis,
  count: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 32 })),
  while: Schema.optionalKey(Name),
  cues: Schema.Array(
    Schema.Struct({ at: Millis, action: Name, when: Schema.optionalKey(Name) }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(16)),
});
export const BehaviorDefinitionSchema = Schema.Struct({
  id: Name,
  version: Schema.Literal(1),
  initial: StateId,
  requires: Schema.Array(Service),
  states: Schema.Array(
    Schema.Struct({ id: StateId, on: Controls, phrase: Schema.optionalKey(Phrase) }),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
});
export type BehaviorDefinition = typeof BehaviorDefinitionSchema.Type;
type Control = keyof typeof Controls.Type;
type Service = typeof Service.Type;

export class BehaviorRejected extends Data.TaggedError("BehaviorRejected")<{
  readonly reason: "definition" | "reference" | "service" | "binding";
  readonly detail: string;
}> {}

export type Cue = Readonly<{ playback: string; at: number; cycle: number }>;
type CueError = BehaviorRejected | WorldRejected;
export type CueOutcome = Cue & { readonly action: string; readonly error?: CueError };
type Bindings = Readonly<{
  id: string;
  services: readonly Service[];
  conditions: Readonly<Record<string, () => boolean>>;
  actions: Readonly<
    Record<string, { service: Service; run: (cue: Cue) => Effect.Effect<void, CueError> }>
  >;
  onOutcome?: (outcome: CueOutcome) => void;
}>;
type Step =
  | { at: number; kind: "condition"; name: string }
  | { at: number; kind: "cue"; action: string; when?: string; cycle: number }
  | { at: number; kind: "finish" };
type Cursor = {
  generation: number;
  steps: readonly Step[];
  index: number;
  elapsed: number;
};
type Instance = { bindings: Bindings; cursor?: Cursor };
type Run = {
  instance: Instance;
  cursor: Cursor;
  began: number;
  done: Deferred.Deferred<void>;
  cancelled: Deferred.Deferred<void>;
};

const reject = (reason: BehaviorRejected["reason"], detail: string) =>
  new BehaviorRejected({ reason, detail });
const decode = Schema.decodeUnknownResult(BehaviorDefinitionSchema);
const controlNames = Object.keys(Controls.fields) as Control[];

class BehaviorTimeline extends Context.Service<
  BehaviorTimeline,
  {
    instances: Map<string, Instance>;
    run: (id: string, steps: readonly Step[], generation: number) => Effect.Effect<void>;
  }
>()("final-beast/BehaviorTimeline") {}

// One dispatcher owns admission order within this World. The queue wakes it
// when membership changes; wake-ups, unlike cues, may safely coalesce.
export const makeBehaviorTimeline = Effect.fn("BehaviorTimeline.open")(function* () {
  const clock = yield* Clock.Clock;
  const wake = yield* Queue.sliding<void>(1);
  const active = new Map<Instance, Run>();
  const instances = new Map<string, Instance>();
  const now = () => clock.currentTimeMillisUnsafe();
  const changed = () => Queue.offerUnsafe(wake, undefined);
  const finish = (track: Run) => {
    active.delete(track.instance);
    track.instance.cursor = undefined;
    Deferred.doneUnsafe(track.done, Effect.void);
  };
  // A consumer defect cannot stop the shared dispatcher. A thrown condition
  // is a defect distinct from a condition that legitimately returns false.
  const report = (message: string, cause: Cause.Cause<unknown>) =>
    Effect.logError(message, cause).pipe(Effect.ignoreCause);
  const holds = (bindings: Bindings, name: string) =>
    Effect.try(() => Boolean(bindings.conditions[name]!())).pipe(
      Effect.map((value) => ({ value, failed: false })),
      Effect.catchCause((cause) =>
        report("Behavior condition failed", cause).pipe(Effect.as({ value: false, failed: true })),
      ),
    );
  const tick = Effect.gen(function* () {
    let next: Run | undefined;
    let at = Infinity;
    for (const track of active.values()) {
      const due = track.began + track.cursor.steps[track.cursor.index]!.at;
      if (due < at || (due === at && track.instance.bindings.id < next!.instance.bindings.id)) {
        next = track;
        at = due;
      }
    }
    if (!next) return yield* Queue.take(wake);
    const wait = at - now();
    if (wait > 0)
      return yield* Effect.raceFirst(
        Effect.suspend(() => Effect.sleep(Math.max(0, at - now()))),
        Queue.take(wake),
      );
    const track = next;
    const step = track.cursor.steps[track.cursor.index++]!;
    const { bindings } = track.instance;
    if (step.kind === "finish") {
      finish(track);
      return;
    }
    if (step.kind === "condition") {
      const condition = yield* holds(bindings, step.name);
      if (condition.failed || !condition.value) finish(track);
      return;
    }
    const cue = { playback: bindings.id, at, cycle: step.cycle };
    yield* Effect.raceFirst(
      Effect.gen(function* () {
        if (active.get(track.instance) !== track) return;
        if (step.when) {
          const condition = yield* holds(bindings, step.when);
          if (condition.failed) {
            finish(track);
            return;
          }
          if (!condition.value) return;
        }
        const exit = yield* Effect.exit(
          Effect.suspend(() => bindings.actions[step.action]!.run(cue)),
        );
        if (active.get(track.instance) !== track) return;
        const error = Exit.isFailure(exit)
          ? (Option.getOrUndefined(Cause.findErrorOption(exit.cause)) ??
            new BehaviorRejected({ reason: "binding", detail: "action defect" }))
          : undefined;
        yield* Effect.sync(() =>
          bindings.onOutcome?.({
            ...cue,
            action: step.action,
            ...(error === undefined ? {} : { error }),
          }),
        ).pipe(Effect.catchCause((cause) => report("Behavior outcome callback failed", cause)));
        // A rejected or defective cue is reported; later authored cues keep
        // their accepted order. A consumer outcome defect stays isolated too.
      }),
      Deferred.await(track.cancelled),
    );
  });
  const recovered = tick.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) =>
        report("Behavior dispatcher recovered", cause).pipe(
          Effect.andThen(Effect.sleep("1 millis")),
        ),
    ),
  );
  yield* Effect.forkScoped(Effect.interruptible(Effect.forever(recovered)));
  const run: BehaviorTimeline["Service"]["run"] = (id, steps, generation) =>
    Effect.suspend(() => {
      const instance = instances.get(id);
      if (!instance) return Effect.void;
      return Effect.acquireUseRelease(
        Effect.sync(() => {
          const old = active.get(instance);
          if (old) {
            old.cursor.elapsed = now() - old.began;
            Deferred.doneUnsafe(old.cancelled, Effect.void);
          }
          const previous = instance.cursor;
          const cursor =
            previous?.generation === generation && previous.steps === steps
              ? previous
              : { generation, steps, index: 0, elapsed: 0 };
          instance.cursor = cursor;
          const track = {
            instance,
            cursor,
            began: now() - cursor.elapsed,
            done: Deferred.makeUnsafe<void>(),
            cancelled: Deferred.makeUnsafe<void>(),
          };
          active.set(instance, track);
          changed();
          return track;
        }),
        (track) => Deferred.await(track.done),
        (track) =>
          Effect.sync(() => {
            if (active.get(instance) !== track) return;
            track.cursor.elapsed = now() - track.began;
            active.delete(instance);
            Deferred.doneUnsafe(track.cancelled, Effect.void);
            changed();
          }),
      );
    });
  return BehaviorTimeline.of({ run, instances });
});

type PlaybackContext = { playback: string; generation: number };
const perform = createEffectLogic(
  ({ input }: { input: PlaybackContext & { steps: readonly Step[] } }) =>
    BehaviorTimeline.use((timeline) => timeline.run(input.playback, input.steps, input.generation)),
);
const setup = setupEffect({
  actors: { perform },
  schemas: {
    input: types<string>(),
    context: types<PlaybackContext>(),
    events: {
      PLAY: types<Record<never, never>>(),
      PAUSE: types<Record<never, never>>(),
      STOP: types<Record<never, never>>(),
      RESET: types<Record<never, never>>(),
    },
  },
});
const transitions = (on: typeof Controls.Type) => {
  const result: Partial<
    Record<
      Control,
      (args: { context: PlaybackContext }) => {
        target: string;
        context?: { generation: number };
      }
    >
  > = {};
  for (const event of controlNames) {
    const target = on[event];
    if (!target) continue;
    result[event] = ({ context }) => ({
      target,
      ...(event === "STOP" || event === "RESET"
        ? { context: { generation: context.generation + 1 } }
        : {}),
    });
  }
  return result;
};

export function compileBehavior(input: unknown) {
  const decoded = decode(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return reject("definition", "Invalid behavior definition.");
  const { id, states, initial, requires } = decoded.success;
  const ids = new Set(states.map((state) => state.id));
  if (ids.size !== states.length || !ids.has(initial))
    return reject("reference", "Duplicate state or missing initial state.");
  const actions = new Set<string>();
  const conditions = new Set<string>();
  const scores = new Map<string, readonly Step[]>();
  for (const { id: state, on, phrase } of states) {
    for (const target of Object.values(on))
      if (!ids.has(target)) return reject("reference", target);
    if (!phrase) continue;
    if (!ids.has(phrase.done) || states.find(({ id }) => id === phrase.done)?.phrase)
      return reject("reference", phrase.done);
    const ordered = phrase.cues.toSorted((a, b) => a.at - b.at);
    if (ordered.at(-1)!.at >= phrase.interval) return reject("definition", "Cue outside phrase.");
    const steps: Step[] = [];
    if (phrase.while) conditions.add(phrase.while);
    for (const { action, when } of ordered) {
      actions.add(action);
      if (when) conditions.add(when);
    }
    for (let cycle = 0; cycle < phrase.count; cycle++) {
      const at = cycle * phrase.interval;
      if (phrase.while) steps.push({ at: at + 1, kind: "condition", name: phrase.while });
      for (const cue of ordered) steps.push({ ...cue, at: at + cue.at, kind: "cue", cycle });
    }
    steps.push({ at: steps.at(-1)!.at, kind: "finish" });
    scores.set(state, steps);
  }
  const machine = setup.createMachine({
    id,
    context: ({ input }) => ({ playback: input, generation: 0 }),
    initial,
    states: Object.fromEntries(
      states.map(({ id: state, on, phrase }) => [
        state,
        {
          on: transitions(on),
          ...(phrase
            ? {
                invoke: {
                  src: "perform" as const,
                  input: ({ context }: { context: PlaybackContext }) => ({
                    ...context,
                    steps: scores.get(state)!,
                  }),
                  onDone: { target: phrase.done },
                },
              }
            : {}),
        },
      ]),
    ),
  });
  return { _tag: "CompiledBehavior" as const, machine, requires, actions, conditions };
}

export const startPlayback = Effect.fn("Behavior.start")(function* (
  timeline: BehaviorTimeline["Service"],
  compiled: Extract<ReturnType<typeof compileBehavior>, { _tag: "CompiledBehavior" }>,
  bindings: Bindings,
) {
  if (!bindings.id || timeline.instances.has(bindings.id))
    return yield* reject("binding", bindings.id);
  for (const service of compiled.requires)
    if (!bindings.services.includes(service)) return yield* reject("service", service);
  for (const condition of compiled.conditions)
    if (!Object.hasOwn(bindings.conditions, condition)) return yield* reject("binding", condition);
  for (const action of compiled.actions) {
    if (!Object.hasOwn(bindings.actions, action)) return yield* reject("binding", action);
    if (!compiled.requires.includes(bindings.actions[action]!.service))
      return yield* reject("service", action);
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => timeline.instances.set(bindings.id, { bindings })),
    () =>
      Effect.sync(() => {
        timeline.instances.delete(bindings.id);
      }),
  );
  const actor = yield* createEffectActor(compiled.machine, { input: bindings.id }).pipe(
    Effect.provideService(BehaviorTimeline, timeline),
  );
  return {
    send: (type: Control) => actor.send({ type }),
    state: () => actor.getSnapshot().value,
  };
});
