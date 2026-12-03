import { Container, Graphics } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import type { Table } from "../models/base";
import { ABYSS_Y, HOOK_Y, KEEP, cut, gems, hang, hooks, loads, target, threadsWorld, tidy, won } from "../models/threads";
import { signalPoint } from "../engine";
import { gold, goldDeep, ink, mix, pearl, stone } from "../style/palette";
import type { Level } from "./types";

const hookIcon = ["moon", "sun", "star"] as const;
const kinds = ["emerald", "sapphire", "amethyst", "ruby", "citrine"] as const;

export const threads: Level = {
  id: "threads",
  stone: "amethyst",
  icon: "star",
  mount(ctx) {
    const { stage } = ctx;
    let t: Table = threadsWorld();
    let busy = false;
    const L = stage.layer;
    // the abyss
    const abyss = new Graphics();
    for (let i = 0; i < 10; i++) abyss.rect(0, ABYSS_Y + i * 18, 400, 18).fill({ color: ink, alpha: 0.12 + i * 0.07 });
    abyss.moveTo(10, ABYSS_Y).lineTo(390, ABYSS_Y).stroke({ width: 1, color: stone.ruby, alpha: 0.4 });
    L.addChild(abyss);
    const heart = new Container();
    heart.addChild(icon("heart", 30, mix(stone.ruby, 0xffffff, 0.2), 2));
    heart.position.set(200, 640);
    L.addChild(heart);
    const lines = new Graphics();
    L.addChild(lines);
    hooks.forEach((h, i) => {
      const c = new Container();
      c.addChild(glow(gold, 34, 0.45), icon(hookIcon[i]!, 30, gold, 2.2));
      c.position.set(h.x, HOOK_Y - 6);
      L.addChild(c);
    });
    const counts = new Container();
    L.addChild(counts);
    const sprites = gems.map((_, k) => { const g = gem(kinds[k % 5]!, 11, "drop"); L.addChild(g); return g; });
    const pulse = new Container();
    pulse.addChild(glow(stone.ruby, 16, 0.9));
    pulse.visible = false;
    L.addChild(pulse);
    const broken = new Set<string>();
    const draw = () => {
      lines.clear();
      const l = loads(t);
      l.forEach((strand, h) => strand.forEach((g) => {
        if (broken.has(g)) return;
        if (busy && sprites[gems.indexOf(g)]!.y > ABYSS_Y - 20) return; // a fallen jewel has no thread
        const sp = sprites[gems.indexOf(g)]!;
        lines.moveTo(hooks[h]!.x, HOOK_Y).lineTo(sp.x, sp.y - 12).stroke({ width: 1, color: pearl, alpha: 0.55 });
      }));
      counts.removeChildren().forEach((c) => c.destroy());
      // load pips under each source: more than a third glows ruby (the suggestion)
      l.forEach((strand, h) => strand.forEach((_, k) => {
        counts.addChild(Object.assign(new Graphics().circle(0, 0, 2.5).fill(strand.length > 3 ? stone.ruby : stone.emerald), { x: hooks[h]!.x - 24 + k * 6, y: HOOK_Y - 36 }));
      }));
    };
    const place = () => { gems.forEach((g, k) => { const p = t.at(g)!; sprites[k]!.position.set(p.x, p.y); sprites[k]!.alpha = 1; }); draw(); };
    place();
    gems.forEach((g, k) => {
      const sp = sprites[k]!;
      stage.drags.push({
        at: () => sp.position,
        r: 22,
        move: (p) => { if (busy) return; sp.position.set(p.x, p.y); draw(); },
        up: (p) => {
          if (busy) return;
          hang(t, g, p.x); // committed: re-hung under the nearest source
          tidy(t);
          gems.forEach((id, j) => stage.tween(sprites[j]!, t.at(id)!, 200));
          stage.wait(210).then(draw);
        },
      });
    });
    const tut = () => { const l = loads(t); const from = l[target(l)]!.at(-1)!; ghost(stage, { kind: "drag", from: t.at(from)!, to: { x: hooks[target(l) === 0 ? 2 : 0]!.x, y: 220 } }); };
    tut();
    const go = () => {
      if (busy) return;
      busy = true;
      ctx.action(undefined);
      const c = cut(t);
      const shears = icon("shears", 34, gold, 2.4);
      shears.position.set(200, 20);
      L.addChild(shears);
      stage.tween(shears, { x: hooks[c.victim]!.x, y: HOOK_Y + 30 }, 320);
      let acc = 0;
      const stop = stage.tick((dt) => {
        acc += dt;
        while (acc >= 1000 / 60 && c.ticks < 200) {
          acc -= 1000 / 60;
          const s = c.step();
          void s;
          for (const e of c.trial.events) if (e.kind === "break") broken.add(e.joint.replace("thread-", ""));
        }
        for (const b of c.trial.sample.bodies) { const k = gems.indexOf(b.id); if (k >= 0) sprites[k]!.position.set(b.x, b.y); }
        const f = c.net.inFlight()[0];
        pulse.visible = !!f;
        if (f) { const q = signalPoint(f, c.trial.sample.elapsedMs); if (q) pulse.position.set(q.x, q.y); }
        draw();
        if (c.ticks >= 200) {
          stop();
          const res = c.finish(); // checkpoint, then semantic query + saved selection
          shears.destroy();
          gems.forEach((g, k) => { const p = t.at(g)!; sprites[k]!.position.set(p.x, p.y); if (p.y > ABYSS_Y) sprites[k]!.alpha = 0.25; });
          const facts = { ...res, victim: hooks[c.victim]!.id, breaks: c.trial.events.filter((e) => e.kind === "break").length, signals: c.delivered.length };
          if (won(res.kept)) ctx.win(facts);
          else {
            feel(stage, { x: hooks[c.victim]!.x, y: HOOK_Y + 40 }, "sad");
            ctx.lose("spread", facts);
            stage.wait(1800).then(() => {
              const before = loads(t);
              void before;
              t = threadsWorld();
              broken.clear();
              place();
              busy = false;
              ctx.action({ glyph: "cut", run: go });
              tut();
            });
          }
        }
      });
    };
    ctx.action({ glyph: "cut", run: go });
    ctx.expose(
      { ...Object.fromEntries(gems.map((g, k) => [g, () => sprites[k]!.position])), ...Object.fromEntries(hooks.map((h) => [h.id, () => ({ x: h.x, y: 220 })])) },
      () => ({ loads: loads(t).map((s) => s.length), keep: KEEP, revision: Number(t.read().revision) }),
    );
    void goldDeep;
  },
};
