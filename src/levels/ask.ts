import { Container, Graphics } from "pixi.js";
import { feel, ghost } from "../kit/coach";
import { gem, glow, icon } from "../kit/draw";
import { CEILING, COL_X, MAX, OFFER, WORTH, askOf, askWorld, haggle, reviewer, vOf, won, advice, yOf } from "../models/ask";
import { gold, goldDeep, mix, pearl, stone } from "../style/palette";
import type { Level } from "./types";

export const ask: Level = {
  id: "ask",
  stone: "ruby",
  icon: "scale",
  mount(ctx) {
    const { stage } = ctx;
    const t = askWorld();
    const rev = reviewer(t);
    let busy = false;
    let pending: ReturnType<typeof rev.preview> | undefined;
    const L = stage.layer;
    // two columns of light: yours (left) and theirs (right); 1…12 as pips
    for (const x of [COL_X.ask, COL_X.offer]) {
      L.addChild(new Graphics().moveTo(x, yOf(MAX) - 20).lineTo(x, yOf(1) + 20).stroke({ width: 1, color: goldDeep, alpha: 0.6 }));
      for (let v = 1; v <= MAX; v++) L.addChild(Object.assign(new Graphics().circle(0, 0, v === WORTH ? 3 : 2).fill({ color: gold, alpha: 0.5 }), { x, y: yOf(v) }));
    }
    // your worth: a golden line with your crown
    const worth = new Graphics();
    for (let x = 40; x < 360; x += 14) worth.moveTo(x, yOf(WORTH)).lineTo(x + 7, yOf(WORTH)).stroke({ width: 2, color: gold, alpha: 0.85 });
    const wc = icon("crown", 20, gold);
    wc.position.set(30, yOf(WORTH));
    L.addChild(worth, wc);
    // the door above their ceiling
    const door = new Container();
    door.addChild(glow(stone.ruby, 30, 0.3), icon("door", 30, mix(stone.ruby, 0xffffff, 0.3), 2));
    door.position.set(COL_X.offer, yOf(MAX) - 4);
    const ceil = new Graphics();
    for (let x = 60; x < 340; x += 10) ceil.moveTo(x, (yOf(CEILING) + yOf(MAX)) / 2).lineTo(x + 4, (yOf(CEILING) + yOf(MAX)) / 2).stroke({ width: 1, color: stone.ruby, alpha: 0.5 });
    L.addChild(ceil, door);
    // the meeting stone (middle) — shows the reviewed preview, then the confirmed deal
    const meet = new Container();
    meet.addChild(glow(pearl, 22, 0.5), gem("pearl", 13));
    meet.position.set(200, yOf(OFFER));
    meet.alpha = 0.35;
    L.addChild(meet);
    const beam = new Graphics();
    L.addChild(beam);
    const stoneOf = (id: "ask" | "offer") => {
      const c = new Container();
      c.addChild(glow(id === "ask" ? stone.emerald : stone.ruby, 30, 0.5), gem(id === "ask" ? "emerald" : "ruby", 18));
      L.addChild(c);
      return c;
    };
    const mine = stoneOf("ask"), theirs = stoneOf("offer");
    const sync = () => { mine.position.set(t.at("ask")!.x, t.at("ask")!.y); theirs.position.set(t.at("offer")!.x, t.at("offer")!.y); };
    sync();
    const drawBeam = (a: number, b: number) => beam.clear().moveTo(COL_X.ask, a).lineTo(COL_X.offer, b).stroke({ width: 1.5, color: gold, alpha: 0.35 });
    drawBeam(mine.y, theirs.y);
    const showPreview = (v: number) => {
      pending?.ticket && "cancel" in pending && pending.cancel();
      pending = rev.preview("ask", v);
      if ("would" in pending && pending.would) {
        meet.alpha = 0.45;
        meet.y = pending.would.walked ? yOf(1) + 30 : yOf(pending.would.value);
        door.alpha = pending.would.walked ? 1 : 0.6;
      }
    };
    for (const id of ["ask", "offer"] as const) {
      const sp = id === "ask" ? mine : theirs;
      stage.drags.push({
        at: () => sp.position,
        r: 36,
        move: (p) => {
          if (busy) return;
          sp.y = Math.max(yOf(MAX), Math.min(yOf(1), p.y));
          drawBeam(mine.y, theirs.y);
          if (id === "ask") showPreview(vOf(sp.y));
        },
        up: (p) => {
          if (busy) return;
          if (id === "offer") {
            const r = rev.preview("offer", vOf(p.y));
            if ("refused" in r) { feel(stage, t.at("offer")!, "no"); ctx.lose("theirs", { refused: r.refused!.reason }); refusal = r.refused!.reason; }
            stage.tween(sp, { y: t.at("offer")!.y }, 220);
            return;
          }
          showPreview(vOf(sp.y));
          stage.tween(sp, { y: yOf(vOf(sp.y)) }, 160);
        },
      });
    }
    let refusal: string | undefined;
    ghost(stage, { kind: "drag", from: t.at("ask")!, to: { x: COL_X.ask, y: yOf(10) } });
    const go = async () => {
      if (busy) return;
      busy = true;
      ctx.action(undefined);
      if (!pending || !("confirm" in pending)) showPreview(vOf(mine.y));
      if (pending && "confirm" in pending && pending.confirm) pending.confirm(); // publish exactly the reviewed ticket
      pending = undefined;
      sync();
      const v = askOf(t); // engine fact: committed ask
      const h = haggle(v);
      meet.alpha = 0;
      // animate the convergence rounds the engine produced
      for (const r of h.rounds.slice(0, 8)) {
        await Promise.all([stage.tween(mine, { y: yOf(r.mine) }, 200), stage.tween(theirs, { y: yOf(r.theirs) }, 200)]);
        drawBeam(mine.y, theirs.y);
      }
      if (h.walked) {
        await stage.tween(theirs, { alpha: 0, y: door.y }, 400);
        door.alpha = 1;
      } else {
        meet.y = yOf(h.value);
        await stage.tween(meet, { alpha: 1 }, 300);
      }
      const facts = { ask: v, deal: h.value, walked: h.walked, unmet: h.unmet, rounds: h.rounds.length };
      if (won(h)) ctx.win(facts);
      else {
        const a = advice(h)!;
        feel(stage, { x: COL_X.ask, y: yOf(v) }, "sad", a === "higher" ? "up" : "down");
        ctx.lose(a, facts);
        await stage.wait(1800);
        theirs.alpha = 1;
        sync();
        meet.alpha = 0.35;
        meet.y = yOf(OFFER);
        drawBeam(mine.y, theirs.y);
        busy = false;
        ctx.action({ glyph: "seal", run: go });
        ghost(stage, { kind: "drag", from: t.at("ask")!, to: { x: COL_X.ask, y: yOf(10) } });
      }
    };
    ctx.action({ glyph: "seal", run: go });
    ctx.expose(
      { ask: () => mine.position, offer: () => theirs.position, ...Object.fromEntries(Array.from({ length: MAX }, (_, i) => [`v-${i + 1}`, () => ({ x: COL_X.ask, y: yOf(i + 1) })])) },
      () => ({ ask: askOf(t), refusal, revision: Number(t.read().revision) }),
    );
  },
};
