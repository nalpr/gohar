import { areaId } from "./contracts";
import { expect, test } from "bun:test";
import { areaContains, evaluateArea, evaluateMembers, type Area } from "./areas";

const sun: Area = {
  id: areaId("sun"),
  label: "SUN PATCH",
  shape: { kind: "ellipse", x: 0, y: 0, rx: 40, ry: 24 },
  intensity: 0.7,
  edge: "inclusive",
};
const mist: Area = {
  id: areaId("mist"),
  label: "MIST BAND",
  shape: { kind: "ellipse", x: 18, y: 0, rx: 34, ry: 30 },
  intensity: 0.6,
  edge: "inclusive",
};

test("overlap shows the difference between Strongest and Capped Sum", () => {
  const strongest = evaluateArea([sun, mist], { x: 8, y: 0 }, "strongest", 0.9);
  const capped = evaluateArea([sun, mist], { x: 8, y: 0 }, "capped-sum", 0.9);
  expect(strongest.contributions.get("sun")).toBe(0.7);
  expect(strongest.contributions.get("mist")).toBe(0.6);
  expect(strongest.strongest).toBe(0.7);
  expect(strongest.cappedSum).toBe(0.9);
  expect(strongest.total).toBe(0.7);
  expect(capped.total).toBe(0.9);

  const onlySun = evaluateArea([sun, mist], { x: -30, y: 0 }, "strongest");
  expect(onlySun.contributions.get("sun")).toBe(0.7);
  expect(onlySun.contributions.get("mist")).toBe(0);
  expect(onlySun.total).toBe(0.7);
});

test("the authored edge rule is explicit", () => {
  expect(areaContains(sun, { x: 40, y: 0 })).toBe(true);
  expect(areaContains({ ...sun, edge: "exclusive" }, { x: 40, y: 0 })).toBe(false);
  expect(areaContains({ ...sun, edge: "exclusive" }, { x: 39.999, y: 0 })).toBe(true);
  const rect: Area = {
    id: areaId("rect"),
    label: "RECT",
    shape: { kind: "rect", x: 0, y: 0, width: 20, height: 10 },
    intensity: 1,
    edge: "inclusive",
  };
  expect(areaContains(rect, { x: 10, y: 5 })).toBe(true);
  expect(areaContains(rect, { x: 10.01, y: 5 })).toBe(false);
});

test("each member is evaluated independently; changing policy reads the same anchors", () => {
  const members = [
    { id: "pot-a", anchor: { x: 8, y: 0 } },
    { id: "pot-b", anchor: { x: 64, y: 0 } },
  ];
  const before = members.map(({ anchor }) => ({ ...anchor }));
  const strongest = evaluateMembers([sun, mist], members, "strongest");
  const capped = evaluateMembers([sun, mist], members, "capped-sum", 0.9);
  expect(strongest.get("pot-a")!.total).toBe(0.7);
  expect(strongest.get("pot-b")!.total).toBe(0);
  expect(capped.get("pot-a")!.total).toBe(0.9);
  expect(capped.get("pot-b")!.total).toBe(0);
  expect(members.map(({ anchor }) => anchor)).toEqual(before);

  const moved = members.map((member, index) =>
    index === 0 ? { ...member, anchor: { x: -70, y: 0 } } : member,
  );
  const after = evaluateMembers([sun, mist], moved, "capped-sum", 0.9);
  expect(after.get("pot-a")!.total).toBe(0);
  expect(after.get("pot-b")!.total).toBe(0);
});
