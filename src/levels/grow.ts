import { Container, Graphics, Text } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import type { Table } from "../models/base";
import { END, GOAL, PLOT_Y, SEED, clock, growWorld, plant, snapPlot, plotOf, plotX, plots, won } from "../models/grow";
import { gold, goldDeep, mix, pearl, stone } from "../style/palette";
import type { Level } from "./types";

const num = (n: number | string, size = 14, color = gold) => new Text({ text: String(n), style: { fontFamily: "Georgia, 'Times New Roman', serif", fontSize: size, fill: color, letterSpacing: 1 } });

export const grow: Level = {
  id: "grow",
  stone: "citrine",
  icon: "seed",
  mount(ctx) {
    const { stage } = ctx;
    let t: Table = growWorld();
    let busy = false;
    const L = stage.layer;
    // sky arc (the signal path) and the sun
    const sky = new Graphics().moveTo(70, 120).quadraticCurveTo(330, 60, 300, 370).stroke({ width: 1.5, color: gold, alpha: 0.25 });
    const sun = new Container();
    sun.addChild(glow(stone.citrine, 44, 0.6), icon("sun", 34, gold, 2.2));
    sun.position.set(70, 120);
    L.addChild(sky, sun);
    // the tree: a trunk and a crown of jewels that grows with the treasure
    const tree = new Container();
    tree.position.set(300, 430);
    const trunk = new Graphics().moveTo(0, 60).quadraticCurveTo(-6, 20, 0, -10).stroke({ width: 5, color: goldDeep });
    const crown = new Container();
    tree.addChild(trunk, crown);
    L.addChild(tree);
    // the measure: a slender column with the 👑 line
    const H = 300, base = 500, top = base - H, max = 95;
    const yOf = (v: number) => base - (Math.min(v, max) / max) * H;
    const col = new Graphics().roundRect(366, top, 12, H, 6).stroke({ width: 1, color: goldDeep });
    const fill = new Graphics();
    const line = new Graphics().moveTo(340, yOf(GOAL)).lineTo(390, yOf(GOAL)).stroke({ width: 2, color: gold, alpha: 0.9 });
    const cr = icon("crown", 18, gold);
    cr.position.set(350, yOf(GOAL) - 14);
    L.addChild(col, fill, line, cr);
    // timeline of ages: 25 … 65, plots for the seed
    const tl = new Graphics().moveTo(30, PLOT_Y + 34).lineTo(370, PLOT_Y + 34).stroke({ width: 1, color: goldDeep, alpha: 0.8 });
    L.addChild(tl);
    plots.forEach((age, i) => {
      const ring = new Graphics().circle(0, 0, 26).fill({ color: 0x000000, alpha: 0.35 }).stroke({ width: 1.5, color: goldDeep });
      ring.position.set(plotX(i), PLOT_Y);
      const n = num(age, 13, mix(gold, pearl, 0.3));
      n.anchor.set(0.5);
      n.position.set(plotX(i), PLOT_Y + 48);
      L.addChild(ring, n);
    });
    const endN = num(END, 13, gold);
    endN.anchor.set(0.5);
    endN.position.set(372, top - 18);
    L.addChild(endN);
    const ageN = num("", 30, pearl);
    ageN.anchor.set(0.5);
    ageN.position.set(70, 190);
    L.addChild(ageN);
    // the seed (2 jewels in a pod)
    const seed = new Container();
    seed.addChild(glow(stone.emerald, 34, 0.5), icon("seed", 26, mix(stone.emerald, 0xffffff, 0.3)));
    for (let k = 0; k < SEED; k++) { const g = gem("emerald", 7); g.position.set(-8 + k * 16, 22); seed.addChild(g); }
    L.addChild(seed);
    const pulse = new Container();
    pulse.addChild(glow(gold, 18, 0.9), gem("citrine", 6));
    pulse.visible = false;
    L.addChild(pulse);
    const drawTree = (v: number) => {
      crown.removeChildren().forEach((c) => c.destroy());
      const n = Math.min(60, Math.round(v));
      for (let k = 0; k < n; k++) {
        const a = k * 2.399, r = 6 + Math.sqrt(k) * 7.5;
        const g = gem((["emerald", "citrine", "sapphire", "ruby", "amethyst"] as const)[k % 5]!, 6);
        g.position.set(Math.cos(a) * r, -20 + Math.sin(a) * r * 0.8);
        crown.addChild(g);
      }
      fill.clear().roundRect(368, yOf(v), 8, base - yOf(v), 4).fill({ color: v >= GOAL ? stone.emerald : stone.citrine });
    };
    const sync = () => { const p = t.at("seed")!; seed.position.set(p.x, p.y); };
    sync();
    drawTree(SEED);
    stage.drags.push({
      at: () => seed.position,
      r: 36,
      move: (p) => { if (!busy) seed.position.set(p.x, p.y); },
      up: (p) => {
        if (busy) return;
        const i = snapPlot(p); // engine snap guides
        if (i !== undefined) plant(t, i); // committed to the World
        stage.tween(seed, t.at("seed")!, 220);
      },
    });
    ghost(stage, { kind: "drag", from: t.at("seed")!, to: { x: plotX(0), y: PLOT_Y } });
    const go = () => {
      if (busy) return;
      if (plotOf(t) === undefined) { feel(stage, t.at("seed")!, "sad", "up"); ghost(stage, { kind: "drag", from: t.at("seed")!, to: { x: plotX(0), y: PLOT_Y } }); return; }
      busy = true;
      ctx.action(undefined);
      const c = clock(t);
      const stop = stage.tick((dt) => {
        c.tick(Math.min(dt, 250));
        ageN.text = String(c.age);
        const f = c.flight();
        pulse.visible = !!f;
        if (f) pulse.position.set(f.x, f.y);
        drawTree(c.value);
        if (c.done) {
          stop();
          ageN.text = String(END);
          const facts = { plot: plotOf(t), years: c.years, value: Math.round(c.value * 10) / 10, deliveries: c.log.length };
          if (won(c.value)) ctx.win(facts);
          else {
            feel(stage, t.at("seed")!, "sad", "left");
            ctx.lose("earlier", facts);
            stage.wait(1800).then(() => {
              const keep = plotOf(t)!;
              t = growWorld();
              plant(t, keep);
              sync();
              drawTree(SEED);
              ageN.text = "";
              busy = false;
              ctx.action({ glyph: "play", run: go });
              ghost(stage, { kind: "drag", from: t.at("seed")!, to: { x: plotX(0), y: PLOT_Y } });
            });
          }
        }
      });
    };
    ctx.action({ glyph: "play", run: go });
    ctx.expose(
      { seed: () => seed.position, ...Object.fromEntries(plots.map((_, i) => [`plot-${i}`, () => ({ x: plotX(i), y: PLOT_Y })])) },
      () => ({ plot: plotOf(t), revision: Number(t.read().revision) }),
    );
  },
};
