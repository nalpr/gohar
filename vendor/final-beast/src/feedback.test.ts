import { expect, test } from "bun:test";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { runtimeTick } from "./contracts";
import {
  FeedbackRejected,
  openDiscreteFeedback,
  openTemporalFeedback,
  runConvergence,
} from "./feedback";
import {
  compileDependencyEvaluation,
  DependencyRejected,
  evaluateDependencies,
  type DependencyProgram,
} from "./dependency-evaluation";

const limits = { maxIterations: 16, maxWork: 100, maxPreviews: 2, yieldEvery: 1 };
const rejectStep = new FeedbackRejected({ reason: "step", detail: "No admissible geometry" });

test("a graph self read can use a discrete boundary's last accepted pass", () => {
  const plan = Effect.runSync(
    compileDependencyEvaluation({
      operations: [{ id: "pulse", reads: ["count", "increment"], writes: ["count"] }],
      boundaries: [
        { id: "sample", mode: "discrete", reads: [{ operation: "pulse", value: "count" }] },
      ],
    }),
  );
  const programs = new Map<string, DependencyProgram>([
    ["pulse", ({ count, increment }) => ({ count: Number(count) + Number(increment) })],
  ]);
  const feedback = Effect.runSync(
    openDiscreteFeedback({
      initial: { count: 0 },
      step: ({ state }, increment: number) => {
        const evaluated = evaluateDependencies(plan, {
          current: { increment },
          previous: new Map([["sample", state]]),
          programs,
        });
        if (evaluated instanceof DependencyRejected) return rejectStep;
        return { count: Number(evaluated.count) };
      },
    }),
  );
  expect(Effect.runSync(feedback.advance(2)).state.count).toBe(2);
  expect(Effect.runSync(feedback.advance(3)).state.count).toBe(5);
  expect(Effect.runSync(Effect.result(feedback.advance(NaN)))).toMatchObject({
    failure: { reason: "step" },
  });
  expect(feedback.read()).toEqual({ tick: runtimeTick(2), state: { count: 5 } });
});

test("discrete feedback advances only from its last accepted state; rejected and inspected copies are isolated", () => {
  const seed = { points: [1] };
  const boundary = Effect.runSync(
    openDiscreteFeedback({
      initial: seed,
      step: ({ state, tick }, value: number) => {
        state.points.push(value + tick);
        if (value === 2) return rejectStep;
        return state;
      },
    }),
  );
  const first = Effect.runSync(boundary.advance(3));
  first.state.points.push(100);
  seed.points.push(200);
  expect(Effect.runSync(Effect.result(boundary.advance(2)))).toMatchObject({
    failure: { reason: "step" },
  });
  expect(boundary.read()).toEqual({ state: { points: [1, 3] }, tick: runtimeTick(1) });
  expect(Effect.runSync(boundary.advance(5))).toEqual({
    state: { points: [1, 3, 6] },
    tick: runtimeTick(2),
  });
});

test("temporal feedback uses scoped TestClock ticks and stops when its scope closes", async () => {
  let accepted = 0;
  const run = Effect.gen(function* () {
    const read = yield* Effect.scoped(
      Effect.gen(function* () {
        const timed = yield* openTemporalFeedback({
          intervalMs: 20,
          initial: { times: [] as number[] },
          step: ({ state, tick }, { atMs, elapsedMs }) => {
            accepted += 1;
            expect(tick * 20 + 20).toBe(elapsedMs);
            return { times: [...state.times, atMs] };
          },
        });
        yield* TestClock.adjust(19);
        expect(timed.read().tick).toBe(runtimeTick(0));
        yield* TestClock.adjust(42);
        expect(timed.read()).toEqual({ state: { times: [20, 40, 60] }, tick: runtimeTick(3) });
        return timed.read;
      }),
    );
    yield* TestClock.adjust(100);
    expect(read().tick).toBe(runtimeTick(3));
    expect(accepted).toBe(3);
  });
  await Effect.runPromise(run.pipe(Effect.provide(TestClock.layer())));
});

test("temporal cancellation fails promptly without advancing the clock", async () => {
  const controller = new AbortController();
  const run = Effect.gen(function* () {
    const timed = yield* openTemporalFeedback<number>({
      intervalMs: 100,
      initial: 0,
      step: ({ state }) => state + 1,
      signal: controller.signal,
    });
    controller.abort();
    expect(yield* Effect.result(timed.awaitStopped)).toMatchObject({
      failure: { reason: "cancelled" },
    });
    expect(timed.read()).toEqual({ state: 0, tick: runtimeTick(0) });
  });
  await Effect.runPromise(Effect.scoped(run).pipe(Effect.provide(TestClock.layer())));
});

test("temporal feedback evaluates causally ordered dependencies against prior accepted samples", async () => {
  const plan = Effect.runSync(
    compileDependencyEvaluation({
      operations: [
        { id: "actuator", reads: ["load"], writes: ["level"] },
        { id: "probe", reads: ["level"], writes: ["load"] },
      ],
      boundaries: [
        { id: "sample", mode: "temporal", reads: [{ operation: "actuator", value: "load" }] },
      ],
    }),
  );
  const programs = new Map<string, DependencyProgram>([
    ["actuator", ({ load }) => ({ level: Number(load) + 1 })],
    ["probe", ({ level }) => ({ load: Number(level) * 2 })],
  ]);
  const run = Effect.gen(function* () {
    const timed = yield* openTemporalFeedback({
      intervalMs: 20,
      initial: { load: 1, level: 0 },
      step: ({ state }) => {
        const evaluated = evaluateDependencies(plan, {
          current: {},
          previous: new Map([["sample", state]]),
          programs,
        });
        if (evaluated instanceof DependencyRejected) return rejectStep;
        return { load: Number(evaluated.load), level: Number(evaluated.level) };
      },
    });
    yield* TestClock.adjust(20);
    expect(timed.read()).toEqual({ tick: runtimeTick(1), state: { level: 2, load: 4 } });
    yield* TestClock.adjust(20);
    expect(timed.read()).toEqual({ tick: runtimeTick(2), state: { level: 5, load: 10 } });
  });
  await Effect.runPromise(Effect.scoped(run).pipe(Effect.provide(TestClock.layer())));
});

test.each([
  { label: "overdue sleep", lateWake: true, accepted: 1 },
  { label: "continuous backlog", lateWake: false, accepted: 2 },
])(
  "temporal catch-up budget retains the last accepted tick after $label",
  async ({ lateWake, accepted }) => {
    let now = 0;
    const readNanos = () => BigInt(now) * 1_000_000n;
    const stalledClock: Clock.Clock = {
      currentTimeMillisUnsafe: () => now,
      currentTimeMillis: Effect.sync(() => now),
      currentTimeNanosUnsafe: readNanos,
      currentTimeNanos: Effect.sync(readNanos),
      monotonicTimeNanosUnsafe: readNanos,
      monotonicTimeNanos: Effect.sync(readNanos),
      sleep: () =>
        Effect.sync(() => {
          if (now === 0) now = 20;
          else now = 1_000;
        }),
    };
    const run = Effect.gen(function* () {
      const timed = yield* openTemporalFeedback<number>({
        intervalMs: 20,
        maxCatchUpTicks: 2,
        initial: 0,
        step: ({ state }) => {
          if (!lateWake) now += 20;
          return state + 1;
        },
      });
      expect(yield* Effect.result(timed.awaitStopped)).toMatchObject({
        failure: { reason: "overrun" },
      });
      expect(timed.read()).toEqual({ state: accepted, tick: runtimeTick(accepted) });
    });
    await Effect.runPromise(
      Effect.scoped(run).pipe(Effect.provideService(Clock.Clock, stalledClock)),
    );
  },
);

test("convergence requires both residual and exact conditions, and returns bounded detached diagnostics", async () => {
  const seed = { n: 0 };
  const result = await Effect.runPromise(
    runConvergence({
      initial: seed,
      step: (previous) => {
        previous.n += 1;
        return previous;
      },
      residual: (previous, next) => {
        const delta = next.n - previous.n;
        next.n = 999;
        return delta;
      },
      tolerance: 1,
      stepWork: 2,
      exact: [
        {
          id: "physical-range",
          test: (candidate) => {
            const passed = candidate.n >= 4;
            candidate.n = -9;
            return passed;
          },
        },
        { id: "even-spacing", test: (candidate) => candidate.n % 2 === 0 },
      ],
      limits,
    }),
  );
  expect(result).toEqual({
    value: { n: 4 },
    iterations: 4,
    work: 24,
    residual: 1,
    previews: [
      { iteration: 3, residual: 1, exact: false, state: { n: 3 } },
      { iteration: 4, residual: 1, exact: true, state: { n: 4 } },
    ],
  });
  result.previews[0]!.state.n = 200;
  expect(result.value).toEqual({ n: 4 });
  result.value.n = 100;
  expect(result.previews[1]!.state).toEqual({ n: 4 });
  expect(seed).toEqual({ n: 0 });
});

test("convergence rejects oscillations, non-finite residuals and exhausted work before an unbudgeted step", async () => {
  const rotating = {
    initial: 0,
    step: (state: number) => (state + 1) % 3,
    residual: () => 1,
    tolerance: 0,
    exact: [],
    stepWork: 1,
    limits,
  };
  const run = <A>(effect: Effect.Effect<A, FeedbackRejected>) =>
    Effect.runPromise(Effect.result(effect));
  expect(await run(runConvergence(rotating))).toMatchObject({
    failure: { reason: "oscillation", period: 3, iterations: 6 },
  });
  expect(await run(runConvergence({ ...rotating, residual: () => NaN }))).toMatchObject({
    failure: { reason: "residual", iterations: 1 },
  });
  let calls = 0;
  expect(
    await run(
      runConvergence({
        ...rotating,
        step: (state) => {
          calls += 1;
          return state + 1;
        },
        limits: { ...limits, maxWork: 7 },
      }),
    ),
  ).toMatchObject({ failure: { reason: "work", iterations: 2, work: 6 } });
  expect(calls).toBe(2);
  expect(
    await run(
      runConvergence({
        ...rotating,
        step: (state) => state,
        residual: () => 0,
        exact: [{ id: "geometry", test: () => false }],
        limits: { ...limits, maxIterations: 2, maxPreviews: 0 },
      }),
    ),
  ).toMatchObject({
    failure: { reason: "iterations", iterations: 2, previews: [], unmet: ["geometry"] },
  });
});

test("yielding allows cancellation and a changed base cannot admit a final candidate", async () => {
  const controller = new AbortController();
  let steps = 0;
  const definition = {
    initial: 0,
    step: (state: number) => {
      steps += 1;
      return state + 1;
    },
    residual: () => 1,
    tolerance: 0,
    exact: [],
    stepWork: 1,
    limits,
  };
  const run = Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(
      runConvergence({ ...definition, signal: controller.signal }),
    );
    yield* Effect.yieldNow;
    controller.abort();
    expect(yield* Effect.result(Fiber.join(fiber))).toMatchObject({
      failure: { reason: "cancelled" },
    });
  });
  await Effect.runPromise(run);
  expect(steps).toBeLessThan(limits.maxIterations);

  let current = true;
  const stale = runConvergence({
    ...definition,
    isCurrent: () => current,
    residual: () => {
      current = false;
      return 0;
    },
  });
  expect(await Effect.runPromise(Effect.result(stale))).toMatchObject({
    failure: {
      reason: "stale",
      iterations: 1,
      work: 3,
      previews: [{ iteration: 1, residual: 0, exact: true, state: 1 }],
    },
  });
});

test("typed step defects and explicit cancellation carry only the retained detached evidence", async () => {
  const seed = { n: 0 };
  const definition = {
    initial: seed,
    residual: () => 1,
    tolerance: 0,
    exact: [],
    stepWork: 1,
    limits: { ...limits, maxPreviews: 1 },
  };
  const thrown = await Effect.runPromise(
    Effect.result(
      runConvergence({
        ...definition,
        step: (previous) => {
          previous.n += 1;
          if (previous.n === 3) throw new Error("Jammed guide");
          return previous;
        },
      }),
    ),
  );
  expect(thrown).toMatchObject({
    failure: {
      reason: "step",
      detail: "Jammed guide",
      iterations: 3,
      work: 9,
      previews: [{ iteration: 2, residual: 1, exact: true, state: { n: 2 } }],
    },
  });
  if (thrown._tag === "Failure") thrown.failure.previews![0]!.state.n = 99;
  expect(seed).toEqual({ n: 0 });

  const controller = new AbortController();
  expect(
    await Effect.runPromise(
      Effect.result(
        runConvergence({
          ...definition,
          signal: controller.signal,
          step: (previous) => ({ n: previous.n + 1 }),
          residual: (_, candidate) => {
            if (candidate.n === 2) controller.abort();
            return 1;
          },
        }),
      ),
    ),
  ).toMatchObject({
    failure: {
      reason: "cancelled",
      iterations: 2,
      work: 6,
      previews: [{ iteration: 2, residual: 1, exact: true, state: { n: 2 } }],
    },
  });
});
