import { worldId } from "./contracts";
import { expect, test } from "bun:test";
import { Container } from "pixi.js";
import { projectLens, type Lens } from "./lens";
import { transformAt, zero } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";
import { WorldNavigation, type Entrance, type WorldScene } from "./world-navigation";

test("anonymous visits own active authority and restore independent Lenses over the same committed World", () => {
  const viewport = { width: 400, height: 240 };
  let lens: Lens = { x: 0, y: 0, zoom: 2 };
  const camera = {
    read: () => lens,
    write: (value: Lens) => {
      lens = value;
    },
    viewport: () => viewport,
    zoomRange: { min: 0.1, max: 8 },
  };
  let touches = 0;
  let ticks = 0;
  const scene = (id: string): WorldScene => ({
    id,
    view: () => ({ container: new Container(), sync: () => {} }),
    tick: () => {
      if (id === "b") ticks++;
    },
    tap: () => {
      touches++;
    },
  });
  const [a, b] = [scene("a"), scene("b")];
  const door = (id: string, source: WorldScene, destination: WorldScene, x: number): Entrance => ({
    id,
    label: id,
    source,
    at: { x, y: 0 },
    radius: 40,
    apertureRadius: 38,
    destination: { world: destination, focus: zero, zoom: 2 },
  });
  const nav = new WorldNavigation(camera, a, [
    door("first", a, b, -35),
    door("second", a, b, 70),
    door("nested", b, b, 0),
  ]);
  const source = {
    ...emptyWorld("b"),
    nodes: [{ id: "item", kind: "fixture", parent: null, pose: transformAt(0, 0) }],
  };
  const execution = WorldExecution.open([source]);
  if (execution instanceof WorldRejected) throw execution;
  nav.observations.bind(worldId("b"), {
    read: () => execution.read(worldId("b")),
    targets: (snapshot) =>
      snapshot.document.nodes.map(({ id }) => ({
        id,
        label: id,
        at: constructionPoint(snapshot, id, zero)!,
        radius: 8,
      })),
  });
  let chrome: string | undefined;
  const detach = nav.observations.preserve(worldId("b"), {
    capture: () => chrome,
    restore: (saved) => {
      chrome = saved;
    },
  });
  const settle = () => {
    nav.tick(0);
    nav.tick(350);
    nav.tick(0);
  };
  const enter = (x: number) => {
    const origin = lens;
    nav.zoom(nav.observations.foreground(), projectLens(lens, viewport, { x, y: 0 }), -1, origin);
    settle();
  };
  const goBack = () => {
    const before = lens;
    camera.write({ ...lens, zoom: 0.8 });
    nav.zoom(nav.observations.foreground(), { x: 200, y: 120 }, 1, before);
    settle();
  };
  const home = nav.observations.foreground();
  enter(-35);
  const primary = nav.observations.foreground();
  const initial = { x: 0, y: 0, zoom: 1 };
  const overview = nav.observations.secondary("overview", initial)!;
  const detail = nav.observations.secondary("detail", initial)!;
  expect(nav.authorize(home, "interact")).toMatchObject({ reason: "inactive" });
  expect(nav.authorize({ ...primary }, "entrance")).toMatchObject({ reason: "foreign" });
  expect(nav.authorize(overview, "interact")).toMatchObject({ reason: "read-only" });
  expect(nav.tap(overview, { x: 380, y: 120 })).toMatchObject({ reason: "read-only" });
  expect(
    nav.focus(overview, { world: "b", kind: "object", id: "item" }, () => {
      throw new Error("A denied Lens cannot invoke the foreground resolver");
    }),
  ).toMatchObject({ reason: "read-only" });
  expect(nav.zoom(overview, projectLens(lens, viewport, zero), -1, lens)).toMatchObject({
    reason: "read-only",
  });
  expect(touches).toBe(0);
  nav.tap(primary, { x: 380, y: 120 });
  expect(touches).toBe(1);
  const priorTick = ticks;
  nav.tick(16);
  expect(ticks - priorTick).toBe(1);
  overview.inspect({ x: 200, y: 120 }, viewport);
  overview.pan({ x: 10, y: 15 });
  overview.toggleGlyph();
  chrome = "source settings";
  const captured = overview.snapshot();
  expect(captured.selected).toBe("item");
  expect(detail.snapshot().selected).toBeUndefined();
  expect(primary.readWorld()).toBe(overview.readWorld());
  expect(detail.readWorld()).toBe(overview.readWorld());
  const sourceLens = lens;
  enter(0);
  expect(nav.snapshot().visits).toHaveLength(2);
  expect(nav.authorize(primary, "entrance")).toMatchObject({ reason: "inactive" });
  overview.pan({ x: 900, y: 0 });
  const nested = nav.observations.secondary("overview", initial)!;
  expect(nested).not.toBe(overview);
  expect(nested.readWorld()).toBe(overview.readWorld());
  expect(nested.snapshot().selected).toBeUndefined();
  expect(chrome).toBeUndefined();
  const prepared = execution.prepareRestore(worldId("b"), JSON.stringify(emptyWorld("b")));
  if (prepared instanceof WorldRejected) throw prepared;
  const committed = execution.commit(prepared);
  if (committed instanceof WorldRejected) throw committed;
  expect(nested.readWorld()).toBe(committed[0]);
  expect(overview.readWorld()).toBe(committed[0]);
  goBack();
  expect(lens).toEqual(sourceLens);
  expect(nav.observations.foreground()).toBe(primary);
  expect(nav.observations.secondary("overview", initial)).toBe(overview);
  expect(overview.snapshot()).toEqual({ ...captured, selected: undefined });
  expect(chrome).toBe("source settings");
  goBack();
  expect(nav.observations.foreground()).toBe(home);
  enter(70);
  expect(nav.observations.secondary("overview", initial)?.snapshot().lens).toEqual(initial);
  expect(nav.observations.foreground().readWorld()).toBe(committed[0]);
  expect(chrome).toBeUndefined();
  detach();
  nav.root.destroy({ children: true });
});
