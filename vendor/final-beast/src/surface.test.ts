import { expect, test } from "bun:test";
import { Container, GraphicsPath } from "pixi.js";
import { Attachments } from "./attachment";
import { paintSurface, surface } from "./surface";

test("native contours render as independent fills or outlines, including open paths", () => {
  const rectangle = new GraphicsPath().rect(0, 0, 60, 30);
  const fill = surface(rectangle, { fill: 0x4488bb });
  const outline = surface(rectangle, { outline: { width: 4, color: 0xdddddd } });
  const open = surface(new GraphicsPath().moveTo(0, 0).lineTo(60, 0).lineTo(60, 30), {
    outline: { width: 4, color: 0xdd88bb },
  });
  const centre = { x: 30, y: 15 };
  expect(fill.containsPoint(centre)).toBe(true);
  expect(outline.containsPoint(centre)).toBe(false);
  expect(outline.containsPoint({ x: 30, y: 1 })).toBe(true);
  expect(open.containsPoint({ x: 30, y: 1 })).toBe(true);
  expect(open.containsPoint(centre)).toBe(false);
  expect(
    surface(new GraphicsPath().circle(0, 0, 12), { fill: 1 }).containsPoint({ x: 7, y: 0 }),
  ).toBe(true);
  expect(
    surface(new GraphicsPath().ellipse(0, 0, 12, 4), { fill: 1 }).containsPoint({ x: 0, y: 7 }),
  ).toBe(false);
  expect(
    surface(new GraphicsPath().poly([0, 0, 20, 0, 0, 20]), { fill: 1 }).containsPoint({
      x: 18,
      y: 18,
    }),
  ).toBe(false);
});

test("repainting with a wider outline cannot move an attached contour point", () => {
  const root = new Container();
  const parentA = root.addChild(
    new Container({ position: { x: 30, y: 20 }, rotation: Math.PI / 2 }),
  );
  const parentB = root.addChild(
    new Container({ position: { x: 55, y: 20 }, scale: { x: 2, y: 0.5 } }),
  );
  const contour = new GraphicsPath().rect(0, 0, 40, 25);
  const a = parentA.addChild(surface(contour, { fill: 0x449988 }));
  const b = parentB.addChild(surface(contour, { outline: { width: 1, color: 0xc588ee } }));
  const reference = { node: a, point: { x: 20, y: 0 }, scope: a };
  const moving = { node: b, point: { x: 5, y: 0 }, scope: b };
  const attachments = new Attachments(root);
  expect(attachments.attach(moving, reference)).toBeUndefined();
  const before = b.getLocalBounds().width;
  paintSurface(b, contour, { fill: 0x996622, outline: { width: 19, color: 0xffffff } });
  expect(b.getLocalBounds().width).toBeGreaterThan(before);
  expect(a.containsPoint({ x: 20, y: 10 })).toBe(true);
  expect(attachments.point(moving).x).toBeCloseTo(30);
  expect(attachments.point(moving).y).toBeCloseTo(40);
  expect(attachments.transform(a, { translate: { x: 9, y: -7 } })).toBeUndefined();
  expect(attachments.point(moving).x).toBeCloseTo(39);
  expect(attachments.point(moving).y).toBeCloseTo(33);
});
