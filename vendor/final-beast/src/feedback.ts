import { Clock, Data, Effect, Equal, Fiber, Schema } from "effect";
import { runtimeTick, type RuntimeTick } from "./contracts";

export type ConvergencePreview<State> = Readonly<{
  iteration: number;
  residual: number;
  exact: boolean;
  state: State;
}>;

export class FeedbackRejected<State extends Schema.Json = Schema.Json> extends Data.TaggedError(
  "FeedbackRejected",
)<{
  readonly reason:
    | "configuration"
    | "state"
    | "step"
    | "residual"
    | "exact"
    | "iterations"
    | "work"
    | "oscillation"
    | "overrun"
    | "cancelled"
    | "stale";
  readonly detail?: string;
  readonly iterations?: number;
  readonly work?: number;
  readonly previews?: readonly ConvergencePreview<State>[];
  readonly unmet?: readonly string[];
  readonly period?: number;
}> {}

type Control = Readonly<{
  signal?: AbortSignal;
  /** Does the captured base still belong to this run? Checked again before acceptance. */
  isCurrent?: () => boolean;
}>;

function unavailable(control: Control) {
  if (control.signal?.aborted) return new FeedbackRejected<never>({ reason: "cancelled" });
  if (control.isCurrent?.() === false) return new FeedbackRejected<never>({ reason: "stale" });
}

function compute<A>(operation: () => A, reason: "state" | "step" | "residual" | "exact") {
  try {
    return operation();
  } catch (error) {
    let detail = "Feedback calculation threw.";
    if (error instanceof Error) detail = error.message;
    return new FeedbackRejected<never>({ reason, detail });
  }
}

const isJson = Schema.is(Schema.Json);
const checkState = <State extends Schema.Json>(state: State) =>
  compute(() => {
    if (!isJson(state)) return new FeedbackRejected<never>({ reason: "state" });
    return structuredClone(state);
  }, "state");

export type FeedbackSnapshot<State> = Readonly<{ tick: RuntimeTick; state: State }>;

export type DiscreteFeedback<State extends Schema.Json, Input> = Control &
  Readonly<{
    initial: State;
    /** Derive a candidate from a detached copy of the last accepted state. */
    step: (previous: FeedbackSnapshot<State>, input: Input) => State | FeedbackRejected;
  }>;

/**
 * One explicit logical step per call (for example, one simulation tick).
 * Reading, failure and cancellation never advance the last accepted snapshot.
 */
export const openDiscreteFeedback = Effect.fnUntraced(function* <State extends Schema.Json, Input>(
  definition: DiscreteFeedback<State, Input>,
) {
  const blocked = unavailable(definition);
  if (blocked) return yield* blocked;
  const initial = checkState(definition.initial);
  if (initial instanceof FeedbackRejected) return yield* initial;

  let accepted: FeedbackSnapshot<State> = { tick: runtimeTick(0), state: initial };
  const read = () => structuredClone(accepted);
  const advance = Effect.fnUntraced(function* (input: Input) {
    const blocked = unavailable(definition);
    if (blocked) return yield* blocked;
    const next = compute(() => definition.step(read(), input), "step");
    if (next instanceof FeedbackRejected) return yield* next;
    const state = checkState(next);
    if (state instanceof FeedbackRejected) return yield* state;
    const superseded = unavailable(definition);
    if (superseded) return yield* superseded;
    accepted = { state, tick: runtimeTick(accepted.tick + 1) };
    return read();
  });
  return Object.freeze({ read, advance });
});

const TickInterval = Schema.Int.check(Schema.isGreaterThan(0));
const validInterval = Schema.is(TickInterval);
const validCatchUpLimit = Schema.is(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 240 })),
);

export type FeedbackTime = Readonly<{ atMs: number; elapsedMs: number }>;

function untilCancelled(signal: AbortSignal) {
  return Effect.callback<never, FeedbackRejected>((resume) => {
    const abort = () => resume(Effect.fail(new FeedbackRejected({ reason: "cancelled" })));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal.removeEventListener("abort", abort));
  });
}

/**
 * Scoped fixed logical ticks on the same Effect Clock used by behavior cues.
 * Overrun stops the session without skipping a tick or publishing a backlog.
 */
export const openTemporalFeedback = Effect.fnUntraced(function* <State extends Schema.Json>(
  definition: DiscreteFeedback<State, FeedbackTime> &
    Readonly<{
      intervalMs: number;
      /** Maximum ticks due together or processed without sleeping; defaults to 240. */
      maxCatchUpTicks?: number;
    }>,
) {
  const { intervalMs, maxCatchUpTicks = 240 } = definition;
  if (!validInterval(intervalMs) || !validCatchUpLimit(maxCatchUpTicks)) {
    return yield* new FeedbackRejected({ reason: "configuration" });
  }
  const session = yield* openDiscreteFeedback(definition);
  const clock = yield* Clock.Clock;
  const start = clock.currentTimeMillisUnsafe();
  const began = clock.monotonicTimeNanosUnsafe();
  const elapsed = () => Number(clock.monotonicTimeNanosUnsafe() - began) / 1_000_000;
  const run = Effect.gen(function* () {
    let elapsedMs = intervalMs;
    let burst = 0;
    while (true) {
      const atMs = start + elapsedMs;
      const wait = elapsedMs - elapsed();
      if (wait > 0) {
        burst = 0;
        yield* Effect.sleep(Math.ceil(wait));
      }
      const due = Math.floor((elapsed() - elapsedMs) / intervalMs) + 1;
      if (due <= 0) continue;
      if (due > maxCatchUpTicks || burst >= maxCatchUpTicks) {
        return yield* new FeedbackRejected({
          reason: "overrun",
          detail: "Temporal catch-up budget exceeded.",
        });
      }
      yield* session.advance({ atMs, elapsedMs });
      burst += 1;
      elapsedMs += intervalMs;
      yield* Effect.yieldNow;
    }
  });
  let lifetime: Effect.Effect<never, FeedbackRejected> = run;
  if (definition.signal) lifetime = Effect.raceFirst(run, untilCancelled(definition.signal));
  const ticking = yield* Effect.forkScoped(Effect.interruptible(lifetime));
  return Object.freeze({
    read: session.read,
    awaitStopped: Fiber.join(ticking),
    stop: Fiber.interrupt(ticking),
  });
});

const boundedInt = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
export const ConvergenceLimitsSchema = Schema.Struct({
  maxIterations: boundedInt(1, 1_000_000),
  maxWork: boundedInt(1, Number.MAX_SAFE_INTEGER),
  maxPreviews: boundedInt(0, 1_000),
  yieldEvery: boundedInt(1, 256),
});

export type Convergence<State extends Schema.Json> = Control &
  Readonly<{
    initial: State;
    /** A stationary, pure transition on a detached candidate. */
    step: (previous: State) => State | FeedbackRejected;
    residual: (previous: State, next: State) => number;
    exact: readonly Readonly<{ id: string; test: (candidate: State) => boolean }>[];
    tolerance: number;
    /** The declared upper bound on work performed inside one step. */
    stepWork: number;
    limits: typeof ConvergenceLimitsSchema.Type;
  }>;

export type Converged<State> = Readonly<{
  value: State;
  iterations: number;
  work: number;
  residual: number;
  previews: readonly ConvergencePreview<State>[];
}>;

const validLimits = Schema.is(ConvergenceLimitsSchema);
const validTolerance = Schema.is(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)));
const validStepWork = Schema.is(boundedInt(1, Number.MAX_SAFE_INTEGER));

/**
 * Iterate detached state only. A small residual and every exact condition are
 * both required. A result carries evidence for review, with no publication port.
 */
export const runConvergence = Effect.fnUntraced(function* <State extends Schema.Json>(
  definition: Convergence<State>,
): Effect.fn.Return<Converged<State>, FeedbackRejected<State>> {
  const { limits, tolerance, exact, stepWork, step, residual: measure } = definition;
  if (!validLimits(limits) || !validTolerance(tolerance) || !validStepWork(stepWork)) {
    return yield* new FeedbackRejected<State>({ reason: "configuration" });
  }
  const { maxIterations, maxWork, maxPreviews, yieldEvery } = limits;
  const checks = [...exact];
  const checkIds = new Set(checks.map(({ id }) => id));
  if (checks.length > 256 || checkIds.size !== checks.length || checkIds.has("")) {
    return yield* new FeedbackRejected<State>({
      reason: "configuration",
      detail: "Invalid exact conditions",
    });
  }
  // Reserve every callback and the equality check before starting an iteration.
  const workPerIteration = stepWork + 2 + checks.length;
  const blocked = unavailable(definition);
  if (blocked) return yield* blocked;
  const initial = checkState(definition.initial);
  if (initial instanceof FeedbackRejected) return yield* initial;

  const ring: ConvergencePreview<State>[] = [];
  let iterations = 0;
  let work = 0;
  let unmet: string[] = [];
  const report = () => ({
    iterations,
    work,
    previews: [...ring].sort((left, right) => left.iteration - right.iteration),
  });
  const reject = (failure: Pick<FeedbackRejected, "reason" | "detail" | "period">) =>
    new FeedbackRejected<State>({
      reason: failure.reason,
      detail: failure.detail,
      period: failure.period,
      ...report(),
      unmet,
    });
  let previous = initial;
  let checkpoint = initial;
  let checkpointLength = 1;
  let distance = 0;

  while (iterations < maxIterations) {
    if (iterations % yieldEvery === 0) yield* Effect.yieldNow;
    const blocked = unavailable(definition);
    if (blocked) return yield* reject(blocked);
    if (workPerIteration > maxWork - work) {
      return yield* reject({ reason: "work" });
    }
    work += workPerIteration;
    iterations += 1;

    const candidate = compute(() => step(structuredClone(previous)), "step");
    if (candidate instanceof FeedbackRejected) return yield* reject(candidate);
    const next = checkState(candidate);
    if (next instanceof FeedbackRejected) return yield* reject(next);
    const residual = compute(
      () => measure(structuredClone(previous), structuredClone(next)),
      "residual",
    );
    if (residual instanceof FeedbackRejected) return yield* reject(residual);
    if (!validTolerance(residual)) {
      return yield* reject({ reason: "residual" });
    }
    const failedChecks = compute(
      () => checks.filter(({ test }) => !test(structuredClone(next))).map(({ id }) => id),
      "exact",
    );
    if (failedChecks instanceof FeedbackRejected) return yield* reject(failedChecks);
    unmet = failedChecks;
    if (maxPreviews > 0) {
      ring[(iterations - 1) % maxPreviews] = {
        iteration: iterations,
        residual,
        exact: unmet.length === 0,
        state: structuredClone(next),
      };
    }
    const superseded = unavailable(definition);
    if (superseded) return yield* reject(superseded);
    if (residual <= tolerance && unmet.length === 0) {
      return { value: next, residual, ...report() };
    }

    // Brent's cycle detection uses one additional state, independent of the iteration cap.
    distance += 1;
    if (distance > 1 && Equal.equals(checkpoint, next)) {
      return yield* reject({ reason: "oscillation", period: distance });
    }
    if (distance === checkpointLength) {
      checkpoint = next;
      checkpointLength *= 2;
      distance = 0;
    }
    previous = next;
  }
  return yield* reject({ reason: "iterations" });
});
