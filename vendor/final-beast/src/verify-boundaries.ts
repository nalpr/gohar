import { readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { examples } from "../examples/catalog";

const root = resolve(import.meta.dir, "..");
const failures: string[] = [];

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const found: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await files(path)));
    else if (entry.name.endsWith(".ts")) found.push(path);
  }
  return found;
}

const scanner = new Bun.Transpiler({ loader: "ts" });

/** Remove comments outside string literals, preserving token separation. */
function withoutComments(source: string) {
  let out = "";
  let quote: string | undefined;
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    const next = source[index + 1];
    if (quote) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index++;
      } else if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      out += char;
      continue;
    }
    if (char === "/" && next === "/") {
      while (index < source.length && source[index] !== "\n") index++;
      out += "\n";
      continue;
    }
    if (char === "/" && next === "*") {
      index += 2;
      while (index < source.length && !(source[index] === "*" && source[index + 1] === "/"))
        index++;
      index++;
      out += " ";
      continue;
    }
    out += char;
  }
  return out;
}

const typeSpecifiers = (source: string) => {
  const clean = withoutComments(source);
  const found = [
    ...clean.matchAll(/(?:import|export)\s+type\s+(?:\{[^}]*\}|[^;]*?)\s+from\s*["']([^"']+)["']/g),
  ].map((match) => match[1]!);
  for (const match of clean.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)) {
    found.push(match[1]!);
  }
  return found;
};
const specifiers = (source: string) => [
  ...scanner.scanImports(source).map(({ path }) => path),
  ...typeSpecifiers(source),
];

const exampleName = (path: string) => {
  const base = join(root, "examples");
  if (!path.startsWith(base + sep)) return undefined;
  const parts = relative(base, path).split(sep);
  return parts.length > 1 ? parts[0] : undefined;
};

for (const path of await files(join(root, "src"))) {
  if (path.endsWith("verify-boundaries.ts")) continue;
  const source = await Bun.file(path).text();
  for (const specifier of specifiers(source)) {
    if (specifier.startsWith("examples/") || specifier.includes("../examples/")) {
      failures.push(`${relative(root, path)} imports example code: ${specifier}`);
    }
  }
}

for (const path of await files(join(root, "examples"))) {
  const owner = exampleName(path);
  if (!owner) continue;
  const source = await Bun.file(path).text();
  for (const specifier of specifiers(source)) {
    if (!specifier.startsWith(".")) continue;
    const target = resolve(path, "..", specifier);
    const other = exampleName(target);
    if (other && other !== owner) {
      failures.push(`${relative(root, path)} imports another example: ${specifier}`);
    }
  }
}

const ids = new Set<string>();
for (const example of examples) {
  if (ids.has(example.id)) failures.push(`Duplicate example id: ${example.id}`);
  ids.add(example.id);
}

// The scanner is parser-backed: comments and line breaks between tokens do not
// hide an edge.
if (!specifiers('import /* hidden */ "../examples/catalog"').includes("../examples/catalog"))
  failures.push("Import scanner missed a commented import");
if (
  !specifiers('import type { Example } from "../examples/catalog"').includes("../examples/catalog")
)
  failures.push("Import scanner missed a type-only import");

const build = await Bun.build({
  entrypoints: [join(root, "src/headless.ts")],
  target: "bun",
  packages: "external",
  metafile: true,
});
if (!build.success) {
  failures.push(...build.logs.map(String));
} else {
  const metafile = build.metafile!;
  const forbidden = [
    "pixi.js",
    `${sep}examples${sep}`,
    "world-navigation.ts",
    "pixi-world.ts",
    "spatial-world.ts",
    "physics.ts",
    "collision-nape.ts",
    "signal.ts",
    "nape-js",
  ];
  for (const [input, entry] of Object.entries(metafile.inputs)) {
    for (const needle of forbidden) {
      if (input.includes(needle)) failures.push(`Headless graph contains ${input} (${needle})`);
    }
    for (const imported of entry.imports) {
      for (const needle of forbidden) {
        if (imported.path.includes(needle))
          failures.push(`Headless graph imports ${imported.path} from ${input} (${needle})`);
      }
    }
  }

  // Negative control: the same scan must see PixiJS when given a renderer entry.
  const control = await Bun.build({
    entrypoints: [join(root, "src/pixi-world.ts")],
    target: "bun",
    packages: "external",
    metafile: true,
  });
  const controlHasPixi =
    control.success &&
    Object.entries(control.metafile!.inputs).some(([input, entry]) =>
      [input, ...entry.imports.map(({ path }) => path)].some((path) => path.includes("pixi.js")),
    );
  if (!controlHasPixi) failures.push("Boundary gate cannot detect a renderer dependency");
}

// Physics is optional and lazy: the production entry must reach no Nape bytes
// through static imports, and the same traversal must detect an eager import.
async function buildEager(plugins: Bun.BunPlugin[] = []) {
  return Bun.build({
    entrypoints: [join(root, "index.html")],
    target: "browser",
    splitting: true,
    minify: true,
    metafile: true,
    plugins,
  });
}

type EagerReach =
  | Readonly<{ error: string }>
  | Readonly<{ eagerNape: readonly string[]; emittedNape: boolean }>;

async function eagerReach(result: Awaited<ReturnType<typeof buildEager>>): Promise<EagerReach> {
  if (!result.success) return { error: result.logs.map(String).join("\n") };
  const outputs = result.metafile!.outputs;
  const htmlOutput = result.outputs.find((output) => output.path.endsWith(".html"));
  if (!htmlOutput) return { error: "Production build has no HTML output" };
  const html = await htmlOutput.text();
  const script = /<script[^>]*src="([^"]+)"[^>]*>/.exec(html)?.[1];
  if (!script) return { error: "Production HTML has no module script" };
  const start = script.replace(/^\.\//, "./");
  if (!outputs[start]) return { error: `Production entry ${start} is not an output` };
  const hasNape = (path: string) =>
    Object.keys(outputs[path]?.inputs ?? {}).some((input) => input.includes("nape-js"));
  const reached = new Set<string>();
  const queue = [start];
  while (queue.length) {
    const path = queue.shift()!;
    if (reached.has(path)) continue;
    reached.add(path);
    for (const imported of outputs[path]?.imports ?? []) {
      if (imported.kind !== "import-statement") continue;
      queue.push(imported.path);
    }
  }
  return {
    eagerNape: [...reached].filter(hasNape),
    emittedNape: Object.keys(outputs).some(hasNape),
  };
}

const production = await eagerReach(await buildEager());
if ("error" in production) failures.push(production.error);
else {
  if (production.eagerNape.length)
    failures.push(`Production entry statically reaches Nape: ${production.eagerNape.join(", ")}`);
  if (!production.emittedNape) failures.push("Boundary gate cannot see the lazy physics chunk");
}

const negative = await eagerReach(
  await buildEager([
    {
      name: "inject-eager-nape",
      setup(build) {
        build.onLoad({ filter: /examples\/main\.ts$/ }, async (args) => ({
          contents: `${await Bun.file(args.path).text()}\nimport "@newkrok/nape-js";\n`,
          loader: "ts",
        }));
      },
    },
  ]),
);
if ("error" in negative) failures.push(negative.error);
else if (!negative.eagerNape.length)
  failures.push("Boundary gate cannot detect an eager Nape import");

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(
  `Boundaries: ${examples.length} examples isolated; headless bundle ${Object.keys(build.metafile?.inputs ?? {}).length} local modules.`,
);
