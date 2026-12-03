// Plays all six levels in headless Chrome under a touch-emulated phone context (CDP touch events →
// pointer events), at 390x844 and 360x640 (+ a desktop pass): the wordless tutorial, a wrong move
// with its engine-read advice, the engine-verified win, and progress surviving a reload.
import { chromium } from "/home/box/.npm/_npx/9833c18b2d85bc59/node_modules/playwright-core/index.mjs";
import http from "node:http"; import fs from "node:fs"; import path from "node:path";
const root = new URL("../docs", import.meta.url).pathname;
const out = process.env.SHOTS ?? "/workspace/gohar-shots";
fs.mkdirSync(out, { recursive: true });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
const srv = http.createServer((q, r) => { let p = path.join(root, decodeURIComponent(q.url.split("?")[0])); if (p.endsWith("/")) p += "index.html"; fs.readFile(p, (e, d) => (e ? (r.writeHead(404), r.end()) : (r.writeHead(200, { "content-type": types[path.extname(p)] || "application/octet-stream" }), r.end(d)))); }).listen(8832);
const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
const w = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const check = (ok, what, extra) => { checks.push({ ok: !!ok, what }); console.log(ok ? "  ✓" : "  ✗", what, ok ? "" : JSON.stringify(extra ?? "").slice(0, 300)); };

async function session(tag, viewport, touch) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: touch ? 2 : 1, isMobile: touch, hasTouch: touch });
  const p = await ctx.newPage();
  const errs = [];
  p.on("pageerror", (e) => errs.push(e.message));
  p.on("console", (m) => m.type() === "error" && errs.push(m.text()));
  const cdp = touch ? await ctx.newCDPSession(p) : null;
  const G = (f, ...a) => p.evaluate(([f, a]) => window.__gohar[f](...a), [f, a]);
  const pt = async (name) => { const q = await G("point", name); if (!q) throw new Error(`no point ${name}`); return q; };
  const touchAt = (type, q) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: q.x, y: q.y, radiusX: 8, radiusY: 8, force: 1, id: 1 }] });
  async function drag(a, b, steps = 14) {
    if (touch) { await touchAt("touchStart", a); await w(40); for (let i = 1; i <= steps; i++) { await touchAt("touchMove", { x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }); await w(12); } await w(60); await touchAt("touchEnd", b); }
    else { await p.mouse.move(a.x, a.y); await p.mouse.down(); for (let i = 1; i <= steps; i++) { await p.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps); await w(12); } await p.mouse.up(); }
    await w(320);
  }
  async function tap(q) { if (touch) { await touchAt("touchStart", q); await w(40); await touchAt("touchEnd", q); } else await p.mouse.click(q.x, q.y); await w(260); }
  async function act() { const b = await p.$(".act:not([hidden])"); if (!b) throw new Error("no action"); const r = await b.boundingBox(); await tap({ x: r.x + r.width / 2, y: r.y + r.height / 2 }); }
  const S = () => G("state");
  async function until(phases, ms = 15000) { for (let t = 0; t < ms; t += 150) { const s = await S(); if (phases.includes(s.phase)) return s; await w(150); } return S(); }
  async function settle() { await p.waitForSelector(".act:not([hidden])", { timeout: 20000 }); await w(300); } // lose → the level resets and offers its action again
  const shot = (name) => p.screenshot({ path: `${out}/${tag}-${name}.png` });
  await p.goto("http://localhost:8832/");
  await w(1500);
  await G("reset");
  await G("home");
  await w(400);
  await shot("0-home");
  // the whole game is wordless: count visible text nodes in the DOM (should be none)
  const words = await p.evaluate(() => document.body.innerText.replace(/\s+/g, ""));
  check(words.length === 0, `${tag} no words in the DOM chrome`, words);

  // ── L1 SPLIT
  await tap(await pt("card-0")); await w(900);
  await shot("1-split-tutorial");
  await act();
  let s = await until(["won", "lost"]);
  check(s.phase === "lost" && s.advice === "home", `${tag} SPLIT 4/4/4: 🏠 goes hungry (semantic query per jar)`, s);
  await w(300); await shot("1-split-advice"); await settle();
  const col = (await pt("col")).x - (await G("toScreen", 0, 0)).x;
  const b = await pt("div-b");
  await drag(b, { x: b.x + col * 2, y: b.y });
  check(JSON.stringify((await G("facts")).cols) === "[4,10]", `${tag} SPLIT divider committed at column 10`, await G("facts"));
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "won" && s.facts.self >= 2 && s.facts.home >= 6, `${tag} SPLIT won: physics pour checkpointed, jars counted by the engine`, s);
  await w(700); await shot("1-split-win");

  // ── L2 FIRST
  await act(); await w(900);
  await shot("2-first-tutorial");
  await drag(await pt("leak"), await pt("slot-0"));
  check((await G("facts")).refusal === "authority", `${tag} FIRST moving the 🕳 is refused by the engine (authority) → ✋`, await G("facts"));
  await w(1200);
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "lost" && s.advice === "crown", `${tag} FIRST 👑 after the leak gets nothing`, s);
  await shot("2-first-advice"); await settle();
  await drag(await pt("crown"), await pt("slot-0"));
  check((await G("facts")).order[0] === "crown", `${tag} FIRST reviewed ticket confirmed: 👑 first in river order`, await G("facts"));
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "won", `${tag} FIRST won: 👑 3 · 🏠 5 before the leak`, s);
  await w(600); await shot("2-first-win");

  // ── L3 GROW
  await act(); await w(900);
  await shot("3-grow-tutorial");
  await drag(await pt("seed"), await pt("plot-2"));
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "lost" && s.facts.value < 40, `${tag} GROW planted at 35: 30 signal-years, short of 👑`, s);
  await shot("3-grow-advice"); await settle();
  await drag(await pt("seed"), await pt("plot-0"));
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "won" && s.facts.years === 40 && s.facts.deliveries === 40, `${tag} GROW won: planted at 25, 40 deliveries compound past 👑`, s);
  await w(600); await shot("3-grow-win");

  // ── L4 SHIELD
  await act(); await w(900);
  await shot("4-shield-tutorial");
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "lost" && s.advice === "bigger", `${tag} SHIELD 2 months: the storm breaks the heart`, s);
  await shot("4-shield-advice"); await settle();
  await tap(await pt("up")); await tap(await pt("up"));
  check((await G("facts")).months === 4, `${tag} SHIELD reusable vault: months=4 → 4 slot members`, await G("facts"));
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "won", `${tag} SHIELD won: 4 months of shield, joy kept`, s);
  await w(600); await shot("4-shield-win");

  // ── L5 ASK
  await act(); await w(900);
  await shot("5-ask-tutorial");
  await drag(await pt("offer"), { ...(await pt("offer")), y: (await pt("offer")).y - 120 });
  check((await G("facts")).refusal === "authority", `${tag} ASK their stone is not yours (authority) → ✋`, await G("facts"));
  await w(1200);
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "lost" && s.advice === "higher", `${tag} ASK accepting their 5 leaves you under your worth`, s);
  await settle();
  await drag(await pt("ask"), await pt("v-12"));
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "lost" && s.advice === "lower" && s.facts.unmet.includes("they-stay"), `${tag} ASK 12: convergence reports 'they-stay' unmet → 🚪`, s);
  await shot("5-ask-advice"); await settle();
  await drag(await pt("ask"), await pt("v-10"));
  await act();
  s = await until(["won", "lost"]);
  check(s.phase === "won" && s.facts.deal >= 7, `${tag} ASK won: anchor 10 converges to ${s.facts?.deal}`, s);
  await w(600); await shot("5-ask-win");

  // ── L6 THREADS
  await act(); await w(900);
  await shot("6-threads-tutorial");
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "lost" && s.facts.kept === 0 && s.facts.breaks === 9, `${tag} THREADS all on one star: 9 joints snap, nothing kept`, s);
  await shot("6-threads-advice"); await settle();
  for (let i = 0; i < 8; i++) {
    const l = (await G("facts")).loads;
    if (l.every((n) => n === 3)) break;
    const from = l.findIndex((n) => n > 3), to = l.findIndex((n) => n < 3);
    // the bottom jewel of the heaviest strand
    const names = await G("names");
    const gems = []; for (const n of names.filter((n) => n.startsWith("gem-"))) gems.push({ n, q: await pt(n) });
    const src = await pt(["moon", "sun", "star"][from]);
    const pick = gems.filter((g) => Math.abs(g.q.x - src.x) < 70 * (viewport.width / 400)).sort((a, b) => b.q.y - a.q.y)[0];
    await drag(pick.q, await pt(["moon", "sun", "star"][to]));
  }
  check(JSON.stringify((await G("facts")).loads) === "[3,3,3]", `${tag} THREADS spread 3·3·3 (semantic query per source)`, await G("facts"));
  await act();
  s = await until(["won", "lost"], 40000);
  check(s.phase === "won" && s.facts.kept >= 6 && s.facts.fell.length === 3, `${tag} THREADS won: one cut, 6 kept (checkpoint + saved selection)`, s);
  await w(600); await shot("6-threads-win");

  // ── progress is a World document
  await p.reload(); await w(1600);
  s = await S();
  check(JSON.stringify(s.crown) === "[0,1,2,3,4,5]", `${tag} crown survives reload (World document → semantic query)`, s);
  await shot("7-crown");
  check(errs.length === 0, `${tag} no page errors`, errs);
  await ctx.close();
}

const only = process.env.ONLY;
for (const [tag, vp, touch] of [["phone390", { width: 390, height: 844 }, true], ["phone360", { width: 360, height: 640 }, true], ["desktop", { width: 1280, height: 800 }, false]]) {
  if (only && only !== tag) continue;
  console.log(`— ${tag}`);
  await session(tag, vp, touch);
}
const bad = checks.filter((c) => !c.ok);
console.log(`\n${checks.length - bad.length}/${checks.length} checks passed`);
fs.writeFileSync(`${out}/proof.json`, JSON.stringify({ at: new Date().toISOString(), checks }, null, 1));
await browser.close(); srv.close();
process.exit(bad.length ? 1 : 0);
