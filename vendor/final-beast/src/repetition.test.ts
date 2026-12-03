import { expect, test } from "bun:test";
import { Result } from "effect";
import { Container, GraphicsPath } from "pixi.js";
import { Attachments } from "./attachment";
import { grid, linear, radial, repeat } from "./repetition";
import { surface } from "./surface";

function success<A, E>(result: Result.Result<A, E>): A {
  if (result._tag === "Failure") throw result.failure;
  return result.success;
}

test("linear and grid slots use explicit local vectors and a stable row-major order", () => {
  expect(success(linear({ x: 4, y: 7 }, { x: -2, y: 3 }, 3)).map(({ x, y }) => [x, y])).toEqual([
    [4, 7],
    [2, 10],
    [0, 13],
  ]);
  expect(
    success(grid({ x: -5, y: 9 }, { x: 3, y: 1 }, { x: -1, y: 2 }, 2, 2)).map(({ index, x, y }) => [
      index,
      x,
      y,
    ]),
  ).toEqual([
    [0, -5, 9],
    [1, -2, 10],
    [2, -6, 11],
    [3, -3, 12],
  ]);
  const empty = success(grid({ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, 0, 3));
  expect(
    success(
      repeat(empty, () => {
        throw new Error("factory called for zero slots");
      }),
    ).copies,
  ).toEqual([]);
});

test("radial slots are half-open, and rotation can be fixed or follow their angles", () => {
  const inputs = { count: 4, radius: 8, start: Math.PI / 2, sweep: 2 * Math.PI };
  const center = { x: 10, y: -10 };
  const entries = success(radial(center, { ...inputs, facing: "radial" }));
  const expected = [
    [10, -2],
    [2, -10],
    [10, -18],
    [18, -10],
  ];
  expect(entries).toHaveLength(4);
  entries.forEach((entry, index) => {
    expect(entry.x).toBeCloseTo(expected[index]![0]!);
    expect(entry.y).toBeCloseTo(expected[index]![1]!);
    expect(entry.rotation).toBeCloseTo(((index + 1) * Math.PI) / 2);
  });
  expect(
    success(radial(center, { ...inputs, facing: "fixed" })).map(({ rotation }) => rotation),
  ).toEqual([0, 0, 0, 0]);
});

test("repeat preserves authored transforms and attachments affect only the nominated copy", () => {
  const slots = success(linear({ x: 20, y: 11 }, { x: 50, y: 3 }, 2));
  const contour = new GraphicsPath().rect(0, 0, 10, 20);
  const instances = success(
    repeat(slots, () => {
      const group = new Container({ position: { x: 4, y: 6 } });
      group.addChild(surface(contour, { fill: 0xffcc00 }));
      return group;
    }),
  );
  const root = new Container();
  root.addChild(instances.root);
  const [first, sibling] = instances.copies;
  if (!first || !sibling) throw new Error("Expected two copies");
  const fixed = root.addChild(new Container({ position: { x: 49, y: 80 } }));
  const at = { x: 4, y: 0 };
  const a = { node: first.node, point: at, scope: first.frame };
  const b = { node: fixed, point: { x: 0, y: 0 }, scope: fixed };
  const links = new Attachments(root);
  expect(links.attach(a, b)).toBeUndefined();
  expect(links.point(a)).toMatchObject({ x: 49, y: 80 });
  expect(links.transform(fixed, { translate: { x: -4, y: 13 } })).toBeUndefined();
  expect(links.point(a)).toMatchObject({ x: 45, y: 93 });
  expect(first.node.position).toMatchObject({ x: 4, y: 6 });
  expect(sibling.frame.position).toMatchObject({ x: 70, y: 14 });
  expect(first.node.children[0]).not.toBe(sibling.node.children[0]);
  first.frame.destroy({ children: true });
  expect(sibling.node.destroyed).toBe(false);
});

test("invalid dimensions and non-fresh factories are rejected instead of moving existing nodes", () => {
  const origin = { x: 0, y: 0 };
  expect(linear(origin, origin, -1)).toMatchObject({
    _tag: "Failure",
    failure: { reason: "count" },
  });
  expect(grid(origin, origin, origin, 400, 400)).toMatchObject({
    _tag: "Failure",
    failure: { reason: "count" },
  });
  expect(
    radial(origin, { radius: Infinity, count: 3, start: 0, sweep: 1, facing: "fixed" }),
  ).toMatchObject({ _tag: "Failure", failure: { reason: "placement" } });
  const root = new Container();
  const owned = root.addChild(new Container());
  expect(repeat(success(linear(origin, origin, 1)), () => owned)).toMatchObject({
    _tag: "Failure",
    failure: { reason: "instance" },
  });
  expect(owned.parent).toBe(root);
  expect(owned.destroyed).toBe(false);
});
