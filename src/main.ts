import { Container, Graphics } from "pixi.js";
import { celebrate, ghost } from "./kit/coach";
import { frame, gem, glow, icon } from "./kit/draw";
import { Stage, type P } from "./kit/stage";
import { crown, loadCrown, saveCrown, wonLevels } from "./models/progress";
import { levels } from "./levels";
import type { Action } from "./levels/types";
import { gold, goldDeep, hex, mix, stone } from "./style/palette";

/**
 * Gohar — a jewel box of six wordless lessons about owning your money. One Stage, one level at a
 * time, progress as a World document. window.__gohar exposes read-only facts for the proof.
 */
const svg = {
  home: `<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>`,
  again: `<svg viewBox="0 0 24 24"><path d="M4 12a8 8 0 1 0 3-6.2"/><path d="M4 4v5h5"/></svg>`,
  play: `<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>`,
  seal: `<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10" fill="none" stroke-width="3"/></svg>`,
  cut: `<svg viewBox="0 0 24 24"><circle cx="6" cy="18" r="3" fill="none"/><circle cx="18" cy="18" r="3" fill="none"/><path d="M8 16L19 3M16 16L5 3" fill="none" stroke-width="2"/></svg>`,
  next: `<svg viewBox="0 0 24 24"><path d="M5 5l8 7-8 7zM12 5l8 7-8 7z"/></svg>`,
};
document.body.insertAdjacentHTML(
  "beforeend",
  `<div class="chrome"><button class="btn home" aria-label="home">${svg.home}</button><div class="crown">${levels.map((l) => `<i style="--c:${hex(stone[l.stone])}"></i>`).join("")}</div><button class="btn again" aria-label="again">${svg.again}</button></div><button class="act" hidden aria-label="go"></button><div id="safe-bottom"></div>`,
);
const $ = <T extends HTMLElement>(s: string) => document.querySelector(s) as T;
const actBtn = $<HTMLButtonElement>(".act");
const stage = new Stage();
const store = (() => { try { return window.localStorage; } catch { return undefined; } })();
let progress = loadCrown(store);
let current = -1;
let state: { level: number; phase: "home" | "play" | "won" | "lost"; advice?: string; facts?: unknown; wins: number } = { level: -1, phase: "home", wins: 0 };
let points: Record<string, () => P> = {};
let factsOf: () => unknown = () => undefined;
let act: Action;

function placeAct() {
  const sb = document.getElementById("safe-bottom")?.getBoundingClientRect().height ?? 0;
  const below = window.innerHeight - sb - (stage.oy + 700 * stage.scale);
  const right = window.innerWidth - (stage.ox + 400 * stage.scale);
  if (below >= 86) { actBtn.style.left = `${window.innerWidth / 2 - 38}px`; actBtn.style.top = `${window.innerHeight - sb - below / 2 - 38}px`; }
  else if (right >= 100) { actBtn.style.left = `${stage.ox + 400 * stage.scale + Math.min(right / 2, 90) - 38}px`; actBtn.style.top = `${stage.oy + 600 * stage.scale}px`; }
  else { actBtn.style.left = `${window.innerWidth - 92}px`; actBtn.style.top = `${window.innerHeight - 92}px`; }
}
function setAction(a: Action) {
  act = a;
  actBtn.hidden = !a;
  if (a) actBtn.innerHTML = svg[a.glyph];
}
actBtn.addEventListener("click", () => { if (!act) return; if (state.phase === "lost") state = { ...state, phase: "play", advice: undefined, facts: undefined }; act.run(); });
function paintCrown() {
  const won = new Set(wonLevels(progress)); // engine fact from the progress World
  document.querySelectorAll(".crown i").forEach((el, i) => { el.classList.toggle("on", won.has(i)); el.classList.toggle("here", i === current); });
  state.wins = won.size;
}

function home() {
  current = -1;
  stage.clear();
  setAction(undefined);
  state = { ...state, level: -1, phase: "home", advice: undefined, facts: undefined };
  points = {};
  paintCrown();
  const won = new Set(wonLevels(progress));
  const L = stage.layer;
  const logo = new Container();
  logo.addChild(glow(stone.amethyst, 90, 0.5), gem("amethyst", 34));
  logo.position.set(200, 92);
  L.addChild(logo);
  stage.tick((dt) => { logo.rotation = Math.sin(performance.now() / 1400) * 0.08; void dt; });
  const next = levels.findIndex((_, i) => !won.has(i));
  levels.forEach((lv, i) => {
    const col = i % 2, row = Math.floor(i / 2);
    const w = 168, h = 160, x = 24 + col * (w + 16), y = 168 + row * (h + 16);
    const c = new Container();
    c.position.set(x, y);
    const color = stone[lv.stone];
    const bg = new Graphics().roundRect(0, 0, w, h, 14).fill({ color: mix(color, 0x000000, 0.82), alpha: 0.9 });
    c.addChild(bg, frame(w, h, won.has(i) ? gold : goldDeep));
    const halo = glow(color, 60, won.has(i) ? 0.55 : 0.3);
    halo.position.set(w / 2, h / 2 - 8);
    const ic = icon(lv.icon, 44, mix(color, 0xffffff, 0.35), 2.4);
    ic.position.set(w / 2, h / 2 - 8);
    c.addChild(halo, ic);
    // which card: pips of light (1–6) instead of numerals
    for (let k = 0; k <= i; k++) c.addChild(Object.assign(new Graphics().circle(0, 0, 2.6).fill(gold), { x: w / 2 + (k - i / 2) * 9, y: h - 22 }));
    if (won.has(i)) { const s = gem(lv.stone, 9); s.position.set(w - 22, 22); c.addChild(s); }
    L.addChild(c);
    if (i === next) stage.tick(() => { c.scale.set(1 + 0.025 * Math.sin(performance.now() / 380)); c.pivot.set(0, 0); });
    stage.taps.push({ at: () => ({ x: x + w / 2, y: y + h / 2 }), r: 70, tap: () => open(i) });
    points[`card-${i}`] = () => ({ x: x + w / 2, y: y + h / 2 });
  });
  if (next >= 0 && won.size === 0) ghost(stage, { kind: "tap", at: { x: 24 + 84, y: 168 + 80 } });
}

function open(i: number) {
  current = i;
  stage.clear();
  points = {};
  factsOf = () => undefined;
  state = { ...state, level: i, phase: "play", advice: undefined, facts: undefined };
  paintCrown();
  setAction(undefined);
  const lv = levels[i]!;
  // the level's sigil, small, top-left of the table
  const sig = icon(lv.icon, 20, mix(stone[lv.stone], 0xffffff, 0.3));
  sig.position.set(22, 22);
  stage.layer.addChild(sig);
  lv.mount({
    stage,
    action: setAction,
    expose: (p, f) => { points = { ...points, ...p }; if (f) factsOf = f; },
    restart: () => open(i),
    win: (facts) => {
      state = { ...state, phase: "won", facts };
      crown(progress, i);
      saveCrown(progress, store); // the progress World document, persisted
      paintCrown();
      celebrate(stage, { x: 200, y: 300 });
      setAction(i + 1 < levels.length ? { glyph: "play", run: () => open(i + 1) } : { glyph: "play", run: home });
      actBtn.innerHTML = svg.next;
    },
    lose: (advice, facts) => { state = { ...state, phase: "lost", advice, facts }; },
  });
}

$(".home").addEventListener("click", home);
$(".again").addEventListener("click", () => (current >= 0 ? open(current) : home()));

await stage.init(document.getElementById("world")!);
stage.onFit = placeAct;
const splash = document.getElementById("splash");
if (splash) { splash.style.opacity = "0"; setTimeout(() => splash.remove(), 600); }
placeAct();
const want = Number(new URLSearchParams(location.search).get("level"));
if (want >= 1 && want <= levels.length) open(want - 1);
else home();

Object.assign(window, {
  __gohar: {
    state: () => ({ ...state, crown: wonLevels(progress) }),
    facts: () => factsOf(),
    point: (name: string) => { const f = points[name]; if (!f) return undefined; const p = f(); return stage.toScreen(p.x, p.y); },
    names: () => Object.keys(points),
    toScreen: (x: number, y: number) => stage.toScreen(x, y),
    open: (i: number) => open(i),
    home,
    reset: () => { store?.removeItem("gohar.crown.v1"); progress = loadCrown(undefined); paintCrown(); },
  },
});
