import { Container, Graphics } from "pixi.js";
import { gold, pearl, stone } from "../style/palette";
import { gem, glow, icon, type Icon } from "./draw";
import type { P, Stage } from "./stage";

export type Ghost = { kind: "drag"; from: P; to: P } | { kind: "tap"; at: P };

/**
 * The wordless teacher. A ghost fingertip performs the gesture (from level data) until the
 * player touches; advice is a feeling on the thing that suffered plus the ghost showing the fix.
 */
export function ghost(stage: Stage, g: Ghost, opts: { untilTouch?: boolean; loops?: number } = {}) {
  const c = new Container();
  const halo = glow(pearl, 30, 0.5);
  const pad = new Graphics().circle(0, 0, 13).fill({ color: pearl, alpha: 0.55 }).stroke({ width: 2, color: pearl, alpha: 0.9 });
  const ring = new Graphics().circle(0, 0, 16).stroke({ width: 2, color: gold });
  const trail = new Graphics();
  c.addChild(trail, halo, ring, pad);
  stage.fx.addChild(c);
  let t = 0, loops = 0, alive = true;
  const from = g.kind === "drag" ? g.from : g.at, to = g.kind === "drag" ? g.to : g.at;
  const stop = stage.tick((dt) => {
    if (!alive) return;
    t += dt / 1000;
    const cyc = 2.4, k = (t % cyc) / cyc;
    if (t > (loops + 1) * cyc) loops++;
    if (opts.loops && loops >= opts.loops) return kill();
    const press = k < 0.18 ? k / 0.18 : 1;
    const travel = Math.min(1, Math.max(0, (k - 0.2) / 0.5));
    const e = travel < 0.5 ? 2 * travel * travel : 1 - (-2 * travel + 2) ** 2 / 2;
    const x = from.x + (to.x - from.x) * e, y = from.y + (to.y - from.y) * e;
    c.position.set(x, y);
    c.alpha = k > 0.85 ? (1 - k) / 0.15 : Math.min(1, k / 0.1);
    ring.scale.set(1 + (g.kind === "tap" ? (k * 3) % 1 : 1 - press) * 0.9);
    ring.alpha = 1 - ((k * 3) % 1);
    pad.scale.set(0.85 + 0.15 * (1 - press));
    trail.clear();
    if (g.kind === "drag" && travel > 0) trail.moveTo(from.x - x, from.y - y).lineTo(0, 0).stroke({ width: 3, color: gold, alpha: 0.35 });
  });
  const kill = () => { if (!alive) return; alive = false; stop(); c.destroy({ children: true }); };
  if (opts.untilTouch !== false) stage.firstTouch.push(kill);
  return kill;
}

/** A feeling hovering over the thing that went hungry (a cracked drop), pulsing, then fading. */
export function feel(stage: Stage, at: P, mood: "sad" | "glad" | "no", arrow?: "up" | "down" | "left" | "right") {
  const c = new Container();
  c.position.set(at.x, at.y);
  const ring = new Graphics().circle(0, 0, 34).stroke({ width: 3, color: mood === "glad" ? stone.emerald : stone.ruby });
  const face = mood === "no" ? icon("hand", 26, stone.ruby, 2.4) : mood === "sad" ? gem("ruby", 10, "drop") : icon("spark", 24, gold);
  face.y = -52;
  c.addChild(ring, face);
  if (arrow) {
    const a = new Graphics();
    const dir = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[arrow];
    const [dx, dy] = dir as [number, number];
    const base = { x: dx * 46, y: dy * 46 };
    a.moveTo(base.x, base.y).lineTo(base.x + dx * 26, base.y + dy * 26).stroke({ width: 4, color: gold, cap: "round" });
    a.poly([base.x + dx * 36, base.y + dy * 36, base.x + dx * 22 - dy * 9, base.y + dy * 22 - dx * 9, base.x + dx * 22 + dy * 9, base.y + dy * 22 + dx * 9]).fill(gold);
    c.addChild(a);
  }
  stage.fx.addChild(c);
  let t = 0;
  const stop = stage.tick((dt) => {
    t += dt / 1000;
    ring.scale.set(1 + 0.12 * Math.sin(t * 6));
    face.y = -52 + Math.sin(t * 3) * 4;
    if (t > 4.5) c.alpha = Math.max(0, 1 - (t - 4.5) * 2);
    if (t > 5.2) { stop(); c.destroy({ children: true }); }
  });
}

/** Celebration: a fountain of jewels and a crown that rises and settles. */
export function celebrate(stage: Stage, at: P = { x: 200, y: 320 }) {
  const kinds = ["emerald", "sapphire", "amethyst", "ruby", "citrine"] as const;
  const parts: { g: Graphics; vx: number; vy: number; s: number }[] = [];
  for (let i = 0; i < 46; i++) {
    const g = gem(kinds[i % kinds.length]!, 5 + Math.random() * 6);
    g.position.set(at.x, at.y);
    stage.fx.addChild(g);
    const a = Math.random() * Math.PI * 2, v = 120 + Math.random() * 260;
    parts.push({ g, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 220, s: (Math.random() - 0.5) * 8 });
  }
  const crown = new Container();
  crown.addChild(glow(gold, 70, 0.6), icon("crown", 58, gold, 3));
  crown.position.set(at.x, at.y + 60);
  crown.alpha = 0;
  stage.fx.addChild(crown);
  let t = 0;
  const stop = stage.tick((dt) => {
    const s = dt / 1000;
    t += s;
    for (const p of parts) { p.vy += 520 * s; p.g.x += p.vx * s; p.g.y += p.vy * s; p.g.rotation += p.s * s; p.g.alpha = Math.max(0, 1 - t / 2.2); }
    crown.alpha = Math.min(1, t * 2);
    crown.y = at.y + 60 * Math.max(0, 1 - t * 1.6);
    crown.scale.set(1 + 0.04 * Math.sin(t * 4));
    if (t > 2.4) { for (const p of parts) p.g.destroy(); parts.length = 0; stop(); }
  });
  return crown;
}
export type { Icon };
