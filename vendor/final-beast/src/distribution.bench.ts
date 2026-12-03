import { Container } from "pixi.js";
import { Attachments, type Anchor, type AttachmentRejected } from "./attachment";

const xy = (x: number, y: number) => ({ x, y });
const assertEdit = (rejection: AttachmentRejected | undefined) => {
  if (rejection) throw rejection;
};

function fixture(count: number, mixed: boolean) {
  const root = new Container();
  const solver = new Attachments(root);
  const frames = Array.from({ length: Math.ceil(count / 8) }, (_, i) =>
    root.addChild(
      new Container({
        position: xy(i * 13, i * -7),
        rotation: Math.PI / (8 + i),
        scale: xy(1.25, 0.8),
      }),
    ),
  );
  const anchors: Anchor[] = Array.from({ length: count }, (_, i) => {
    const parent = frames[Math.floor(i / 8)]!;
    const node = parent.addChild(
      new Container({ position: parent.toLocal(xy(12 * i, 2 * i), root) }),
    );
    return { node, scope: node, point: xy(0, 0) };
  });
  const attach = (a: Anchor, b: Anchor) =>
    assertEdit(
      solver.attach(b, {
        ...a,
        point: a.node.toLocal(b.point, b.node),
      }),
    );
  if (!mixed) {
    // Join partial chains in pairs, rather than spending the benchmark on setup.
    for (let step = 1; step < count; step *= 2) {
      for (let i = step; i < count; i += 2 * step) attach(anchors[i - 1]!, anchors[i]!);
    }
  } else {
    const main = Math.ceil((count * 2) / 3);
    for (let i = main; i < count; i++) {
      const dependent = anchors[i]!;
      const member = anchors[i - main]!;
      if (i % 2) attach(member, dependent);
      else assertEdit(solver.linkAlignment(dependent, member, { kind: "world", coordinate: "y" }));
    }
    assertEdit(
      solver.linkDistribution({
        anchors: anchors.slice(0, main),
        axis: { kind: "local", coordinate: "x", frame: frames[0]! },
        spacing: { kind: "equal" },
        references: [0, main - 1],
      }),
    );
  }
  const begin = () => {
    const drag = solver.begin(anchors[0]!.scope);
    if (!("preview" in drag)) throw drag;
    return drag;
  };
  return { begin, root };
}

const sizes = [25, 100, 250];
const runs = 25;
console.log(`Warm drag previews: 5 warmup + ${runs} measured; native Pixi transforms, no render`);
console.log("anchors\tconstraints\tmedian ms\tp95 ms\t\tcold ms");
for (const size of sizes) {
  for (const mixed of [false, true]) {
    const { begin, root } = fixture(size, mixed);
    const drag = begin();
    const first = performance.now();
    assertEdit(drag.preview({ translate: xy(15, -7) }));
    const cold = performance.now() - first;
    const samples: number[] = [];
    for (let i = 0; i < runs + 5; i++) {
      const start = performance.now();
      assertEdit(drag.preview({ translate: xy(((i * 11) % 75) - 22, (i % 7) - 2) }));
      if (i >= 5) samples.push(performance.now() - start);
    }
    drag.restore();
    root.destroy({ children: true });
    samples.sort((a, b) => a - b);
    console.log(
      `${size}\t${mixed ? "mixed" : "attachment"}\t\t${samples[12]!.toFixed(2)}\t\t${samples[23]!.toFixed(2)}\t\t${cold.toFixed(2)}`,
    );
  }
}
