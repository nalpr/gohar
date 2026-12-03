import { nodeId, worldId, revision } from "./contracts";
import { expect, test } from "bun:test";
import { spanCommand, spanGrant, spanDocument, setSpanEnd } from "./span-fixture";
import { Authoring } from "./authoring";
import { chooseSnap, openSpatialTool, type SnapRules } from "./spatial-tool";
import { zero } from "./spatial-affine";
import { constructionPoint, type Construction } from "./world-construction";
import { WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

const rules = {
  enter: 2,
  leave: 3,
  guides: [
    { id: "bank", at: { x: 22, y: 0 }, priority: 2 },
    { id: "side", at: { x: 20, y: 0 }, priority: 1 },
  ],
} as const satisfies SnapRules;
const at = (x: number) => ({ x, y: 0 });
const drag = (x: number) => ({ translate: at(x) });
function ok<A>(value: A | WorldRejected): A {
  if (value instanceof WorldRejected) throw value;
  return value;
}

test("guides use priority then proximity, and hold a latched suggestion within its leave radius", () => {
  expect(chooseSnap(rules, at(20.2))?.id).toBe("bank");
  expect(chooseSnap(rules, at(20.2), "side")?.id).toBe("side");
  expect(chooseSnap(rules, at(23.2), "side")?.id).toBe("bank");
  const peers = { ...rules, guides: rules.guides.map((guide) => ({ ...guide, priority: 1 })) };
  expect(chooseSnap(peers, at(20.2))?.id).toBe("side");
  expect(chooseSnap(rules, at(30), "bank")).toBeUndefined();
});

test("release only publishes the admitted preview; exit, stale and invalid samples discard it", () => {
  const execution = ok(WorldExecution.open([spanDocument()]));
  const operations = new Authoring(execution);
  const { review, authoring } = operations.reviewed(spanGrant());
  const read = () => execution.read(worldId("test-span"))!;
  let view: Construction | undefined;
  let rejection: WorldRejected | undefined;
  const tool = () =>
    openSpatialTool({
      review,
      operation: ok(authoring.compile(setSpanEnd)),
      base: read(),
      origin: at(10),
      rules,
      bind: (point) => spanCommand("test-span", point),
      paint: (preview, _, failed) => {
        view = preview;
        rejection = failed;
      },
    });
  const original = read();
  let gesture = tool();
  expect(gesture.preview(drag(10.2))).toBeUndefined();
  expect(constructionPoint(view!, nodeId("lamp"), zero)).toEqual(at(11));
  expect(read()).toBe(original);
  expect(gesture.release(drag(13))).toMatchObject({ reason: "stale" });
  expect(view).toBeUndefined();
  expect(read()).toBe(original);

  gesture = tool();
  gesture.preview(drag(5));
  gesture.restore();
  expect(view).toBeUndefined();
  expect(read()).toBe(original);

  gesture = tool();
  gesture.preview(drag(10.2));
  expect(gesture.preview(drag(-10))).toMatchObject({ reason: "path" });
  expect(gesture.release(drag(-10))).toMatchObject({ reason: "path" });
  // The pointer scope still finalizes a rejected release. It must not
  // erase the typed feedback that release just published.
  gesture.restore();
  expect(rejection).toMatchObject({ reason: "path" });
  expect(view).toBeUndefined();
  expect(read()).toBe(original);

  gesture = tool();
  gesture.preview(drag(10.2));
  ok(
    execution.commit(
      ok(
        execution.prepare([
          {
            world: worldId("test-span"),
            edits: [{ kind: "area-policy", policy: "capped-sum" }],
          },
        ]),
      ),
    ),
  );
  expect(gesture.release(drag(10.2))).toMatchObject({ reason: "stale" });
  expect(view).toBeUndefined();
  expect(constructionPoint(read(), nodeId("lamp"), zero)).toEqual(at(5));

  gesture = tool();
  expect(gesture.preview(drag(10.2))).toBeUndefined();
  const admitted = view;
  expect(gesture.release(drag(10.2))).toBeUndefined();
  expect(read().document).toBe(admitted!.document);
  expect(read().revision).toBe(revision(2));
  expect(read().document.edges).toEqual(original.document.edges);
  expect(constructionPoint(read(), nodeId("lamp"), zero)).toEqual(at(11));
});
