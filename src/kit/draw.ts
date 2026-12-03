import { Container, Graphics } from "pixi.js";
import { gold, goldDeep, ink, mix, pearl, stone, type Stone } from "../style/palette";

/** A faceted jewel: crown, table and pavilion facets, a pearl glint. Pure Pixi geometry. */
export function gem(kind: Stone | number, r = 12, cut: "round" | "drop" = "round") {
  const c = typeof kind === "number" ? kind : stone[kind];
  const g = new Graphics();
  const light = mix(c, 0xffffff, 0.45), dark = mix(c, 0x000000, 0.45);
  if (cut === "drop") {
    g.poly([0, -r * 1.25, r * 0.9, r * 0.1, 0, r, -r * 0.9, r * 0.1]).fill(c);
    g.poly([0, -r * 1.25, r * 0.9, r * 0.1, 0, r * 0.2]).fill(light);
    g.poly([-r * 0.9, r * 0.1, 0, r * 0.2, 0, r]).fill(dark);
  } else {
    const pts: number[] = [];
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; pts.push(Math.cos(a) * r, Math.sin(a) * r); }
    g.poly(pts).fill(c);
    // facets
    for (let i = 0; i < 8; i++) {
      const a0 = (i / 8) * Math.PI * 2 + Math.PI / 8, a1 = ((i + 1) / 8) * Math.PI * 2 + Math.PI / 8;
      const tone = i < 3 ? light : i > 4 ? dark : c;
      g.poly([Math.cos(a0) * r, Math.sin(a0) * r, Math.cos(a1) * r, Math.sin(a1) * r, Math.cos(a1) * r * 0.55, Math.sin(a1) * r * 0.55, Math.cos(a0) * r * 0.55, Math.sin(a0) * r * 0.55]).fill({ color: tone, alpha: 0.75 });
    }
    const inner: number[] = [];
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; inner.push(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55); }
    g.poly(inner).fill(mix(c, 0xffffff, 0.2));
  }
  g.poly(cut === "drop" ? [0, -r * 1.25, r * 0.9, r * 0.1, 0, r, -r * 0.9, r * 0.1] : octagon(r)).stroke({ width: Math.max(1, r / 10), color: mix(c, 0xffffff, 0.6), alpha: 0.7 });
  g.circle(-r * 0.32, -r * 0.38, r * 0.16).fill({ color: pearl, alpha: 0.95 });
  return g;
}
const octagon = (r: number) => { const p: number[] = []; for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + Math.PI / 8; p.push(Math.cos(a) * r, Math.sin(a) * r); } return p; };

/** A soft halo behind something precious. */
export function glow(color: number, r: number, alpha = 0.35) {
  const g = new Graphics();
  for (let i = 6; i >= 1; i--) g.circle(0, 0, (r * i) / 6).fill({ color, alpha: (alpha / 6) * (7 - i) * 0.5 });
  return g;
}

/** Thin gold line icons — the only "words" in Gohar. */
export type Icon = "crown" | "home" | "spark" | "hole" | "seed" | "tree" | "sun" | "moon" | "star" | "shield" | "storm" | "shears" | "heart" | "hand" | "seal" | "door" | "scale" | "drop" | "river" | "heartbreak" | "lock";
export function icon(name: Icon, s = 22, color = gold, width = 2) {
  const g = new Graphics();
  const st = { width, color, cap: "round" as const, join: "round" as const };
  const k = s / 22;
  const P = (...p: number[]) => p.map((v) => v * k);
  switch (name) {
    case "crown":
      g.poly(P(-14, 8, -16, -8, -7, 0, 0, -12, 7, 0, 16, -8, 14, 8)).fill({ color, alpha: 0.18 }).stroke(st);
      g.moveTo(-14 * k, 12 * k).lineTo(14 * k, 12 * k).stroke(st);
      for (const x of [-16, 0, 16]) g.circle(x * k, (x === 0 ? -14 : -10) * k, 2 * k).fill(color);
      break;
    case "home":
      g.poly(P(-14, -2, 0, -14, 14, -2)).stroke(st);
      g.rect(-10 * k, -2 * k, 20 * k, 16 * k).fill({ color, alpha: 0.15 }).stroke(st);
      g.rect(-3 * k, 5 * k, 6 * k, 9 * k).stroke(st);
      break;
    case "spark":
      g.poly(P(0, -15, 3, -3, 15, 0, 3, 3, 0, 15, -3, 3, -15, 0, -3, -3)).fill({ color, alpha: 0.25 }).stroke(st);
      g.circle(11 * k, -11 * k, 2 * k).fill(color);
      break;
    case "hole":
      g.ellipse(0, 4 * k, 15 * k, 7 * k).fill({ color: 0x000000, alpha: 0.9 }).stroke(st);
      for (let i = 0; i < 3; i++) g.arc(0, 4 * k, (11 - i * 4) * k, Math.PI * 1.1, Math.PI * 1.9).stroke({ ...st, width: width * 0.6, alpha: 0.6 });
      break;
    case "seed":
      g.ellipse(0, 4 * k, 7 * k, 9 * k).fill({ color, alpha: 0.2 }).stroke(st);
      g.moveTo(0, -5 * k).quadraticCurveTo(2 * k, -12 * k, 8 * k, -14 * k).stroke(st);
      g.moveTo(0, -5 * k).quadraticCurveTo(-3 * k, -11 * k, -8 * k, -11 * k).stroke(st);
      break;
    case "tree":
      g.moveTo(0, 15 * k).lineTo(0, -2 * k).stroke(st);
      g.circle(0, -7 * k, 10 * k).fill({ color, alpha: 0.18 }).stroke(st);
      g.moveTo(0, 4 * k).lineTo(-6 * k, -2 * k).moveTo(0, 2 * k).lineTo(6 * k, -4 * k).stroke(st);
      break;
    case "sun":
      g.circle(0, 0, 7 * k).fill({ color, alpha: 0.3 }).stroke(st);
      for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; g.moveTo(Math.cos(a) * 11 * k, Math.sin(a) * 11 * k).lineTo(Math.cos(a) * 15 * k, Math.sin(a) * 15 * k).stroke(st); }
      break;
    case "moon":
      g.arc(0, 0, 13 * k, Math.PI * 0.35, Math.PI * 1.65).arc(6 * k, 0, 10 * k, Math.PI * 1.75, Math.PI * 0.25, true).fill({ color, alpha: 0.2 }).stroke(st);
      break;
    case "star": {
      const p: number[] = [];
      for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const r = i % 2 ? 6 : 14; p.push(Math.cos(a) * r * k, Math.sin(a) * r * k); }
      g.poly(p).fill({ color, alpha: 0.22 }).stroke(st);
      break;
    }
    case "shield":
      g.moveTo(0, -15 * k).lineTo(13 * k, -9 * k).quadraticCurveTo(13 * k, 9 * k, 0, 16 * k).quadraticCurveTo(-13 * k, 9 * k, -13 * k, -9 * k).closePath().fill({ color, alpha: 0.18 }).stroke(st);
      g.moveTo(0, -9 * k).lineTo(0, 10 * k).stroke({ ...st, alpha: 0.6 });
      break;
    case "storm":
      g.moveTo(-14 * k, 2 * k).quadraticCurveTo(-16 * k, -10 * k, -5 * k, -9 * k).quadraticCurveTo(0, -17 * k, 7 * k, -9 * k).quadraticCurveTo(17 * k, -9 * k, 14 * k, 2 * k).closePath().fill({ color, alpha: 0.18 }).stroke(st);
      g.poly(P(1, 2, -4, 10, 1, 10, -3, 18)).stroke(st);
      break;
    case "shears":
      g.circle(-8 * k, 9 * k, 5 * k).stroke(st).circle(8 * k, 9 * k, 5 * k).stroke(st);
      g.moveTo(-5 * k, 5 * k).lineTo(9 * k, -15 * k).moveTo(5 * k, 5 * k).lineTo(-9 * k, -15 * k).stroke(st);
      break;
    case "heart":
    case "heartbreak":
      g.moveTo(0, 14 * k).bezierCurveTo(-22 * k, 0, -10 * k, -18 * k, 0, -6 * k).bezierCurveTo(10 * k, -18 * k, 22 * k, 0, 0, 14 * k).fill({ color, alpha: 0.25 }).stroke(st);
      if (name === "heartbreak") g.poly(P(0, -6, -3, 0, 3, 4, -1, 12)).stroke({ ...st, color: 0x07060c, width: width * 1.4 });
      break;
    case "hand":
      g.roundRect(-8 * k, -2 * k, 16 * k, 16 * k, 5 * k).fill({ color, alpha: 0.2 }).stroke(st);
      for (const [x, h] of [[-6, 12], [-2, 16], [2, 15], [6, 11]] as const) g.moveTo(x * k, 0).lineTo(x * k, -h * k).stroke(st);
      break;
    case "seal":
      g.circle(0, 0, 13 * k).fill({ color: 0xb3123a, alpha: 0.9 }).stroke(st);
      g.poly(P(-6, 0, -2, 5, 7, -5)).stroke({ ...st, width: width * 1.3 });
      break;
    case "door":
      g.rect(-9 * k, -15 * k, 18 * k, 30 * k).stroke(st);
      g.poly(P(-9, -15, 4, -11, 4, 19, -9, 15)).fill({ color, alpha: 0.2 }).stroke(st);
      g.circle(1 * k, 2 * k, 1.5 * k).fill(color);
      break;
    case "scale":
      g.moveTo(0, -14 * k).lineTo(0, 14 * k).moveTo(-14 * k, -8 * k).lineTo(14 * k, -8 * k).moveTo(-8 * k, 14 * k).lineTo(8 * k, 14 * k).stroke(st);
      g.arc(-12 * k, 0, 6 * k, 0, Math.PI).stroke(st).arc(12 * k, 0, 6 * k, 0, Math.PI).stroke(st);
      break;
    case "drop":
      g.moveTo(0, -15 * k).quadraticCurveTo(12 * k, 4 * k, 0, 13 * k).quadraticCurveTo(-12 * k, 4 * k, 0, -15 * k).fill({ color, alpha: 0.25 }).stroke(st);
      break;
    case "river":
      g.moveTo(-14 * k, -12 * k).bezierCurveTo(14 * k, -10 * k, -14 * k, 10 * k, 14 * k, 12 * k).stroke(st);
      break;
    case "lock":
      g.roundRect(-10 * k, -2 * k, 20 * k, 15 * k, 3 * k).fill({ color, alpha: 0.2 }).stroke(st);
      g.arc(0, -2 * k, 7 * k, Math.PI, 0).stroke(st);
      break;
  }
  return g;
}

/** A tarot-card frame: double gold rule with diamond corners. */
export function frame(w: number, h: number, color = goldDeep) {
  const g = new Graphics();
  g.roundRect(0, 0, w, h, 14).stroke({ width: 1.5, color, alpha: 0.9 });
  g.roundRect(6, 6, w - 12, h - 12, 10).stroke({ width: 0.75, color, alpha: 0.5 });
  for (const [x, y] of [[0, 0], [w, 0], [0, h], [w, h]] as const) g.poly([x, y - 6, x + 6, y, x, y + 6, x - 6, y]).fill(color);
  return g;
}

/** Number shown as pips of light (1–12), or a big numeral when it truly matters. */
export function pips(n: number, color = gold, r = 3, gap = 9) {
  const c = new Container();
  for (let i = 0; i < n; i++) { const d = new Graphics().circle(0, 0, r).fill(color); d.x = (i - (n - 1) / 2) * gap; c.addChild(d); }
  return c;
}
export { ink };
