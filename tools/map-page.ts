/** The Map page: static HTML generated from catalog/catalog.json at build time (no runtime code). */
type E = { name: string; kind: string; line: number; status: string; uses: { file: string; line: number }[]; members: { name: string; used: boolean }[] };
type M = { module: string; demo: boolean; exports: E[] };
type C = { totals: Record<string, number>; values: Record<string, number>; demos: Record<string, number>; modules: M[] };
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function renderMap(c: C, head: string) {
  const mod = (m: M) => {
    const used = m.exports.filter((e) => e.status !== "unused").length;
    return `<section class="mod ${m.demo ? "demo" : ""} ${used ? "hot" : ""}"><h2>${esc(m.module)} <i>${used}/${m.exports.length}</i></h2><ul>${m.exports
      .map((e) => {
        const tip = e.uses.length ? e.uses.map((u) => `${u.file}:${u.line}`).join("\n") : `vendor/final-beast/src/${m.module}.ts:${e.line}`;
        const unused = e.members.filter((x) => !x.used).map((x) => x.name);
        return `<li class="${e.status} k-${e.kind}" title="${esc(tip + (unused.length ? `\nunused: ${unused.join(", ")}` : ""))}">${esc(e.name)}</li>`;
      })
      .join("")}</ul></section>`;
  };
  return `<!doctype html>
<html lang="en">
  <head>
    ${head}
    <style>
      :root { --void: #07060c; --bone: #f6efe2; --mono: ui-monospace, Menlo, monospace; --accent: #f2c661; --acid: #17c88a; --dim: #7d7290; --grid: #2a2140; --red: #e2335c; }
      body { margin: 0; background: var(--void); color: var(--bone); font: 12px/1.35 var(--mono); padding: max(14px, env(safe-area-inset-top)) 14px 40px; }
      header { display: flex; flex-wrap: wrap; gap: 8px 22px; align-items: baseline; margin-bottom: 14px; }
      h1 { margin: 0; font-size: 26px; letter-spacing: .14em; color: var(--accent); text-shadow: 0 0 14px var(--accent); }
      header b { color: var(--acid); } header a { color: var(--red); text-decoration: none; font-size: 22px; }
      .key span { margin-right: 12px; } .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(210px, 1fr)); gap: 10px; }
      .mod { padding: 8px 10px 10px; box-shadow: inset 0 0 0 1px var(--grid); clip-path: polygon(10px 0, 100% 0, 100% calc(100% - 10px), calc(100% - 10px) 100%, 0 100%, 0 10px); }
      .mod.hot { box-shadow: inset 0 0 0 1.5px var(--accent); } .mod.demo { opacity: .55; }
      h2 { margin: 0 0 6px; font-size: 12px; text-transform: uppercase; letter-spacing: .1em; } h2 i { float: right; font-style: normal; color: var(--dim); }
      ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 3px; }
      li { padding: 2px 5px; color: var(--dim); box-shadow: inset 0 0 0 1px var(--grid); }
      li.used { color: var(--void); background: var(--acid); box-shadow: 0 0 8px #b6ff2e66; }
      li.partly { color: var(--acid); box-shadow: inset 0 0 0 1px var(--acid); }
      li.k-type, li.k-interface { font-style: italic; }
    </style>
  </head>
  <body>
    <header>
      <a href="../" aria-label="back to the game">↩</a>
      <h1>◆ GOHAR · final-beast</h1>
      <span>final-beast@75938e1 · <b>${c.totals.used}</b> used · ${c.totals.partly} partly · ${c.totals.unused} free of ${c.totals.exports} exports</span>
      <span>values: <b>${c.values.used}</b>/${c.values.exports}</span>
      <span class="key"><span style="color:var(--acid)">■ used</span><span style="color:var(--acid)">□ partly</span><span style="color:var(--dim)">□ free</span><i>italic = type</i></span>
    </header>
    <main class="grid">${c.modules.filter((m) => !m.demo).map(mod).join("")}${c.modules.filter((m) => m.demo).map(mod).join("")}</main>
  </body>
</html>
`;
}
