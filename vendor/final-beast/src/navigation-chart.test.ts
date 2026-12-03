import { expect, test } from "bun:test";
import { createNavigation } from "./navigation-chart";

type Visit = Readonly<{ id: string }>;
const visit = (id: string): Visit => ({ id });

test("the navigation chart owns nested visits, handoff phase and exact cancellation", () => {
  const chart = createNavigation<Visit>();
  const state = () => chart.getSnapshot();
  expect(state().context.visits).toEqual([]);
  expect(state().context.handoff).toBeUndefined();

  chart.send({ type: "BEGIN_ENTER", visit: visit("a") });
  expect(state().context.handoff).toEqual({ kind: "enter", visit: visit("a") });
  expect(state().context.visits).toEqual([]);
  chart.send({ type: "COMMIT" });
  expect(state().context.visits).toEqual([visit("a")]);
  expect(state().context.handoff).toBeUndefined();

  chart.send({ type: "BEGIN_ENTER", visit: visit("b") });
  chart.send({ type: "CANCEL" });
  expect(state().context.visits).toEqual([visit("a")]);
  expect(state().context.handoff).toBeUndefined();

  chart.send({ type: "BEGIN_RETURN", visit: visit("a") });
  expect(state().context.handoff).toEqual({ kind: "return", visit: visit("a") });
  chart.send({ type: "COMMIT" });
  expect(state().context.visits).toEqual([]);

  chart.send({ type: "BEGIN_RETURN", visit: visit("a") });
  expect(state().context.handoff).toBeUndefined();
});

test("a transition rejects a second begin and commits exactly one layer", () => {
  const chart = createNavigation<Visit>();
  chart.send({ type: "BEGIN_ENTER", visit: visit("a") });
  chart.send({ type: "BEGIN_ENTER", visit: visit("b") });
  expect(chart.getSnapshot().context.handoff).toEqual({ kind: "enter", visit: visit("a") });
  chart.send({ type: "COMMIT" });
  expect(chart.getSnapshot().context.visits).toEqual([visit("a")]);
  chart.send({ type: "COMMIT" });
  expect(chart.getSnapshot().context.visits).toEqual([visit("a")]);
});
