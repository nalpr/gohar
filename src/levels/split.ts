import { Container, Graphics } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import { COL, JAR, N, count, goal, gems, hint, jars, pour, setDivider, splitWorld, won, advice, columnOf, type Jar } from "../models/split";
import type { Table } from "../models/base";
import { gold, goldDeep, mix, stone, type Stone } from "../style/palette";
import type { Level } from "./types";

const jarStone: Record<Jar, Stone> = { self: "emerald", home: "sapphire", joy: "amethyst" };
const jarIcon = { self: "crown", home: "home", joy: "spark" } as const;

export const split: Level = {
  id: "split",
  stone: "emerald",
  icon: "crown",
  mount(ctx) {
    const { stage } = ctx;
    let t: Table = splitWorld();
    let busy = false;
    const L = stage.layer;
    const glass = new Graphics();
    const lanes = new Graphics();
    const goals = new Container();
    const gemLayer = new Container();
    const handles = new Container();
    L.addChild(lanes, glass, goals, gemLayer, handles);
    // the source: a crescent of gold the income rains from
    const src = new Graphics().arc(200, 300, 250, Math.PI * 1.22, Math.PI * 1.78).stroke({ width: 2, color: goldDeep, alpha: 0.8 });
    L.addChildAt(src, 0);
    const sun = icon("sun", 26, gold);
    sun.position.set(200, 34);
    L.addChildAt(sun, 0);
    const sprites = gems.map((_, i) => {
      const g = gem(i % 4 === 0 ? "citrine" : i % 4 === 1 ? "ruby" : i % 4 === 2 ? "sapphire" : "emerald", 12);
      gemLayer.addChild(g);
      return g;
    });
    const place = () => gems.forEach((id, i) => { const p = t.at(id)!; sprites[i]!.position.set(p.x, p.y); sprites[i]!.alpha = 1; });
    // jars + goal sockets (the visual suggestion of "enough")
    const drawJars = (live?: { a: number; b: number }) => {
      const a = live?.a ?? t.at("div-a")!.x, b = live?.b ?? t.at("div-b")!.x;
      glass.clear();
      goals.removeChildren().forEach((c) => c.destroy({ children: true }));
      const spans: Record<Jar, [number, number]> = { self: [0, a], home: [a, b], joy: [b, 400] };
      for (const j of jars) {
        const [x0, x1] = spans[j];
        const c = stone[jarStone[j]];
        glass.roundRect(x0 + 5, JAR.top, x1 - x0 - 10, JAR.bottom - JAR.top, 10).fill({ color: c, alpha: 0.12 }).stroke({ width: 1.5, color: mix(c, 0xffffff, 0.3), alpha: 0.7 });
        const ic = icon(jarIcon[j], 22, mix(c, 0xffffff, 0.35));
        ic.position.set((x0 + x1) / 2, JAR.bottom + 22);
        goals.addChild(ic);
        for (let k = 0; k < goal[j]; k++) {
          const s = new Graphics().circle(0, 0, 5).stroke({ width: 1.2, color: mix(c, 0xffffff, 0.4), alpha: 0.8 });
          s.position.set((x0 + x1) / 2 + (k - (goal[j] - 1) / 2) * 12, JAR.top - 12);
          goals.addChild(s);
        }
      }
      // gentle suggestion: faint gold diamonds where the dividers could rest
      for (const c of [hint.a, hint.b]) {
        const d = new Graphics().poly([0, -5, 5, 0, 0, 5, -5, 0]).fill({ color: gold, alpha: 0.35 });
        d.position.set(c * COL, JAR.top - 30);
        goals.addChild(d);
      }
      lanes.clear();
      for (let i = 1; i < N; i++) lanes.moveTo(i * COL, 150).lineTo(i * COL, JAR.top - 40).stroke({ width: 1, color: gold, alpha: 0.06 });
    };
    const handle = (id: "div-a" | "div-b") => {
      const h = new Container();
      const bar = new Graphics().rect(-3, JAR.top - (JAR.top + JAR.bottom) / 2, 6, JAR.bottom - JAR.top).fill(gold);
      const knob = new Container();
      knob.addChild(glow(gold, 26, 0.5), gem("citrine", 13));
      knob.y = JAR.top - (JAR.top + JAR.bottom) / 2 - 24;
      h.addChild(bar, knob);
      handles.addChild(h);
      const sync = () => { const p = t.at(id)!; h.position.set(p.x, p.y); };
      sync();
      let live = 0;
      stage.drags.push({
        at: () => ({ x: h.x, y: JAR.top - 24 }),
        r: 34,
        down: () => { if (busy) return; live = h.x; },
        move: (p) => {
          if (busy) return;
          const other = t.at(id === "div-a" ? "div-b" : "div-a")!.x;
          live = Math.max(id === "div-a" ? COL : other + COL, Math.min(id === "div-a" ? other - COL : 400 - COL, p.x));
          h.x = live;
          drawJars(id === "div-a" ? { a: live, b: other } : { a: other, b: live });
        },
        up: () => {
          if (busy) return;
          setDivider(t, id, h.x); // engine commit (snapped to a jewel column)
          stage.tween(h, { x: t.at(id)!.x }, 160);
          drawJars();
        },
      });
      return sync;
    };
    const syncs = [handle("div-a"), handle("div-b")];
    place();
    drawJars();
    const tutorial = () => ghost(stage, { kind: "drag", from: { x: 8 * COL, y: JAR.top - 24 }, to: { x: 10 * COL, y: JAR.top - 24 } });
    tutorial();
    const reset = () => {
      const a = columnOf(t, "div-a"), b = columnOf(t, "div-b");
      t = splitWorld();
      setDivider(t, "div-b", b * COL);
      setDivider(t, "div-a", a * COL);
      setDivider(t, "div-b", b * COL);
      syncs.forEach((s) => s());
      place();
      drawJars();
      busy = false;
      ctx.action({ glyph: "play", run: go });
    };
    const go = () => {
      if (busy) return;
      busy = true;
      ctx.action(undefined);
      const trial = pour(t);
      let steps = 0, acc = 0;
      const stop = stage.tick((dt) => {
        acc += dt;
        while (acc >= 1000 / 60 && steps < 600) {
          acc -= 1000 / 60;
          trial.step();
          steps++;
        }
        for (const b of trial.sample.bodies) {
          const i = gems.indexOf(b.id);
          if (i >= 0) sprites[i]!.position.set(b.x, b.y);
        }
        if ((steps > 90 && trial.settled()) || steps >= 600) {
          stop();
          trial.publish(gems); // explicit checkpoint: the landed poses become the World
          trial.stop();
          place();
          const c = count(t); // engine fact: semantic query per jar
          if (won(c)) ctx.win(c);
          else {
            const j = advice(c)!;
            const a = t.at("div-a")!.x, b = t.at("div-b")!.x;
            const mid = j === "self" ? a / 2 : j === "home" ? (a + b) / 2 : (b + 400) / 2;
            feel(stage, { x: mid, y: JAR.top + 70 }, "sad", j === "self" ? "right" : j === "joy" ? "left" : undefined);
            ctx.lose(j, c);
            const fixA = j === "self" || (j === "home" && a > hint.a * COL);
            const from = fixA ? a : b, to = fixA ? hint.a * COL : hint.b * COL;
            stage.wait(1600).then(() => {
              reset();
              ghost(stage, { kind: "drag", from: { x: from, y: JAR.top - 24 }, to: { x: to, y: JAR.top - 24 } });
            });
          }
        }
      });
    };
    ctx.action({ glyph: "play", run: go });
    ctx.expose(
      { "div-a": () => ({ x: t.at("div-a")!.x, y: JAR.top - 24 }), "div-b": () => ({ x: t.at("div-b")!.x, y: JAR.top - 24 }), col: () => ({ x: COL, y: 0 }) },
      () => ({ cols: [columnOf(t, "div-a"), columnOf(t, "div-b")], count: count(t), revision: Number(t.read().revision) }),
    );
  },
};
