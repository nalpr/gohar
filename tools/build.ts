import { $ } from "bun";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

/** Builds docs/ (GitHub Pages: main /docs): the game at /, the engine map at /map/. */
const gen = ".gen";
rmSync(gen, { recursive: true, force: true });
rmSync("docs", { recursive: true, force: true });
mkdirSync(`${gen}/game`, { recursive: true });
const icon = `data:image/svg+xml,<svg xmlns=%27http://www.w3.org/2000/svg%27 viewBox=%270 0 100 100%27><rect width=%27100%27 height=%27100%27 rx=%2720%27 fill=%27%2307060c%27/><polygon points=%2750,12 82,38 50,90 18,38%27 fill=%27%23a463f2%27 stroke=%27%23f2c661%27 stroke-width=%274%27/></svg>`;
const head = (title: string) => `<meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
    <meta name="theme-color" content="#07060c" />
    <title>${title}</title>
    <link rel="icon" href="${icon}" />`;
writeFileSync(
  `${gen}/game/index.html`,
  `<!doctype html>
<html lang="fa">
  <head>
    ${head("Gohar")}
    <link rel="stylesheet" href="../../src/style/gohar.css" />
    <meta name="description" content="Gohar · a wordless jewel box about owning your money" />
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="mobile-web-app-capable" content="yes" />
    <script type="module" src="../../src/main.ts"></script>
  </head>
  <body><div id="world"></div><div id="splash" style="position:fixed;inset:0;display:grid;place-items:center;background:#07060c;z-index:9;transition:opacity .5s"><div style="width:44px;height:44px;transform:rotate(45deg);background:linear-gradient(135deg,#d7b3ff,#a463f2 55%,#4b237a);box-shadow:0 0 40px #a463f2aa;border:2px solid #f2c661;animation:gs 1.6s ease-in-out infinite"></div><style>@keyframes gs{50%{transform:rotate(45deg) scale(.82);opacity:.7}}</style></div></body>
</html>
`,
);
await $`bun build ./${gen}/game/index.html --target=browser --outdir=./docs --minify`.quiet();
mkdirSync("docs/map", { recursive: true });
const { renderMap } = await import("./map-page");
const catalog = existsSync("catalog/catalog.json") ? JSON.parse(readFileSync("catalog/catalog.json", "utf8")) : { modules: [], totals: {} };
writeFileSync("docs/map/index.html", renderMap(catalog, head("Gohar · engine map")));
writeFileSync("docs/.nojekyll", "");
console.log("built docs/");
