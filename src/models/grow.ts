import { Effect } from "effect";
import { chooseSnap, defineSnapRules, compileDependencyEvaluation, evaluateDependencies, DependencyRejected, FeedbackRejected, openDiscreteFeedback, compileSignals, emptyWorld, nodeId, openSignalNetwork, signalPoint, type SignalDelivery } from "../engine";
import { Table, must, node } from "./base";

/**
 * Level 3 · GROW. A seed of 2 jewels, planted at an age (25…45). From the planting year on,
 * every year a typed signal travels the sky path from the ☀ to the tree; each delivery
 * multiplies the treasure by 1.1. At 65 the tree must reach the 👑 line (40).
 * The years are signal deliveries on our own clock; the planting age is the seed's committed pose.
 */
export const SEED = 2;
export const RATE = 1.1;
export const END = 65;
export const GOAL = 40;
export const plots = [25, 30, 35, 40, 45] as const;
export const plotX = (i: number) => 60 + i * 70;
export const PLOT_Y = 610;
export const YEAR_MS = 220;

export function growWorld() {
  return new Table({
    ...emptyWorld("gohar-grow"),
    nodes: [
      node("sun", "sun", 70, 120),
      node("tree", "tree", 300, 430),
      node("sky", "frame", 70, 120),
      node("seed", "seed", 200, 530),
    ],
    paths: [
      {
        frame: nodeId("sky"),
        spec: { start: { x: 0, y: 0 }, segments: [{ kind: "quadratic", control: { x: 260, y: -60 }, to: { x: 230, y: 250 } }] },
        anchors: [{ id: nodeId("arrive"), at: { kind: "proportion", value: 1 }, policy: "clamp" }],
      },
    ],
  });
}
export const signals = {
  id: "years",
  version: 1 as const,
  world: "gohar-grow",
  ports: [
    { node: "sun", name: "out", accepts: ["pulse" as const] },
    { node: "tree", name: "in", accepts: ["pulse" as const] },
  ],
  routes: [
    { id: "year", from: { node: "sun", port: "out" }, to: { node: "tree", port: "in" }, path: "sky", arrival: "arrive", payload: "pulse" as const, policy: "departure-time" as const, unitsPerSecond: 3200 },
  ],
  bindings: [],
};

/** Plots are snap guides; a release within 80 of one plants the seed there. */
export const plotGuides = defineSnapRules({ enter: 80, leave: 80, guides: plots.map((_, i) => ({ id: `plot-${i}`, at: { x: plotX(i), y: PLOT_Y }, priority: 0 })) });
export function snapPlot(p: { x: number; y: number }) {
  const g = chooseSnap(plotGuides, p);
  return g ? Number(g.id.split("-")[1]) : undefined;
}
export function plant(t: Table, i: number) {
  return t.moveTo("seed", plotX(i), PLOT_Y);
}
/** Engine fact: the plot the seed sits in (committed pose), or undefined. */
export function plotOf(t: Table) {
  const p = t.at("seed")!;
  const i = plots.findIndex((_, k) => Math.abs(plotX(k) - p.x) < 1 && Math.abs(p.y - PLOT_Y) < 1);
  return i < 0 ? undefined : i;
}
export const finalValue = (startAge: number) => SEED * RATE ** (END - startAge);

/**
 * Compounding is feedback: this year's treasure reads last year's accepted treasure through a
 * discrete boundary of a dependency graph. One delivered year = one accepted feedback step.
 */
export function compounding(seed = SEED) {
  const plan = Effect.runSync(
    compileDependencyEvaluation({
      operations: [{ id: "grow", reads: ["treasure", "rate"], writes: ["treasure"] }],
      boundaries: [{ id: "last-year", mode: "discrete", reads: [{ operation: "grow", value: "treasure" }] }],
    }),
  );
  const programs = new Map([["grow", ({ treasure, rate }: Record<string, unknown>) => ({ treasure: Number(treasure) * Number(rate) })]]);
  const fb = Effect.runSync(
    openDiscreteFeedback({
      initial: { treasure: seed },
      step: ({ state }, rate: number) => {
        const out = evaluateDependencies(plan, { current: { rate }, previous: new Map([["last-year", state]]), programs });
        return out instanceof DependencyRejected ? new FeedbackRejected({ reason: "step" }) : { treasure: Number(out.treasure) };
      },
    }),
  );
  return { year: (rate = RATE) => Effect.runSync(fb.advance(rate)).state.treasure, read: () => fb.read() };
}

/** The year clock. tick(ms) sends one pulse per year due and returns the deliveries. */
export function clock(t: Table) {
  const plot = plotOf(t);
  const startAge = plot === undefined ? END + 1 : plots[plot]!;
  const net = openSignalNetwork(must(compileSignals(signals, t.read()), "signals"), t.execution, t.world);
  let now = 0;
  let age = plots[0] as number;
  const tree = compounding();
  let grown = 0;
  const log: SignalDelivery[] = [];
  return {
    get age() { return age; },
    get value() { return tree.read().state.treasure; },
    get years() { return grown; },
    get done() { return age >= END && net.inFlight().length === 0; },
    flight: () => { const f = net.inFlight()[0]; return f ? signalPoint(f, now) : undefined; },
    log,
    tick(ms: number) {
      now += ms;
      const due = Math.floor(now / YEAR_MS) + plots[0];
      while (age < Math.min(due, END)) {
        // each year lives at its own instant on our clock, so a slow frame never skips a year
        const at = (age - plots[0]) * YEAR_MS;
        for (const d of net.advance(at)) { log.push(d); tree.year(RATE); grown++; }
        if (age >= startAge) must(net.send("year", { kind: "pulse", value: age }, at), "send");
        age++;
      }
      for (const d of net.advance(now)) { log.push(d); tree.year(RATE); grown++; }
      return tree.read().state.treasure;
    },
  };
}
export const won = (value: number) => value >= GOAL;
