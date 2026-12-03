/**
 * bun run catalog — the map of what final-beast offers and what Gohar does with it.
 * Reads the vendored engine's real exports (vendor/final-beast/src/*.ts minus tests, benches,
 * proofs, browser drivers, main.ts and the worlds.ts demo), the public members of its classes and
 * interfaces, and scans src/ for uses (through the one door, src/engine.ts). Writes
 * catalog/catalog.json and CATALOG.md. `--check` fails when either is stale (verify runs it).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const engineDir = join(root, "vendor/final-beast/src");
const srcDir = join(root, "src");
const read = (p: string) => readFileSync(p, "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
const DEMO = /^(garden-|story-machine|language-room|bridge-span|world-document-controls|focus-control)/;

type Member = { name: string; used: boolean };
type Use = { file: string; line: number };
type Export = { name: string; kind: string; line: number; members: Member[]; uses: Use[]; status: "used" | "partly" | "unused" };
type Module = { module: string; demo: boolean; exports: Export[] };

const files = readdirSync(engineDir)
  .filter((f) => f.endsWith(".ts") && !/\.(test|bench|browser)\.ts$|proof|^main\.ts$|^worlds\.ts$/.test(f))
  .sort();

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(join(dir, d.name)) : /\.ts$/.test(d.name) && !/\.test\.ts$/.test(d.name) ? [join(dir, d.name)] : []));
}
const ours = walk(srcDir).filter((f) => !f.endsWith("engine.ts")).sort();
const texts = new Map(ours.map((f) => [f, strip(read(f))]));
const door = read(join(srcDir, "engine.ts"));
const exposed = new Set<string>();
for (const m of door.matchAll(/export (?:type )?\{([^}]*)\}/g)) for (const n of m[1]!.split(",")) exposed.add(n.replace(/\btype\b/, "").trim().split(/\s+as\s+/).pop()!);

function usesOf(name: string): Use[] {
  const out: Use[] = [];
  const re = new RegExp(`\\b${name}\\b`);
  for (const [f, t] of texts)
    t.split("\n").forEach((l, i) => {
      if (re.test(l) && !/^\s*(import|\} from|export \{)/.test(l) && !/^\s+(type )?\w+,?$/.test(l)) out.push({ file: relative(root, f), line: i + 1 });
    });
  return out;
}
function memberUsed(name: string) {
  const re = new RegExp(`\\.${name}\\b`);
  for (const t of texts.values()) if (re.test(t)) return true;
  return false;
}

const modules: Module[] = [];
for (const f of files) {
  const text = read(join(engineDir, f));
  const lines = text.split("\n");
  const exports: Export[] = [];
  lines.forEach((l, i) => {
    const m = /^export (?:declare )?(?:abstract )?(class|function|const|type|interface|enum)\s+(\w+)/.exec(l);
    const re = /^export \{\s*(\w+) as (\w+)\s*\}/.exec(l);
    if (!m && !re) return;
    const name = m ? m[2]! : re![2]!;
    const kind = m ? (m[1] === "class" && /TaggedError\(|extends \w+Rejected/.test(l) ? "error" : m[1]!) : "alias";
    const members: Member[] = [];
    if (m && (m[1] === "class" || m[1] === "interface") && kind !== "error") {
      for (let j = i + 1; j < lines.length && !/^\}/.test(lines[j]!); j++) {
        const mm = /^  (?:readonly |get |static )?(?!private|constructor|#)(\w+)(?:<[^>]*>)?[(:?]/.exec(lines[j]!);
        if (mm && !members.some((x) => x.name === mm[1])) members.push({ name: mm[1]!, used: false });
      }
    }
    const uses = exposed.has(name) ? usesOf(name) : [];
    for (const mem of members) mem.used = memberUsed(mem.name);
    const anyMember = members.some((x) => x.used);
    const allMembers = members.every((x) => x.used);
    const used = uses.length > 0 || (members.length > 0 && anyMember && exposed.has(name));
    exports.push({ name, kind, line: i + 1, members, uses, status: !used ? "unused" : members.length && !allMembers ? "partly" : "used" });
  });
  if (exports.length) modules.push({ module: f.replace(/\.ts$/, ""), demo: DEMO.test(f), exports });
}
const count = (all: Export[]) => ({ exports: all.length, used: all.filter((e) => e.status === "used").length, partly: all.filter((e) => e.status === "partly").length, unused: all.filter((e) => e.status === "unused").length });
const tally = (demo: boolean) => count(modules.filter((m) => m.demo === demo).flatMap((m) => m.exports));
const values = count(modules.filter((m) => !m.demo).flatMap((m) => m.exports).filter((e) => e.kind !== "type" && e.kind !== "interface"));
// the door must not carry dead names
const dead = [...exposed].filter((n) => usesOf(n).length === 0 && !modules.some((m) => m.exports.some((e) => e.name === n && e.members.some((x) => x.used))));
const catalog = { engine: "nalpr/final-beast@75938e1", totals: tally(false), values, demos: tally(true), modules };
const json = JSON.stringify(catalog, null, 1) + "\n";

const md = [
  "# CATALOG — final-beast@75938e1, mapped",
  "",
  "Generated by `bun run catalog` from the vendored engine's real exports. `bun run verify` fails when this is stale.",
  "",
  `**Engine API:** ${catalog.totals.exports} exports · **${catalog.totals.used} used** · ${catalog.totals.partly} partly used · ${catalog.totals.unused} unused.  `,
  `**Runtime values only** (functions, classes, errors, constants — not types): ${values.exports} · **${values.used} used** · ${values.partly} partly · ${values.unused} unused.  `,
  `**Engine demo modules** (Garden, Story Machine, Language Room, Bridge span, demo controls): ${catalog.demos.exports} exports · ${catalog.demos.used} used.`,
  "",
  "Legend: ● used · ◐ partly (some public members unused — listed) · ○ unused (available to continue).",
  "",
  ...modules.flatMap((m) => [
    `## ${m.module}${m.demo ? " _(engine demo)_" : ""}`,
    "",
    ...m.exports.map((e) => {
      const mark = e.status === "used" ? "●" : e.status === "partly" ? "◐" : "○";
      const where = e.uses.slice(0, 3).map((u) => `${u.file}:${u.line}`).join(", ") + (e.uses.length > 3 ? ` +${e.uses.length - 3}` : "");
      const unusedMembers = e.members.filter((x) => !x.used).map((x) => x.name);
      return `- ${mark} \`${e.name}\` (${e.kind}, vendor/final-beast/src/${m.module}.ts:${e.line})${where ? ` — ${where}` : ""}${e.status === "partly" ? ` — unused members: ${unusedMembers.join(", ")}` : ""}`;
    }),
    "",
  ]),
].join("\n");

if (dead.length) {
  console.error(`src/engine.ts exports names nothing uses: ${dead.join(", ")}`);
  process.exit(1);
}
if (process.argv.includes("--check")) {
  const stale = [["catalog/catalog.json", json], ["CATALOG.md", md]].filter(([p, want]) => {
    try {
      return read(join(root, p!)) !== want;
    } catch {
      return true;
    }
  });
  if (stale.length) {
    console.error(`stale: ${stale.map(([p]) => p).join(", ")} — run \`bun run catalog\``);
    process.exit(1);
  }
  console.log(`catalog fresh: ${catalog.totals.used} used, ${catalog.totals.partly} partly, ${catalog.totals.unused} unused of ${catalog.totals.exports}`);
} else {
  mkdirSync(join(root, "catalog"), { recursive: true });
  writeFileSync(join(root, "catalog/catalog.json"), json);
  writeFileSync(join(root, "CATALOG.md"), md);
  console.log(catalog.totals, catalog.demos);
}
