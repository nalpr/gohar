import { expect, test } from "bun:test";
import { Effect } from "effect";
import {
  compileDependencyEvaluation,
  evaluateDependencies,
  type DependencyProgram,
} from "./dependency-evaluation";

test("dependency order and causes are stable under declaration reorder", () => {
  const operations = [
    { id: "probe", reads: ["height", "porosity"], writes: ["score"] },
    { id: "frame", reads: ["seed"], writes: ["porosity", "height"] },
    { id: "paint", reads: ["score"], writes: [] },
  ];
  const plan = Effect.runSync(compileDependencyEvaluation({ operations }));
  const reordered = operations.toReversed().map((op) => ({
    ...op,
    reads: op.reads.toReversed(),
    writes: op.writes.toReversed(),
  }));
  expect(Effect.runSync(compileDependencyEvaluation({ operations: reordered }))).toEqual(plan);
  expect(plan.order.map(({ id }) => id)).toEqual(["frame", "probe", "paint"]);
  expect(plan.edges).toEqual([
    { from: "probe", to: "paint", value: "score" },
    { from: "frame", to: "probe", value: "height" },
    { from: "frame", to: "probe", value: "porosity" },
  ]);
});

test("rejects implicit cycles and self reads with a concrete causal witness", () => {
  const operations = [
    { id: "A", reads: ["b"], writes: ["a"] },
    { id: "B", reads: ["a"], writes: ["b"] },
  ];
  const result = Effect.runSync(Effect.result(compileDependencyEvaluation({ operations })));
  expect(result).toMatchObject({
    _tag: "Failure",
    failure: {
      _tag: "DependencyRejected",
      reason: "cycle",
      cycle: {
        path: ["A", "B", "A"],
        edges: [
          { from: "A", to: "B", value: "a" },
          { from: "B", to: "A", value: "b" },
        ],
      },
    },
  });
  const self = { operations: [{ id: "A", reads: ["a"], writes: ["a"] }] };
  expect(Effect.runSync(Effect.result(compileDependencyEvaluation(self)))).toMatchObject({
    failure: { reason: "cycle", cycle: { path: ["A", "A"] } },
  });
});

test("a declared boundary reads the prior accepted value only and does not hide a parallel cause", () => {
  const operations = [
    { id: "A", reads: ["b", "upstream"], writes: ["a"] },
    { id: "B", reads: ["a"], writes: ["b", "other"] },
  ];
  const boundaries = [{ id: "latch", mode: "discrete", reads: [{ operation: "A", value: "b" }] }];
  const plan = Effect.runSync(compileDependencyEvaluation({ operations, boundaries }));
  expect(plan.components).toEqual([["A", "B"]]);
  expect(plan.order.map(({ id }) => id)).toEqual(["A", "B"]);
  expect(plan.edges).toContainEqual({ from: "B", to: "A", value: "b", boundary: "latch" });
  const programs = new Map<string, DependencyProgram>([
    [
      "A",
      (reads) => {
        expect(Object.keys(reads)).toEqual(["b", "upstream"]);
        expect(Reflect.get(reads, "toString")).toBeUndefined();
        const upstream = reads.upstream;
        if (!Array.isArray(upstream)) throw new Error("Invalid test input");
        upstream.push(999);
        return { a: Number(reads.b) + Number(upstream[0]) };
      },
    ],
    ["B", ({ a }) => ({ b: Number(a) * 2, other: null })],
  ]);
  const current = { b: 100, upstream: [3] };
  const previous = new Map([["latch", { b: 5 }]]);
  expect(evaluateDependencies(plan, { current, previous, programs })).toEqual({
    upstream: [3],
    a: 8,
    b: 16,
    other: null,
  });
  expect(current).toEqual({ b: 100, upstream: [3] });
  expect(evaluateDependencies(plan, { current, programs })).toMatchObject({
    _tag: "DependencyRejected",
    reason: "missing-read",
    operation: "A",
    value: "b",
    boundary: "latch",
  });

  const stillCyclic = [{ id: "A", reads: ["b", "other"], writes: ["a"] }, operations[1]!];
  const rejected = Effect.runSync(
    Effect.result(compileDependencyEvaluation({ operations: stillCyclic, boundaries })),
  );
  expect(rejected).toMatchObject({
    failure: { reason: "cycle", cycle: { edges: [{ value: "a" }, { value: "other" }] } },
  });
});

test("rejects undeclared boundary reads, ambiguous writers and undeclared outputs", () => {
  const operations = [{ id: "A", reads: [], writes: ["a"] }];
  const check = (input: unknown) =>
    Effect.runSync(Effect.result(compileDependencyEvaluation(input)));
  expect(
    check({ operations: [...operations, { id: "B", reads: [], writes: ["a"] }] }),
  ).toMatchObject({
    failure: { reason: "multiple-writers", operation: "B", value: "a" },
  });
  expect(
    check({
      operations,
      boundaries: [{ id: "pretend", mode: "convergence", reads: [{ operation: "A", value: "a" }] }],
    }),
  ).toMatchObject({ failure: { reason: "boundary", boundary: "pretend", value: "a" } });
  const plan = Effect.runSync(compileDependencyEvaluation({ operations }));
  const programs = new Map([["A", () => ({ a: 1, hidden: 10 })]]);
  expect(evaluateDependencies(plan, { current: {}, programs })).toMatchObject({
    _tag: "DependencyRejected",
    reason: "invalid-write",
    operation: "A",
    value: "hidden",
  });
});
