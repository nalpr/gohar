import { emptyWorld, type PhysicalDefinition } from "../engine";
import { STAGE, Table, node, openTrial, type Trial } from "./base";

/**
 * Level 1 · SPLIT. Twelve jewels of income rain into three jars: 👑 yours, 🏠 needs, ✨ joy.
 * Two gold dividers set the jars' widths. The pour is a real fixed-step physical trial; the
 * landed poses are checkpointed into the World and the jars are counted by semantic query.
 */
export const N = 12;
export const COL = STAGE.w / N;
export const JAR = { top: 500, bottom: 660 } as const;
export const jars = ["self", "home", "joy"] as const;
export type Jar = (typeof jars)[number];
export const goal: Record<Jar, number> = { self: 2, home: 6, joy: 1 };
/** The gentle suggestion: 👑 3 · 🏠 6 · ✨ 3 (columns). */
export const hint = { a: 3, b: 9 } as const;
export const start = { a: 4, b: 8 } as const;
export const jewelStart = (i: number) => ({ x: (i + 0.5) * COL, y: 90 + (i % 3) * 34 + Math.floor(i / 3) * 6 });

export function splitWorld() {
  const doc = {
    ...emptyWorld("gohar-split"),
    nodes: [
      node("floor", "fixture", STAGE.w / 2, JAR.bottom + 10),
      node("wall-l", "fixture", -10, 400),
      node("wall-r", "fixture", STAGE.w + 10, 400),
      node("div-a", "divider", start.a * COL, (JAR.top + JAR.bottom) / 2),
      node("div-b", "divider", start.b * COL, (JAR.top + JAR.bottom) / 2),
      ...Array.from({ length: N }, (_, i) => node(`gem-${i}`, "jewel", jewelStart(i).x, jewelStart(i).y)),
    ],
  };
  return new Table(doc);
}

/** Column of a divider (snapped between jewel columns, keeping each jar ≥ 1 column). */
export function columnOf(t: Table, id: "div-a" | "div-b") {
  return Math.round(t.at(id)!.x / COL);
}
export function setDivider(t: Table, id: "div-a" | "div-b", x: number) {
  const a = columnOf(t, "div-a"), b = columnOf(t, "div-b");
  let c = Math.round(x / COL);
  c = id === "div-a" ? Math.max(1, Math.min(b - 1, c)) : Math.max(a + 1, Math.min(N - 1, c));
  return t.moveTo(id, c * COL, t.at(id)!.y);
}

export function physics(): PhysicalDefinition {
  const mat = { elasticity: 0.05, dynamicFriction: 0.6, staticFriction: 0.8, density: 1 };
  const half = (JAR.bottom - JAR.top) / 2;
  return {
    id: "split-pour",
    version: 1,
    world: "gohar-split",
    gravity: { x: 0, y: 900 },
    bodies: [
      { id: "floor", node: "floor", type: "static", shapes: [{ shape: { kind: "box", halfWidth: STAGE.w, halfHeight: 10 } }] },
      { id: "wall-l", node: "wall-l", type: "static", shapes: [{ shape: { kind: "box", halfWidth: 10, halfHeight: 400 } }] },
      { id: "wall-r", node: "wall-r", type: "static", shapes: [{ shape: { kind: "box", halfWidth: 10, halfHeight: 400 } }] },
      { id: "div-a", node: "div-a", type: "static", shapes: [{ shape: { kind: "box", halfWidth: 3, halfHeight: half } }] },
      { id: "div-b", node: "div-b", type: "static", shapes: [{ shape: { kind: "box", halfWidth: 3, halfHeight: half } }] },
      ...Array.from({ length: N }, (_, i) => ({
        id: `gem-${i}`,
        node: `gem-${i}`,
        type: "dynamic" as const,
        allowRotation: false,
        shapes: [{ shape: { kind: "circle" as const, radius: 12 }, material: mat }],
      })),
    ],
    joints: [],
  };
}

export const gems = Array.from({ length: N }, (_, i) => `gem-${i}`);
export function pour(t: Table): Trial {
  return openTrial(t, physics());
}
/** Run to rest (bounded) then publish. Used by tests; the view steps one frame at a time. */
export function pourToRest(t: Table) {
  const trial = pour(t);
  for (let i = 0; i < 600 && !(i > 60 && trial.settled()); i++) trial.step();
  trial.publish(gems);
  trial.stop();
  return count(t);
}
export function jarRect(t: Table, jar: Jar) {
  const a = t.at("div-a")!.x, b = t.at("div-b")!.x;
  const [x0, x1] = jar === "self" ? [0, a] : jar === "home" ? [a, b] : [b, STAGE.w];
  return { x: x0, y: JAR.top - 40, w: x1 - x0, h: JAR.bottom - JAR.top + 40 };
}
/** Engine fact: jewels inside each jar (semantic query over the committed World). */
export function count(t: Table) {
  return Object.fromEntries(jars.map((j) => [j, t.within("jewel", jarRect(t, j)).length])) as Record<Jar, number>;
}
export function won(c: Record<Jar, number>) {
  return jars.every((j) => c[j] >= goal[j]);
}
/** Refusal → feeling → advice: which jar went hungry. */
export function advice(c: Record<Jar, number>): Jar | undefined {
  return jars.find((j) => c[j] < goal[j]);
}
