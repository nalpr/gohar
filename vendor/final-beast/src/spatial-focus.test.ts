import { expect, test } from "bun:test";
import { focusSpatialTarget } from "./spatial-focus";
import type { CameraPort } from "./world";

test("spatial focus frames only a valid target in the active World", () => {
  let lens = { x: 12, y: 10, zoom: 1 };
  const camera: CameraPort = {
    read: () => lens,
    write: (next) => {
      lens = next;
    },
    viewport: () => ({ width: 400, height: 200 }),
    zoomRange: { min: 0.2, max: 8 },
  };
  const target = { world: "garden", kind: "area", id: "mist" } as const;
  const lookup = () => ({ at: { x: 40, y: 60 }, width: 160, height: 80 });
  const original = lens;
  expect(focusSpatialTarget(camera, "seed", target, lookup)).toMatchObject({ reason: "scope" });
  expect(focusSpatialTarget(camera, "garden", target, () => undefined)).toMatchObject({
    reason: "missing",
  });
  expect(focusSpatialTarget(camera, "garden", { ...target, kind: "wrong" }, lookup)).toMatchObject({
    reason: "target",
  });
  expect(lens).toBe(original);
  expect(focusSpatialTarget(camera, "garden", target, lookup)).toBeUndefined();
  expect(lens).toEqual({ x: 40, y: 60, zoom: 2 });
});

test("focus frames a line-like Area by its nonzero extent and rejects unusable bounds", () => {
  let lens = { x: 12, y: 10, zoom: 1 };
  const camera: CameraPort = {
    read: () => lens,
    write: (next) => {
      lens = next;
    },
    viewport: () => ({ width: 400, height: 200 }),
    zoomRange: { min: 0.2, max: 8 },
  };
  const target = { world: "garden", kind: "area", id: "line" } as const;
  const focus = (width: number, height: number) =>
    focusSpatialTarget(camera, "garden", target, () => ({
      at: { x: 40, y: 60 },
      width,
      height,
    }));

  expect(focus(0, 80)).toBeUndefined();
  expect(lens).toEqual({ x: 40, y: 60, zoom: 2 });
  lens = { x: 12, y: 10, zoom: 1 };
  expect(focus(80, 0)).toBeUndefined();
  expect(lens).toEqual({ x: 40, y: 60, zoom: 4 });

  for (const [width, height] of [
    [0, 0],
    [Infinity, 80],
    [80, Infinity],
    [NaN, 80],
    [-1, 80],
    [80, -1],
  ] as const) {
    lens = { x: 12, y: 10, zoom: 1 };
    expect(focus(width, height)).toMatchObject({ reason: "target" });
    expect(lens).toEqual({ x: 12, y: 10, zoom: 1 });
  }
});
