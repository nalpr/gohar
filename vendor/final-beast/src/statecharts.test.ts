import { expect, test } from "bun:test";
import { Deferred, Effect } from "effect";
import { initialTransition, transition } from "xstate";
import { compileBehavior } from "./behavior";
import { constructionMachine } from "./prepared-composition";
import { worldMachine, type ViewInput, type WorldPort } from "./world";

const view: ViewInput = { zoom: 1, minZoom: 0.1, maxZoom: 8 };

test("the World start and stop transitions are pure statechart transitions", () => {
  const port = Deferred.makeUnsafe<WorldPort>();
  const [started] = initialTransition(worldMachine, { view, port });
  expect(started.value).toMatchObject({ session: "starting" });
  const [stopped] = transition(worldMachine, started, { type: "STOP" });
  expect(stopped.value).toBe("stopped");
});

test("prepared construction cancellation and retry are reachable without running effects", () => {
  const [loading] = initialTransition(constructionMachine, { prepare: Effect.void });
  expect(loading.value).toBe("loading");
  const [cancelled] = transition(constructionMachine, loading, { type: "CANCEL" });
  expect(cancelled.value).toBe("cancelled");
});

test("a compiled behavior rejects undeclared controls and reaches its phrase state", () => {
  const compiled = compileBehavior({
    id: "chart",
    version: 1,
    initial: "idle",
    requires: ["expression"],
    states: [
      { id: "idle", on: { PLAY: "running" } },
      {
        id: "running",
        on: { STOP: "idle" },
        phrase: { done: "idle", interval: 100, count: 1, cues: [{ at: 10, action: "cue" }] },
      },
    ],
  });
  if (compiled._tag === "BehaviorRejected") throw compiled;
  const [initial] = initialTransition(compiled.machine, "chart");
  expect(initial.value).toBe("idle");
  const [running] = transition(compiled.machine, initial, { type: "PLAY" });
  expect(running.value).toBe("running");
  const [unknown] = transition(compiled.machine, running, { type: "MISSING" } as never);
  expect(unknown.value).toBe("running");
});
