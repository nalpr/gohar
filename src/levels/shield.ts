import { Container, Graphics } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import { CALM, STORM, VAULT, months, outcome, setMonths, shieldWorld, slotPoints, story, won, advice } from "../models/shield";
import { gold, goldDeep, ink, mix, pearl, stone } from "../style/palette";
import type { Level } from "./types";

export const shield: Level = {
  id: "shield",
  stone: "sapphire",
  icon: "shield",
  mount(ctx) {
    const { stage } = ctx;
    const t = shieldWorld();
    let busy = false;
    const L = stage.layer;
    // calendar: six calm moons then four storm clouds
    const cal = new Container();
    for (let m = 0; m < CALM + STORM; m++) {
      const ic = m < CALM ? icon("moon", 18, mix(gold, pearl, 0.3)) : icon("storm", 20, mix(stone.amethyst, 0xffffff, 0.3));
      ic.position.set(38 + m * 36, 70);
      cal.addChild(ic);
    }
    const marker = new Graphics().circle(0, 0, 16).stroke({ width: 2, color: gold });
    marker.visible = false;
    cal.addChild(marker);
    L.addChild(cal);
    const night = new Graphics().rect(-10, -10, 420, 720).fill({ color: ink, alpha: 1 });
    night.alpha = 0;
    // the vault: a reusable construction; its slots are the engine's repeated members
    const vault = new Container();
    const slotsG = new Container();
    vault.addChild(slotsG);
    L.addChild(vault);
    const base = new Container();
    base.addChild(glow(stone.sapphire, 60, 0.35), icon("shield", 44, mix(stone.sapphire, 0xffffff, 0.35), 2.4));
    base.position.set(VAULT.x, VAULT.y + 34);
    L.addChild(base);
    // life (needs) and joy
    const life = new Container();
    life.addChild(glow(stone.ruby, 40, 0.4), icon("heart", 36, mix(stone.ruby, 0xffffff, 0.3), 2.2));
    life.position.set(300, 470);
    const joy = new Container();
    joy.addChild(icon("spark", 26, mix(stone.amethyst, 0xffffff, 0.35)));
    joy.position.set(300, 620);
    const joyBowl = new Graphics().ellipse(300, 640, 64, 16).stroke({ width: 1.5, color: stone.amethyst, alpha: 0.8 });
    L.addChild(life, joyBowl, joy);
    // ▲ ▼ for the vault's `months` parameter
    const chevron = (dir: 1 | -1) => {
      const g = new Container();
      g.addChild(new Graphics().circle(0, 0, 22).fill({ color: 0x000000, alpha: 0.4 }).stroke({ width: 1.5, color: gold }));
      g.addChild(new Graphics().poly(dir > 0 ? [-9, 5, 0, -7, 9, 5] : [-9, -5, 0, 7, 9, -5]).fill(gold));
      g.position.set(VAULT.x + 82, dir > 0 ? 470 : 560);
      L.addChild(g);
      stage.taps.push({ at: () => g.position, r: 34, tap: () => { if (busy) return; setMonths(t, months(t) + dir); draw(); } });
      return g;
    };
    chevron(1);
    chevron(-1);
    let sockets: Graphics[] = [];
    const draw = () => {
      slotsG.removeChildren().forEach((c) => c.destroy());
      sockets = slotPoints(t).map((p) => {
        const s = new Graphics().roundRect(-26, -18, 52, 36, 9).fill({ color: mix(stone.sapphire, 0x000000, 0.7), alpha: 0.9 }).stroke({ width: 1.5, color: mix(stone.sapphire, 0xffffff, 0.3) });
        s.position.set(p.x, p.y);
        slotsG.addChild(s);
        return s;
      });
    };
    draw();
    const vaultGems: Container[] = [];
    const joyGems: Container[] = [];
    L.addChild(night);
    night.alpha = 0;
    ghost(stage, { kind: "tap", at: { x: VAULT.x + 82, y: 470 } });
    const go = () => {
      if (busy) return;
      busy = true;
      ctx.action(undefined);
      const size = months(t); // engine fact: slots the reusable construction materialized
      const s = story(size);
      const pts = slotPoints(t);
      let m = 0;
      marker.visible = true;
      const stepMoon = async () => {
        if (m >= s.length) return finish();
        const moon = s[m]!;
        marker.position.set(38 + m * 36, 70);
        if (!moon.storm) {
          const g = gem("citrine", 11);
          g.position.set(38 + m * 36, 90);
          L.addChild(g);
          if (vaultGems.length < size) {
            const p = pts[vaultGems.length]!;
            vaultGems.push(g);
            await stage.tween(g, { x: p.x, y: p.y }, 380);
          } else {
            joyGems.push(g);
            await stage.tween(g, { x: 260 + joyGems.length * 18, y: 640 }, 380);
          }
        } else {
          stage.tween(night, { alpha: 0.35 }, 300);
          const g = vaultGems.pop();
          if (g) await stage.tween(g, { x: life.x, y: life.y, alpha: 0.2 }, 380);
          else {
            const hurt = icon("heartbreak", 36, stone.ruby, 2.2);
            hurt.position.copyFrom(life.position);
            L.addChild(hurt);
            await stage.tween(life, { alpha: 0.25 }, 380);
          }
        }
        m++;
        stage.wait(120).then(stepMoon);
      };
      const finish = () => {
        stage.tween(night, { alpha: 0 }, 400);
        const o = outcome(size);
        const facts = { months: size, ...o };
        if (won(o)) ctx.win(facts);
        else {
          const a = advice(o)!;
          feel(stage, a === "bigger" ? { x: VAULT.x, y: VAULT.y - 40 } : joy.position, "sad", a === "bigger" ? "up" : undefined);
          ctx.lose(a, facts);
          stage.wait(1800).then(() => {
            [...vaultGems.splice(0), ...joyGems.splice(0)].forEach((g) => g.destroy());
            life.alpha = 1;
            busy = false;
            marker.visible = false;
            ctx.action({ glyph: "play", run: go });
            ghost(stage, { kind: "tap", at: { x: VAULT.x + 82, y: a === "bigger" ? 470 : 560 } });
          });
        }
      };
      stepMoon();
    };
    ctx.action({ glyph: "play", run: go });
    ctx.expose({ up: () => ({ x: VAULT.x + 82, y: 470 }), down: () => ({ x: VAULT.x + 82, y: 560 }) }, () => ({ months: months(t), overrides: t.read().document.reusables?.instances[0]?.overrides, revision: Number(t.read().revision) }));
    void goldDeep;
  },
};
