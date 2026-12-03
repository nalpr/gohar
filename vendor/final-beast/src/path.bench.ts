import { Container } from "pixi.js";
import { Attachments } from "./attachment";
import { makePath, PathRejected, type PathSpec } from "./path-geometry";
import { Paths } from "./paths";

const root = new Container();
let paths: Paths;
const attachments = new Attachments(root, (node) => paths.isDerived(node));
paths = new Paths(attachments);
const frame = root.addChild(new Container());

const spec: PathSpec = {
  start: { x: 0, y: 0 },
  segments: Array.from({ length: 24 }, (_, i) => ({
    kind: "cubic" as const,
    first: { x: i * 60 + 20, y: (i % 2 ? 1 : -1) * 90 },
    second: { x: i * 60 + 40, y: (i % 2 ? -1 : 1) * 90 },
    to: { x: (i + 1) * 60, y: 0 },
  })),
};

function build() {
  const geometry = makePath(spec);
  if (geometry instanceof PathRejected) throw geometry;
  return geometry;
}

const sampleCount = 20_000;
const geometry = build();
let metric = geometry.in({ kind: "local" });
if (metric instanceof PathRejected) throw metric;
const sampleTimes: number[] = [];
for (let i = 0; i < sampleCount; i++) {
  const start = performance.now();
  metric.sample({ kind: "proportion", value: i / sampleCount }, "clamp");
  sampleTimes.push(performance.now() - start);
}

const nearestTimes: number[] = [];
for (let i = 0; i < 2_000; i++) {
  const start = performance.now();
  metric.closest({ x: (i * 37) % 1440, y: Math.sin(i) * 80 });
  nearestTimes.push(performance.now() - start);
}

const path = paths.create(frame, geometry.spec);
if (path instanceof PathRejected) throw path;
const anchors = Array.from({ length: 200 }, (_, i) => {
  const anchor = paths.anchor(path, {
    at: { kind: "proportion", value: i / 199 },
    policy: "clamp",
  });
  if (anchor instanceof PathRejected) throw anchor;
  const follower = root.addChild(new Container());
  const failure = attachments.attach(
    { node: follower, scope: follower, point: { x: 0, y: 0 } },
    anchor,
  );
  if (failure) throw failure;
  return anchor;
});
if (anchors.length !== 200) throw Error("anchors");

const control = paths.control(path, { kind: "first", segment: 12 });
if (control instanceof PathRejected) throw control;
const drag = paths.begin(control);
if (!drag || !("preview" in drag)) throw Error("control preview");
const previewTimes: number[] = [];
for (let i = 0; i < 25; i++) {
  const start = performance.now();
  const failure = drag.preview({ translate: { x: 0, y: Math.sin(i) * 25 } });
  if (failure) throw failure;
  if (i >= 5) previewTimes.push(performance.now() - start);
}
drag.restore();
const editTimes: number[] = [];
for (let i = 0; i < 5; i++) {
  const offset = Math.sin(i) * 25;
  const next = {
    ...spec,
    segments: spec.segments.map((segment, index) =>
      index === 12 && segment.kind === "cubic"
        ? { ...segment, first: { x: segment.first.x, y: segment.first.y + offset } }
        : segment,
    ),
  };
  const start = performance.now();
  const failure = paths.edit([{ kind: "geometry", path, spec: next }]);
  if (failure) throw failure;
  editTimes.push(performance.now() - start);
}

const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
};
const p95 = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1]!;
};
const buildTimes = Array.from({ length: 200 }, () => {
  const start = performance.now();
  build();
  return performance.now() - start;
});

console.log("Path sampling uses native Pixi-free geometry; no rendering is included.");
console.log(
  `24 cubic segments, ${sampleCount} local samples, 2,000 nearest queries, 200 live anchors.`,
);
console.log(
  `build median/p95: ${median(buildTimes).toFixed(3)} / ${p95(buildTimes).toFixed(3)} ms`,
);
console.log(
  `sample median/p95: ${median(sampleTimes).toFixed(4)} / ${p95(sampleTimes).toFixed(4)} ms`,
);
console.log(
  `nearest median/p95: ${median(nearestTimes).toFixed(4)} / ${p95(nearestTimes).toFixed(4)} ms`,
);
console.log(
  `warm path preview median/p95: ${median(previewTimes).toFixed(2)} / ${p95(previewTimes).toFixed(2)} ms`,
);
console.log(
  `cold separate edit median/p95: ${median(editTimes).toFixed(2)} / ${p95(editTimes).toFixed(2)} ms`,
);
