import { Application, Container, Graphics, type Ticker } from "pixi.js";
import { STAGE } from "../models/base";
import { gold, ink, mix, pearl, stone, velvet } from "../style/palette";
import { glow } from "./draw";

export type P = { x: number; y: number };
export type Draggable = {
  at: () => P;
  r?: number;
  down?: (p: P) => void;
  move: (p: P) => void;
  up: (p: P) => void;
};
export type Tappable = { at: () => P; r?: number; tap: () => void };

const CHROME = 56;
/** Finger-sized: never less than 30 stage units (~60px across on a phone). */
const MIN_HIT = 30;

/**
 * The jewel box: one Pixi app, a 400×700 table fitted below the chrome, pointer routing to
 * finger-sized draggables/tappables, and tiny tweens. Levels only draw into `layer`.
 */
export class Stage {
  app!: Application;
  root = new Container();
  back = new Container();
  layer = new Container();
  fx = new Container();
  scale = 1;
  ox = 0;
  oy = CHROME;
  drags: Draggable[] = [];
  taps: Tappable[] = [];
  firstTouch: (() => void)[] = [];
  private active?: { d: Draggable; moved: boolean };
  private stars: { g: Graphics; t: number }[] = [];
  onFit?: () => void;

  async init(mount: HTMLElement) {
    this.app = new Application();
    await this.app.init({ background: ink, resizeTo: window, antialias: true, autoDensity: true, resolution: Math.min(2, window.devicePixelRatio || 1), preference: "webgl" });
    mount.appendChild(this.app.canvas);
    this.app.stage.addChild(this.back, this.root);
    this.root.addChild(this.layer, this.fx);
    this.backdrop();
    window.addEventListener("resize", () => this.fit());
    this.fit();
    const c = this.app.canvas;
    c.style.touchAction = "none";
    c.addEventListener("pointerdown", (e) => this.down(e));
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e));
    this.app.ticker.add((t) => this.twinkle(t));
  }
  fit() {
    const top = document.querySelector(".chrome")?.getBoundingClientRect().bottom ?? CHROME;
    const bottom = document.getElementById("safe-bottom")?.getBoundingClientRect().height ?? 0;
    const w = window.innerWidth, h = window.innerHeight - top - bottom;
    let s = Math.min(w / STAGE.w, h / STAGE.h);
    // no room beside the table (phones): keep a band below it for the action jewel
    const side = w - STAGE.w * s >= 200;
    if (!side) s = Math.min(w / STAGE.w, (h - 92) / STAGE.h);
    this.scale = s;
    this.ox = (w - STAGE.w * s) / 2;
    this.oy = top + (side ? (h - STAGE.h * s) / 2 : Math.max(0, (h - 92 - STAGE.h * s) / 2));
    this.root.scale.set(this.scale);
    this.root.position.set(this.ox, this.oy);
    this.onFit?.();
  }
  toStage(cx: number, cy: number): P {
    return { x: (cx - this.ox) / this.scale, y: (cy - this.oy) / this.scale };
  }
  toScreen(x: number, y: number): P {
    return { x: this.ox + x * this.scale, y: this.oy + y * this.scale };
  }
  clear() {
    this.layer.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.fx.removeChildren().forEach((c) => c.destroy({ children: true }));
    this.drags = [];
    this.taps = [];
    this.firstTouch = [];
    this.active = undefined;
    for (const f of this.ticks) this.app.ticker.remove(f);
    this.ticks = [];
  }
  private ticks: ((t: Ticker) => void)[] = [];
  tick(f: (dt: number, t: Ticker) => void) {
    const fn = (t: Ticker) => f(t.deltaMS, t);
    this.ticks.push(fn);
    this.app.ticker.add(fn);
    return () => { this.app.ticker.remove(fn); this.ticks = this.ticks.filter((x) => x !== fn); };
  }
  tween(o: object, to: Record<string, number>, ms = 400, ease = (k: number) => 1 - (1 - k) ** 3) {
    const from = Object.fromEntries(Object.keys(to).map((k) => [k, (o as Record<string, number>)[k]]));
    let t = 0;
    return new Promise<void>((done) => {
      const stop = this.tick((dt) => {
        t = Math.min(1, t + dt / ms);
        for (const k of Object.keys(to)) (o as Record<string, number>)[k] = from[k]! + ((to as Record<string, number>)[k]! - from[k]!) * ease(t);
        if (t >= 1) { stop(); done(); }
      });
    });
  }
  wait(ms: number) {
    return new Promise<void>((r) => { let t = 0; const stop = this.tick((dt) => { t += dt; if (t >= ms) { stop(); r(); } }); });
  }
  private hit<T extends { at: () => P; r?: number }>(list: T[], p: P) {
    let best: T | undefined, bd = Infinity;
    for (const d of list) {
      const q = d.at();
      const dist = Math.hypot(q.x - p.x, q.y - p.y);
      if (dist <= Math.max(MIN_HIT, d.r ?? 0) && dist < bd) { best = d; bd = dist; }
    }
    return best;
  }
  private down(e: PointerEvent) {
    this.firstTouch.splice(0).forEach((f) => f());
    const p = this.toStage(e.clientX, e.clientY);
    const d = this.hit(this.drags, p);
    if (d) { this.active = { d, moved: false }; d.down?.(p); return; }
    const t = this.hit(this.taps, p);
    t?.tap();
  }
  private move(e: PointerEvent) {
    if (!this.active) return;
    this.active.moved = true;
    this.active.d.move(this.toStage(e.clientX, e.clientY));
  }
  private up(e: PointerEvent) {
    const a = this.active;
    this.active = undefined;
    if (a) a.d.up(this.toStage(e.clientX, e.clientY));
  }
  /** Near-black velvet, a slow nebula and twinkling dust. */
  private backdrop() {
    const g = new Graphics();
    this.back.addChild(g);
    const draw = () => {
      g.clear();
      const W = window.innerWidth, H = window.innerHeight;
      g.rect(0, 0, W, H).fill(ink);
      for (const [x, y, r, c, a] of [[0.2, 0.25, 0.55, stone.amethyst, 0.1], [0.85, 0.7, 0.6, stone.emerald, 0.07], [0.5, 1.05, 0.5, stone.sapphire, 0.09], [0.9, 0.05, 0.35, stone.ruby, 0.06]] as const) {
        const hl = glow(c, Math.max(W, H) * r, a);
        hl.position.set(W * x, H * y);
        g.addChild(hl);
      }
    };
    draw();
    window.addEventListener("resize", () => { g.removeChildren().forEach((c) => c.destroy()); draw(); });
    for (let i = 0; i < 70; i++) {
      const s = new Graphics().circle(0, 0, Math.random() < 0.15 ? 1.4 : 0.8).fill(i % 5 ? pearl : gold);
      s.position.set(Math.random() * window.innerWidth, Math.random() * window.innerHeight);
      this.back.addChild(s);
      this.stars.push({ g: s, t: Math.random() * 6 });
    }
    const vel = new Graphics();
    this.root.addChildAt(vel, 0);
    vel.roundRect(-6, -6, STAGE.w + 12, STAGE.h + 12, 22).fill({ color: velvet, alpha: 0.55 });
    vel.roundRect(-6, -6, STAGE.w + 12, STAGE.h + 12, 22).stroke({ width: 1, color: mix(gold, ink, 0.5), alpha: 0.6 });
  }
  private twinkle(t: Ticker) {
    for (const s of this.stars) { s.t += t.deltaMS / 1000; s.g.alpha = 0.25 + 0.6 * (0.5 + 0.5 * Math.sin(s.t * 1.3)); }
  }
}
