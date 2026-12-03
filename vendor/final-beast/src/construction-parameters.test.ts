import { expect, test } from "bun:test";
import { compileParameters, ParameterRejected } from "./construction-parameters";

const literal = (value: number) => ({ kind: "literal", value });
const ref = (id: string) => ({ kind: "ref", id });
const product = (left: unknown, right: unknown) => ({ kind: "multiply", left, right });
const number = { kind: "number" as const, min: 0, max: 100 };
const integer = { kind: "integer" as const, min: 0, max: 8 };
const input = (
  id: string,
  type: typeof number | typeof integer,
  value: number,
  visibility = "public",
) => ({
  id,
  visibility,
  type,
  default: value,
});
const derived = (id: string, type: typeof number, expression: unknown) => ({
  id,
  visibility: "derived",
  type,
  expression,
});
const parameters = {
  inputs: [
    derived("used", number, product(ref("count"), ref("pitch"))),
    input("length", number, 20),
    input("count", integer, 3),
    input("pitch", number, 5, "private"),
  ],
  rules: [{ id: "fits", left: ref("used"), max: ref("length") }],
};

test("resolve typed values and forward dependencies independently of a World", () => {
  const plan = compileParameters(parameters);
  if (plan instanceof ParameterRejected) throw plan;
  expect(plan.publicType("pitch")).toBeUndefined();
  expect(plan.publicType("used")).toBeUndefined();
  expect(plan.publicType("count")).toEqual(integer);
  expect(plan.evaluate()).toEqual({ length: 20, count: 3, pitch: 5, used: 15 });
  const expression = plan.expression(
    { kind: "subtract", left: ref("used"), right: literal(2) },
    number,
    "child:width",
  );
  if (expression instanceof ParameterRejected) throw expression;
  const values = plan.evaluate({ count: 4, length: 23 });
  if (values instanceof ParameterRejected) throw values;
  expect(expression.dependencies).toEqual(["used"]);
  expect(expression.evaluate(values)).toBe(18);
  expect(plan.evaluate()).toEqual({ length: 20, count: 3, pitch: 5, used: 15 });
  expect(Object.isFrozen(values)).toBe(true);
  expect(plan.evaluate({ count: 3, length: 14 })).toMatchObject({
    reason: "rule",
    ids: ["fits", "used", "length"],
  });
  expect(plan.evaluate({ length: 14, count: 2 })).toMatchObject({ used: 10 });
  expect(plan.evaluate({ count: 2.5 })).toMatchObject({ reason: "type" });
  expect(plan.evaluate({ count: 9 })).toMatchObject({ reason: "range" });
  expect(plan.evaluate({ count: Infinity })).toMatchObject({ reason: "schema" });
  expect(plan.evaluate({ pitch: 1 })).toMatchObject({ reason: "private", ids: ["pitch"] });
  expect(plan.evaluate({ used: 1 })).toMatchObject({ reason: "private", ids: ["used"] });
  expect(plan.evaluate({ missing: 1 })).toMatchObject({ reason: "reference", ids: ["missing"] });
  expect(
    plan.expression(ref("length"), { kind: "integer", min: 0, max: 9 }, "count"),
  ).toMatchObject({ reason: "type" });
});

test("reject invalid defaults, dependency cycles, bad references and numeric overflow", () => {
  expect(compileParameters({ ...parameters, inputs: [input("count", integer, 9)] })).toMatchObject({
    reason: "range",
  });
  expect(
    compileParameters({
      ...parameters,
      inputs: [input("count", integer, 1), input("count", integer, 2)],
    }),
  ).toMatchObject({ reason: "duplicate" });
  expect(
    compileParameters({
      ...parameters,
      rules: [{ id: "bad", left: literal(1), max: ref("absent") }],
    }),
  ).toMatchObject({ reason: "reference", ids: ["bad", "absent"] });
  expect(
    compileParameters({
      inputs: [derived("a", number, ref("b")), derived("b", number, ref("a"))],
      rules: [],
    }),
  ).toMatchObject({ reason: "cycle", ids: ["a", "b", "a"] });
  expect(
    compileParameters({
      inputs: [derived("a", number, product(literal(1e300), literal(1e300)))],
      rules: [],
    }),
  ).toMatchObject({ reason: "type", ids: ["a"] });
  expect(
    compileParameters({
      inputs: [derived("a", number, product(literal(1e10), literal(1e10)))],
      rules: [],
    }),
  ).toMatchObject({ reason: "type", ids: ["a"] });
  expect(
    compileParameters({
      ...parameters,
      rules: [{ id: "invalid-default", left: ref("used"), max: literal(1) }],
    }),
  ).toMatchObject({ reason: "rule" });
});
