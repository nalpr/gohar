import { expect, test } from "bun:test";
import * as split from "./split";
import * as first from "./first";
import * as grow from "./grow";
import * as shield from "./shield";
import * as ask from "./ask";
import * as threads from "./threads";
import { crown, freshCrown, loadCrown, saveCrown, wonLevels } from "./progress";

test("SPLIT: physics pour, checkpoint, semantic count", () => {
  expect(split.won(split.pourToRest(split.splitWorld()))).toBe(false);
  const t = split.splitWorld();
  split.setDivider(t, "div-b", 10 * split.COL);
  const c = split.pourToRest(t);
  expect(c).toEqual({ self: 4, home: 6, joy: 2 });
  expect(split.won(c)).toBe(true);
});
test("FIRST: the leak is outside the grant; reviewed swap wins", () => {
  const t = first.firstWorld();
  const r = first.reviewer(t);
  const leak = r.preview("leak", 0);
  expect("refused" in leak && leak.refused?.reason).toBe("authority");
  const p = r.preview("crown", 0);
  if (!("confirm" in p) || !p.confirm) throw new Error("no ticket");
  expect(p.confirm()).toBeUndefined();
  expect(first.order(t)).toEqual(["crown", "home", "leak", "joy"]);
  expect(first.won(first.flow(t))).toBe(true);
});
test("GROW: years are signal deliveries; compounding is discrete feedback; frame-rate independent", () => {
  for (const [plot, ms, years, ok] of [[0, 16, 40, true], [0, 500, 40, true], [1, 250, 35, true], [2, 16, 30, false]] as const) {
    const t = grow.growWorld();
    grow.plant(t, plot);
    const c = grow.clock(t);
    for (let i = 0; i < 4000 && !c.done; i++) c.tick(ms);
    expect(c.years).toBe(years);
    expect(c.log.length).toBe(years);
    expect(grow.won(c.value)).toBe(ok);
  }
  expect(grow.snapPlot({ x: grow.plotX(3) + 20, y: grow.PLOT_Y - 30 })).toBe(3);
});
test("SHIELD: reusable vault parameter → repeated slot members", () => {
  const t = shield.shieldWorld();
  expect(shield.months(t)).toBe(2);
  shield.setMonths(t, 4);
  expect(shield.months(t)).toBe(4);
  expect(t.read().document.reusables?.instances[0]?.overrides).toEqual({ months: 4 });
  expect(shield.won(shield.outcome(2))).toBe(false);
  expect(shield.won(shield.outcome(4))).toBe(true);
  expect(shield.won(shield.outcome(6))).toBe(false);
});
test("ASK: their stone is refused; the haggle converges; greed fails an exact condition", () => {
  const t = ask.askWorld();
  const r = ask.reviewer(t);
  const theirs = r.preview("offer", 3);
  expect("refused" in theirs && theirs.refused?.reason).toBe("authority");
  expect(ask.haggle(5).value).toBe(5);
  expect(ask.haggle(10)).toMatchObject({ walked: false, value: 8 });
  expect(ask.haggle(12)).toMatchObject({ walked: true, unmet: ["they-stay"] });
});
test("THREADS: joints snap under impulse; spread keeps six", () => {
  expect(threads.cutToRest(threads.threadsWorld())).toMatchObject({ kept: 0, breaks: 9 });
  const t = threads.threadsWorld();
  threads.gems.slice(0, 3).forEach((g) => threads.hang(t, g, 80));
  threads.gems.slice(3, 6).forEach((g) => threads.hang(t, g, 320));
  threads.tidy(t);
  expect(threads.loads(t).map((s) => s.length)).toEqual([3, 3, 3]);
  const r = threads.cutToRest(t);
  expect(r.kept).toBe(6);
  expect(r.fell).toHaveLength(3);
});
test("progress is a World document", () => {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  const c = freshCrown();
  crown(c, 0);
  crown(c, 3);
  saveCrown(c, store);
  expect(wonLevels(loadCrown(store))).toEqual([0, 3]);
});
