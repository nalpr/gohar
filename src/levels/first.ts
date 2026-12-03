import { Container, Graphics } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import type { Table } from "../models/base";
import { INCOME, at, cups, firstWorld, flow, leakP, metric, snapSlot, order, reviewer, slotP, won, advice, type Cup } from "../models/first";
import { gold, goldDeep, mix, stone, type Stone } from "../style/palette";
import type { Level } from "./types";

const look: Record<Cup, { s: Stone; i: "crown" | "home" | "spark" }> = { crown: { s: "emerald", i: "crown" }, home: { s: "sapphire", i: "home" }, joy: { s: "amethyst", i: "spark" } };

export const first: Level = {
  id: "first",
  stone: "sapphire",
  icon: "river",
  mount(ctx) {
    const { stage } = ctx;
    const t: Table = firstWorld();
    const rev = reviewer(t);
    let busy = false;
    const L = stage.layer;
    // the river: a final-beast path, sampled for drawing and for the jewels' journey
    const river = new Graphics();
    const len = metric.length;
    for (let pass = 0; pass < 2; pass++) {
      river.moveTo(at(0).x, at(0).y);
      for (let d = 4; d <= len; d += 4) { const p = at(d / len); river.lineTo(p.x, p.y); }
      river.stroke(pass === 0 ? { width: 22, color: stone.sapphire, alpha: 0.18 } : { width: 3, color: gold, alpha: 0.75 });
    }
    L.addChild(river);
    const src = new Container();
    src.addChild(glow(gold, 30, 0.6), icon("sun", 26, gold));
    src.position.set(at(0).x, at(0).y - 6);
    L.addChild(src);
    // empty sockets where cups can sit
    slotP.forEach((p) => { const q = at(p); L.addChild(Object.assign(new Graphics().circle(0, 0, 36).stroke({ width: 1.5, color: goldDeep, alpha: 0.7 }), { x: q.x, y: q.y })); });
    // the leak: fixed, outside your grant
    const leakAt = at(leakP);
    const leak = new Container();
    leak.addChild(glow(stone.ruby, 46, 0.35), icon("hole", 50, mix(stone.ruby, 0xffffff, 0.2), 2.2));
    leak.position.set(leakAt.x, leakAt.y);
    L.addChild(leak);
    stage.tick(() => { leak.rotation = Math.sin(performance.now() / 900) * 0.05; });
    const sprites: Record<string, Container> = { leak };
    const fills: Record<Cup, Graphics[]> = { crown: [], home: [], joy: [] };
    for (const id of ["crown", "home", "joy"] as const) {
      const c = new Container();
      const col = stone[look[id].s];
      const bowl = new Graphics().circle(0, 0, 30).fill({ color: mix(col, 0x000000, 0.6), alpha: 0.95 }).stroke({ width: 2, color: mix(col, 0xffffff, 0.35) });
      c.addChild(glow(col, 40, 0.3), bowl, icon(look[id].i, 22, mix(col, 0xffffff, 0.45)));
      for (let k = 0; k < cups[id]; k++) {
        const a = -Math.PI / 2 + ((k - (cups[id] - 1) / 2) * 0.42);
        const s = new Graphics().circle(0, 0, 4.5).stroke({ width: 1.2, color: mix(col, 0xffffff, 0.5) });
        s.position.set(Math.cos(a) * 42, Math.sin(a) * 42);
        c.addChild(s);
        fills[id].push(s);
      }
      L.addChild(c);
      sprites[id] = c;
    }
    const sync = (animate = false) => {
      for (const id of ["crown", "home", "joy", "leak"]) {
        const p = t.at(id)!;
        if (animate) stage.tween(sprites[id]!, { x: p.x, y: p.y }, 260);
        else sprites[id]!.position.set(p.x, p.y);
      }
    };
    sync();
    const ghostCup = new Graphics().circle(0, 0, 32).stroke({ width: 2, color: gold, alpha: 0.9 });
    ghostCup.visible = false;
    L.addChild(ghostCup);
    for (const id of ["crown", "home", "joy", "leak"] as const) {
      const sp = sprites[id]!;
      let preview: ReturnType<typeof rev.preview> | undefined;
      let latched: number | undefined;
      stage.drags.push({
        at: () => ({ x: sp.x, y: sp.y }),
        r: 38,
        down: () => { if (!busy) L.addChild(sp); },
        move: (p) => {
          if (busy) return;
          sp.position.set(p.x, p.y);
          latched = snapSlot(p, latched === undefined ? undefined : `slot-${latched}`);
          ghostCup.visible = latched !== undefined;
          if (latched !== undefined) ghostCup.position.copyFrom(at(slotP[latched]!));
        },
        up: (p) => {
          if (busy) return;
          ghostCup.visible = false;
          const slot = snapSlot(p, latched === undefined ? undefined : `slot-${latched}`);
          latched = undefined;
          if (slot === undefined) return sync(true);
          // reviewed authoring: preview a ticket for this exact swap, then confirm that ticket
          preview = rev.preview(id, slot);
          if ("refused" in preview) {
            feel(stage, t.at(id)!, "no"); // the engine said: not yours (authority)
            ctx.lose("theirs", { refused: preview.refused!.reason });
            state.refusal = preview.refused!.reason;
            return sync(true);
          }
          preview.confirm();
          sync(true);
        },
      });
    }
    const state: { refusal?: string } = {};
    ghost(stage, { kind: "drag", from: t.at("crown")!, to: at(slotP[0]!) });
    const go = () => {
      if (busy) return;
      busy = true;
      ctx.action(undefined);
      const got = flow(t); // who catches what, in the engine's river order
      const seq = order(t);
      const dest: string[] = [];
      for (const id of seq) for (let k = 0; k < got[id as Cup | "leak"]; k++) dest.push(id);
      const filled: Record<string, number> = { crown: 0, home: 0, joy: 0, leak: 0 };
      const runners = dest.map((id, i) => {
        const g = gem(i % 2 ? "citrine" : "pearl", 9);
        g.position.set(at(0).x, at(0).y);
        g.alpha = 0;
        L.addChild(g);
        return { g, id, d: -i * 70, done: false };
      });
      const stop = stage.tick((dt) => {
        let all = true;
        for (const r of runners) {
          if (r.done) continue;
          all = false;
          r.d += dt * 0.32;
          const stopAt = mustP(metric.closest(t.at(r.id)!)).distance;
          if (r.d < 0) continue;
          r.g.alpha = 1;
          const p = at(Math.min(r.d, stopAt) / len);
          r.g.position.set(p.x, p.y);
          if (r.d >= stopAt) {
            r.done = true;
            if (r.id === "leak") { stage.tween(r.g.scale, { x: 0, y: 0 }, 300); stage.tween(r.g, { rotation: 6 }, 300); }
            else {
              const s = fills[r.id as Cup][filled[r.id]!]!;
              const c = stone[look[r.id as Cup].s];
              s.clear().circle(0, 0, 5).fill(mix(c, 0xffffff, 0.3)).stroke({ width: 1.2, color: 0xffffff, alpha: 0.8 });
              r.g.visible = false;
            }
            filled[r.id]!++;
          }
        }
        if (all) {
          stop();
          if (won(got)) ctx.win({ order: seq, got });
          else {
            const a = advice(got)!;
            feel(stage, t.at(a)!, "sad");
            ctx.lose(a, { order: seq, got });
            stage.wait(1700).then(() => {
              runners.forEach((r) => r.g.destroy());
              for (const id of ["crown", "home", "joy"] as const) fills[id].forEach((s) => s.clear().circle(0, 0, 4.5).stroke({ width: 1.2, color: mix(stone[look[id].s], 0xffffff, 0.5) }));
              busy = false;
              ctx.action({ glyph: "play", run: go });
              // advice: the hungry cup belongs before the leak
              const free = [0, 1].map((i) => at(slotP[i]!)).find((q) => order(t).slice(0, 2).every((id) => id === a || Math.hypot(t.at(id)!.x - q.x, t.at(id)!.y - q.y) > 1)) ?? at(slotP[0]!);
              ghost(stage, { kind: "drag", from: t.at(a)!, to: free });
            });
          }
        }
      });
    };
    ctx.action({ glyph: "play", run: go });
    ctx.expose(
      { crown: () => sprites.crown!.position, home: () => sprites.home!.position, joy: () => sprites.joy!.position, leak: () => sprites.leak!.position, "slot-0": () => at(slotP[0]!), "slot-1": () => at(slotP[1]!), "slot-2": () => at(slotP[2]!) },
      () => ({ order: order(t), flow: flow(t), refusal: state.refusal, income: INCOME, revision: Number(t.read().revision) }),
    );
  },
};
function mustP<T>(v: T): Exclude<T, Error> {
  if (v instanceof Error) throw v;
  return v as Exclude<T, Error>;
}
