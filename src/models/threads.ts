import { captureSelection, compileSignals, emptyWorld, nodeId, openSignalNetwork, readSemanticView, resolveSelection, type PhysicalDefinition, type SignalDelivery } from "../engine";
import { STAGE, Table, must, node, openTrial } from "./base";

/**
 * Level 6 · THREADS. Nine jewels hang by threads from three stars (sources of income:
 * 🌙 ☀ ⭐). At first all hang from one. When you're ready the shears cut the most-loaded star:
 * a real physical trial — impulses snap its distance joints (break events), those jewels fall.
 * Each break is a typed signal travelling to the 💔. The landed poses are checkpointed and the
 * jewels still above the abyss are counted by semantic query. Keep 6.
 */
export const N = 9;
export const KEEP = 6;
export const hooks = [
  { id: "moon", x: 80 },
  { id: "sun", x: 200 },
  { id: "star", x: 320 },
] as const;
export const HOOK_Y = 110;
export const ABYSS_Y = 520;
export const hangAt = (h: number, k: number) => ({ x: hooks[h]!.x + ((k % 2) * 2 - 1) * 16 * (k > 0 ? 1 : 0), y: 200 + k * 30 });

export function threadsWorld() {
  return new Table({
    ...emptyWorld("gohar-threads"),
    nodes: [
      ...hooks.map((h) => node(h.id, "source", h.x, HOOK_Y)),
      node("heart", "heart", 200, 640),
      node("wire", "frame", 200, 60),
      ...Array.from({ length: N }, (_, k) => node(`gem-${k}`, "jewel", hangAt(1, k).x, hangAt(1, k).y)),
    ],
    paths: [
      { frame: nodeId("wire"), spec: { start: { x: 0, y: 0 }, segments: [{ kind: "quadratic", control: { x: 230, y: 300 }, to: { x: 0, y: 580 } }] }, anchors: [{ id: nodeId("end"), at: { kind: "proportion", value: 1 }, policy: "clamp" }] },
    ],
  });
}
/** Engine fact: which jewels hang from each source (semantic query over a column under it). */
export function loads(t: Table) {
  return hooks.map((h) => t.within("jewel", { x: h.x - 60, y: HOOK_Y, w: 120, h: ABYSS_Y - HOOK_Y }, "y"));
}
/** Re-hang a jewel under the nearest source (bottom of its strand). */
export function hang(t: Table, gem: string, x: number) {
  const h = hooks.reduce((b, hk, i) => (Math.abs(hk.x - x) < Math.abs(hooks[b]!.x - x) ? i : b), 0);
  const strand = loads(t)[h]!.filter((g) => g !== gem);
  const p = hangAt(h, strand.length);
  return t.moveTo(gem, p.x, p.y);
}
/** Restack every strand so jewels sit neatly (after a move). */
export function tidy(t: Table) {
  loads(t).forEach((strand, h) => strand.forEach((g, k) => { const p = hangAt(h, k); t.moveTo(g, p.x, p.y); }));
}
export const target = (l: string[][]) => l.reduce((b, s, i) => (s.length > l[b]!.length ? i : b), 0);

export function physics(t: Table): PhysicalDefinition {
  const l = loads(t);
  return {
    id: "threads",
    version: 1,
    world: "gohar-threads",
    gravity: { x: 0, y: 600 },
    bodies: [
      ...hooks.map((h) => ({ id: h.id, node: h.id, type: "static" as const, shapes: [{ shape: { kind: "circle" as const, radius: 10 }, sensor: true }] })),
      ...Array.from({ length: N }, (_, k) => ({ id: `gem-${k}`, node: `gem-${k}`, type: "dynamic" as const, allowRotation: false, shapes: [{ shape: { kind: "circle" as const, radius: 11 }, material: { density: 1, elasticity: 0.1 }, filter: { category: 2, mask: 0 } }] })),
    ],
    joints: l.flatMap((strand, h) =>
      strand.map((g) => {
        const p = t.at(g)!;
        const len = Math.hypot(p.x - hooks[h]!.x, p.y - HOOK_Y);
        return { id: `thread-${g}`, kind: "distance" as const, body1: hooks[h]!.id, body2: g, anchor1: { x: 0, y: 0 }, anchor2: { x: 0, y: 0 }, jointMin: 0, jointMax: len, maxForce: 4e6, breakUnderForce: true, removeOnBreak: true };
      }),
    ),
  };
}
export const signals = {
  id: "snaps",
  version: 1 as const,
  world: "gohar-threads",
  ports: [
    { node: "wire", name: "cut", accepts: ["break" as const] },
    { node: "heart", name: "feel", accepts: ["break" as const] },
  ],
  routes: [{ id: "snap", from: { node: "wire", port: "cut" }, to: { node: "heart", port: "feel" }, path: "wire", arrival: "end", payload: "break" as const, policy: "departure-time" as const, unitsPerSecond: 900 }],
  bindings: [{ route: "snap", on: "break" as const }],
};
export const gems = Array.from({ length: N }, (_, k) => `gem-${k}`);
/** Open the cut: a physical trial + signal network sharing one fixed-step clock. */
export function cut(t: Table) {
  const l = loads(t);
  const victim = target(l);
  // a saved selection: the exact, ordered jewels on the strand that will be cut
  const doomed = captureSelection(readSemanticView(t.execution, { worlds: [t.world] }), l[victim]!.map((id) => ({ kind: "node" as const, world: t.world, id: nodeId(id) })));
  const trial = openTrial(t, physics(t));
  const net = openSignalNetwork(must(compileSignals(signals, t.read()), "signals"), t.execution, t.world, trial.trial.token);
  const delivered: SignalDelivery[] = [];
  let n = 0;
  return {
    victim,
    trial,
    net,
    delivered,
    step() {
      const cmds = n === 20 ? l[victim]!.map((g) => ({ kind: "impulse" as const, body: g, impulse: { x: (Math.random() - 0.5) * 0, y: 2.5e5 } })) : [];
      const s = trial.step(cmds);
      n++;
      const r = net.ingest(s, s.elapsedMs);
      delivered.push(...r.delivered);
      return s;
    },
    get ticks() { return n; },
    finish() {
      trial.publish(gems);
      trial.stop();
      net.close();
      const view = readSemanticView(t.execution, { worlds: [t.world] });
      const strand = resolveSelection(view, doomed).members.map((m) => String((m as { id: string }).id));
      const safe = new Set(t.within("jewel", { x: 0, y: 0, w: STAGE.w, h: ABYSS_Y }));
      return { kept: safe.size, fell: strand.filter((id) => !safe.has(id)) };
    },
  };
}
export const kept = (t: Table) => t.within("jewel", { x: 0, y: 0, w: STAGE.w, h: ABYSS_Y }).length;
export const won = (k: number) => k >= KEEP;
export function cutToRest(t: Table) {
  const c = cut(t);
  for (let i = 0; i < 200; i++) c.step();
  const breaks = c.trial.events.filter((e) => e.kind === "break").length;
  return { ...c.finish(), breaks, delivered: c.delivered.length };
}
