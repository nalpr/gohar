import { Data, Schema } from "effect";

const Key = Schema.NonEmptyString;
type Expression =
  | Readonly<{ kind: "literal"; value: number }>
  | Readonly<{ kind: "ref"; id: string }>
  | Readonly<{ kind: "add" | "subtract" | "multiply"; left: Expression; right: Expression }>;

export const ParameterExpression: Schema.Codec<Expression, Expression> = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("literal"), value: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("ref"), id: Key }),
  Schema.Struct({
    kind: Schema.Literals(["add", "subtract", "multiply"]),
    left: Schema.suspend(() => ParameterExpression),
    right: Schema.suspend(() => ParameterExpression),
  }),
]);

export const ParameterType = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("number"), min: Schema.Finite, max: Schema.Finite }),
  Schema.Struct({ kind: Schema.Literal("integer"), min: Schema.Int, max: Schema.Int }),
]);
export const ParameterOverrides = Schema.Record(Key, Schema.Finite);
export const ParameterDefinition = Schema.Struct({
  inputs: Schema.Array(
    Schema.Union([
      Schema.Struct({
        id: Key,
        visibility: Schema.Literals(["public", "private"]),
        type: ParameterType,
        default: Schema.Finite,
      }),
      Schema.Struct({
        id: Key,
        visibility: Schema.Literal("derived"),
        type: ParameterType,
        expression: ParameterExpression,
      }),
    ]),
  ),
  rules: Schema.Array(
    Schema.Struct({ id: Key, left: ParameterExpression, max: ParameterExpression }),
  ),
});
export type ParameterDefinition = typeof ParameterDefinition.Type;
export type ParameterExpression = typeof ParameterExpression.Type;
export type ParameterOverrides = typeof ParameterOverrides.Type;
type ValueType = typeof ParameterType.Type;
type Values = Readonly<Record<string, number>>;

export class ParameterRejected extends Data.TaggedError("ParameterRejected")<{
  readonly reason:
    | "schema"
    | "duplicate"
    | "reference"
    | "cycle"
    | "private"
    | "type"
    | "range"
    | "rule";
  readonly ids: readonly string[];
}> {}

const failure = (reason: ParameterRejected["reason"], ...ids: string[]) =>
  new ParameterRejected({ reason, ids });
const options = { onExcessProperty: "error" } as const;
export const decodeParameterOverrides = Schema.decodeUnknownResult(ParameterOverrides);
const decodeDefinition = Schema.decodeUnknownResult(ParameterDefinition);
const decodeExpression = Schema.decodeUnknownResult(ParameterExpression);

const numberKind = (n: number) => (Number.isSafeInteger(n) ? "integer" : "number");
function check(type: ValueType, value: number, id: string) {
  if (!Number.isFinite(value) || (type.kind === "integer" && !Number.isSafeInteger(value)))
    return failure("type", id);
  if (value < type.min || value > type.max) return failure("range", id);
}

type CompiledExpression = Readonly<{
  dependencies: readonly string[];
  evaluate: (values: Values) => number | ParameterRejected;
}>;
export type CompiledParameters = Readonly<{
  publicType: (id: string) => ValueType | undefined;
  expression: (
    expression: unknown,
    type: ValueType,
    id: string,
  ) => CompiledExpression | ParameterRejected;
  evaluate: (overrides?: unknown) => Values | ParameterRejected;
}>;

/** Pure, closed-scope parameter evaluation; independent of construction and World execution. */
export function compileParameters(input: unknown): CompiledParameters | ParameterRejected {
  const decoded = decodeDefinition(input, options);
  if (decoded._tag === "Failure") return failure("schema");
  const { inputs, rules } = decoded.success;
  const definitions = new Map(inputs.map((entry) => [entry.id, entry]));
  if (definitions.size !== inputs.length) return failure("duplicate", "input");
  if (new Set(rules.map(({ id }) => id)).size !== rules.length) return failure("duplicate", "rule");
  for (const entry of inputs) {
    Object.freeze(entry.type);
    if (entry.type.min > entry.type.max) return failure("range", entry.id);
    if (entry.visibility !== "derived") {
      const issue = check(entry.type, entry.default, entry.id);
      if (issue) return issue;
    }
  }
  function compile(ast: Expression, id: string) {
    const dependencies = new Set<string>();
    function visit(
      expr: Expression,
    ): { kind: ValueType["kind"]; run: (values: Values) => number } | ParameterRejected {
      if (expr.kind === "literal") return { kind: numberKind(expr.value), run: () => expr.value };
      if (expr.kind === "ref") {
        const definition = definitions.get(expr.id);
        if (!definition) return failure("reference", id, expr.id);
        const ref = expr.id;
        dependencies.add(ref);
        return { kind: definition.type.kind, run: (values) => values[ref]! };
      }
      const left = visit(expr.left);
      if (left instanceof ParameterRejected) return left;
      const right = visit(expr.right);
      if (right instanceof ParameterRejected) return right;
      return {
        kind: left.kind === "integer" && right.kind === "integer" ? "integer" : "number",
        run(values) {
          const a = left.run(values);
          const b = right.run(values);
          if (!Number.isFinite(a) || !Number.isFinite(b)) return NaN;
          const result = expr.kind === "add" ? a + b : expr.kind === "subtract" ? a - b : a * b;
          return left.kind === "integer" &&
            right.kind === "integer" &&
            !Number.isSafeInteger(result)
            ? NaN
            : result;
        },
      };
    }
    const compiled = visit(ast);
    if (compiled instanceof ParameterRejected) return compiled;
    return { ...compiled, dependencies: Object.freeze([...dependencies]) };
  }
  function bind(
    ast: Expression,
    type: ValueType,
    id: string,
  ): CompiledExpression | ParameterRejected {
    const compiled = compile(ast, id);
    if (compiled instanceof ParameterRejected) return compiled;
    if (type.kind === "integer" && compiled.kind !== "integer") return failure("type", id);
    const bounds = { ...type };
    return Object.freeze({
      dependencies: compiled.dependencies,
      evaluate(values: Values) {
        const result = compiled.run(values);
        return check(bounds, result, id) ?? result;
      },
    });
  }
  const derived = new Map<string, CompiledExpression>();
  for (const entry of inputs) {
    if (entry.visibility !== "derived") continue;
    const bound = bind(entry.expression, entry.type, entry.id);
    if (bound instanceof ParameterRejected) return bound;
    derived.set(entry.id, bound);
  }
  const order = new Set<string>();
  const pending = new Set<string>();
  function visit(id: string): ParameterRejected | undefined {
    if (order.has(id)) return;
    if (pending.has(id)) return failure("cycle", ...pending, id);
    pending.add(id);
    for (const dependency of derived.get(id)?.dependencies ?? []) {
      const issue = visit(dependency);
      if (issue) return issue;
    }
    pending.delete(id);
    order.add(id);
  }
  for (const id of derived.keys()) {
    const issue = visit(id);
    if (issue) return issue;
  }
  const comparisons: { id: string; a: CompiledExpression; b: CompiledExpression }[] = [];
  const numeric = { kind: "number", min: -Number.MAX_VALUE, max: Number.MAX_VALUE } as const;
  for (const { id, left, max } of rules) {
    const a = bind(left, numeric, id);
    if (a instanceof ParameterRejected) return a;
    const b = bind(max, numeric, id);
    if (b instanceof ParameterRejected) return b;
    comparisons.push({ id, a, b });
  }
  const plan: CompiledParameters = Object.freeze({
    publicType: (id) => {
      const entry = definitions.get(id);
      return entry?.visibility === "public" ? entry.type : undefined;
    },
    expression: (input, type, id) => {
      const ast = decodeExpression(input, options);
      return ast._tag === "Failure" ? failure("schema", id) : bind(ast.success, type, id);
    },
    evaluate(overrides: unknown = {}) {
      const values = Object.create(null) as Record<string, number>;
      const decoded = decodeParameterOverrides(overrides, options);
      if (decoded._tag === "Failure") return failure("schema", "overrides");
      for (const [id, value] of Object.entries(decoded.success)) {
        const entry = definitions.get(id);
        if (!entry) return failure("reference", id);
        if (entry.visibility !== "public") return failure("private", id);
        const issue = check(entry.type, value, id);
        if (issue) return issue;
        values[id] = value;
      }
      for (const entry of inputs)
        if (entry.visibility !== "derived" && !Object.hasOwn(values, entry.id))
          values[entry.id] = entry.default;
      for (const id of order) {
        const expression = derived.get(id);
        if (!expression) continue;
        const value = expression.evaluate(values);
        if (value instanceof ParameterRejected) return value;
        values[id] = value;
      }
      for (const { id, a, b } of comparisons) {
        const left = a.evaluate(values);
        if (left instanceof ParameterRejected) return left;
        const right = b.evaluate(values);
        if (right instanceof ParameterRejected) return right;
        if (left > right)
          return failure("rule", id, ...new Set([...a.dependencies, ...b.dependencies]));
      }
      return Object.freeze(values);
    },
  });
  const defaults = plan.evaluate();
  return defaults instanceof ParameterRejected ? defaults : plan;
}
