import { worldId } from "./contracts";
import { createNavigation, type NavigationActor } from "./navigation-chart";
import { Data } from "effect";
import { Container, Graphics, Text, type PointData } from "pixi.js";
import { within } from "./attachment";
import { lensAt, projectLens, unprojectLens, type Lens, type Viewport } from "./lens";
import {
  createObservationSessions,
  type ObservationAccess,
  type WorldInteraction,
} from "./observation-session";
import { FocusRejected, focusSpatialTarget, type TargetBounds } from "./spatial-focus";
import type { CameraPort } from "./world";

export const ENTRY_COVERAGE = 0.5;
const RETURN_RATIO = 0.72;
const PREVIEW_ZOOM_RATIO = 0.19;
const HANDOFF_MS = 300;
const ORIGIN = { x: 0, y: 0 };

export type WorldView = Readonly<{ container: Container; sync: () => void }>;

/**
 * `live` advances every frame. `entered` advances only while this scene is the
 * semantic active visit target; previews and other observations never tick it.
 */
export type WorldTickPolicy = "live" | "entered";

/** One construction owns its state. Views only draw that state. */
export type WorldScene = Readonly<{
  id: string;
  view: (kind?: "foreground" | "preview") => WorldView;
  tick: (deltaMS: number) => void;
  tap: (at: PointData) => void;
  tickPolicy?: WorldTickPolicy;
}>;

export type Entrance = Readonly<{
  id: string;
  label: string;
  source: WorldScene;
  at: PointData;
  radius: number;
  apertureRadius: number;
  destination: Readonly<{ world: WorldScene; focus: PointData; zoom: number }>;
  /** The native source object whose current pose anchors this aperture. */
  object?: Container;
  /** An explicit local point on the object; omitted means its local origin. */
  point?: PointData;
}>;

export type EntranceInput = Omit<Entrance, "at" | "object"> & Readonly<{ object: Container }>;

export type EntranceRejection =
  | "unknown-world"
  | "invalid-reference"
  | "foreign-reference"
  | "missing-reference"
  | "duplicate-entrance"
  | "invalid-parameters"
  | "unreachable"
  | "not-active"
  | "not-selected"
  | "busy";

export class EntranceRejected extends Data.TaggedError("EntranceRejected")<{
  readonly reason: EntranceRejection;
}> {}

type Aperture = Readonly<{
  entrance: Entrance;
  view: WorldView;
  pod: Container;
  backing: Graphics;
  mask: Graphics;
  rim: Graphics;
  label: Text;
}>;
type Visit = Readonly<{
  aperture: Aperture;
  observation: ReturnType<ReturnType<typeof createObservationSessions>["frame"]>;
  sourceLens: Lens;
  destinationLens: Lens;
  returnZoom: number;
}>;
type Handoff = {
  readonly kind: "enter" | "return";
  readonly visit: Visit;
  readonly before: Lens;
  readonly following: readonly Container[];
  readonly innerApertures: readonly Aperture[];
  elapsed?: number;
};

const mix = (from: number, to: number, t: number) => (t === 1 ? to : from + (to - from) * t);
const reachesCoverage = (radius: number, { width, height }: Viewport) =>
  radius * 2 >= ENTRY_COVERAGE * Math.min(width, height);

function between(from: Lens, to: Lens, t: number): Lens {
  return { x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), zoom: mix(from.zoom, to.zoom, t) };
}

/** Convert the authored object-local point to the source World's coordinates. */
export function nativeAnchor(root: Container, object: Container, point = ORIGIN): PointData {
  return root.toLocal(point, object);
}

function makeAperture(entrance: Entrance, at: PointData): Aperture {
  const { apertureRadius: radius } = entrance;
  const pod = new Container({ label: entrance.id, position: at, eventMode: "none" });
  // A preview draws only the destination's base construction; following the
  // entrance graph here would recurse forever.
  const view = entrance.destination.world.view("preview");
  const clip = new Container();
  const backing = new Graphics().circle(0, 0, radius).fill(0x121819);
  const mask = new Graphics({ label: "World aperture" }).circle(0, 0, radius).fill(0xffffff);
  clip.addChild(backing, view.container);
  clip.mask = mask;
  pod.addChild(mask, clip);
  const rim = new Graphics()
    .circle(0, 0, radius)
    .stroke({ color: 0xefbc7c, width: 3 })
    .circle(0, 0, radius + 6)
    .stroke({ color: 0x6fae8f, width: 1, alpha: 0.7 });
  const label = new Text({
    text: entrance.label,
    anchor: 0.5,
    style: { fontFamily: "monospace", fontSize: 13, fill: 0xefbc7c, letterSpacing: 2 },
  });
  label.position.set(0, entrance.apertureRadius + 12);
  pod.addChild(rim, label);
  const aperture = { entrance, view, pod, backing, mask, rim, label };
  rest(aperture);
  return aperture;
}

function rest({ entrance, view, backing, mask, rim, label }: Aperture): void {
  const { focus, zoom } = entrance.destination;
  const scale = zoom * PREVIEW_ZOOM_RATIO;
  view.container.scale.set(scale);
  view.container.position.set(-focus.x * scale, -focus.y * scale);
  backing.scale.set(1);
  mask.scale.set(1);
  rim.scale.set(1);
  rim.alpha = label.alpha = 1;
}

function visitSnapshot({ aperture, sourceLens, destinationLens, returnZoom }: Visit) {
  const { entrance } = aperture;
  return {
    entrance: entrance.id,
    sourceWorld: entrance.source.id,
    destinationWorld: entrance.destination.world.id,
    sourceLens: { ...sourceLens },
    destinationLens: { ...destinationLens },
    returnZoom,
  } as const;
}

/** A single camera follows the visit path; entrance references do not own Worlds. */
export class WorldNavigation {
  readonly root = new Container();
  private readonly worlds = new Map<WorldScene, WorldView>();
  private readonly apertures: Aperture[] = [];
  private readonly chart: NavigationActor<Visit> = createNavigation<Visit>();
  private readonly sessions: ReturnType<typeof createObservationSessions>;
  readonly observations: ReturnType<typeof createObservationSessions>["observations"];
  /** Transient Pixi handoff payload; semantic phase and stack live in the chart. */
  private pending: Handoff | undefined;

  constructor(
    private readonly camera: CameraPort,
    private readonly home: WorldScene,
    entrances: readonly Entrance[],
    extraWorlds: readonly WorldScene[] = [],
  ) {
    this.sessions = createObservationSessions(worldId(home.id));
    this.observations = this.sessions.observations;
    const scenes = new Set([
      home,
      ...entrances.flatMap(({ source, destination }) => [source, destination.world]),
      ...extraWorlds,
    ]);
    for (const world of scenes) {
      for (const mounted of this.worlds.keys()) {
        if (mounted !== world && mounted.id === world.id) {
          throw new Error(`Duplicate mounted World id: ${world.id}`);
        }
      }
      const view = world.view();
      view.container.visible = world === home;
      this.root.addChild(view.container);
      this.worlds.set(world, view);
    }
    for (const entrance of entrances) {
      const aperture = makeAperture(entrance, entrance.at);
      this.rootOf(entrance.source).addChild(aperture.pod);
      this.apertures.push(aperture);
    }
    this.syncViews();
  }

  private get visits(): readonly Visit[] {
    return this.chart.getSnapshot().context.visits;
  }

  private get active(): WorldScene {
    return this.visits.at(-1)?.aperture.entrance.destination.world ?? this.home;
  }

  get activeWorld(): WorldScene {
    return this.active;
  }

  get transitioning(): boolean {
    return this.chart.getSnapshot().context.handoff !== undefined;
  }

  authorize(observer: ObservationAccess, action: WorldInteraction) {
    return this.sessions.authorize(observer, action);
  }

  focus(observer: ObservationAccess, target: unknown, lookup: TargetBounds) {
    return (
      this.authorize(observer, "interact") ??
      (this.transitioning ? new FocusRejected({ reason: "busy" }) : undefined) ??
      focusSpatialTarget(this.camera, this.active.id, target, lookup)
    );
  }

  get entranceIds(): readonly string[] {
    return this.apertures.map(({ entrance }) => entrance.id);
  }

  worldRoots(): readonly Container[] {
    return [...this.worlds.values()].map(({ container }) => container);
  }

  hasEntrance(id: string): boolean {
    return this.apertures.some(({ entrance }) => entrance.id === id && this.anchorOf(entrance));
  }

  /** Screen-space projection for trusted input and UI, not an interaction authority. */
  entrancePoint(id: string): PointData | undefined {
    const aperture = this.apertures.find(({ entrance }) => entrance.id === id);
    const anchor = aperture && this.anchorOf(aperture.entrance);
    return anchor ? projectLens(this.camera.read(), this.camera.viewport(), anchor) : undefined;
  }

  rootOf(world: WorldScene): Container {
    return this.worlds.get(world)!.container;
  }

  /**
   * Admit one ordinary native object as an entrance. Every check runs before
   * the aperture or any World membership mutates, so a rejection is atomic.
   */
  checkEntrance(input: EntranceInput, replacing?: string): Entrance | EntranceRejected {
    if (this.transitioning) return new EntranceRejected({ reason: "busy" });
    const sourceRoot = this.worlds.get(input.source)?.container;
    const destinationRoot = this.worlds.get(input.destination.world)?.container;
    if (!sourceRoot || !destinationRoot) {
      return new EntranceRejected({ reason: "unknown-world" });
    }
    if (
      !(input.object instanceof Container) ||
      input.object === sourceRoot ||
      this.apertures.some(({ pod }) => within(input.object, pod))
    ) {
      return new EntranceRejected({ reason: "invalid-reference" });
    }
    if (
      this.apertures.some(
        ({ entrance }) =>
          entrance.id !== replacing &&
          (entrance.id === input.id || entrance.object === input.object),
      )
    ) {
      return new EntranceRejected({ reason: "duplicate-entrance" });
    }
    if (input.object.destroyed || !input.object.parent) {
      return new EntranceRejected({ reason: "missing-reference" });
    }
    if (!within(input.object, sourceRoot)) {
      for (const [world, view] of this.worlds) {
        if (world !== input.source && within(input.object, view.container)) {
          return new EntranceRejected({ reason: "foreign-reference" });
        }
      }
      return new EntranceRejected({ reason: "missing-reference" });
    }
    const { radius, apertureRadius } = input;
    const { focus, zoom } = input.destination;
    const { min, max } = this.camera.zoomRange;
    if (
      input.id.length === 0 ||
      input.label.length === 0 ||
      !Number.isFinite(radius) ||
      radius <= 0 ||
      !Number.isFinite(apertureRadius) ||
      apertureRadius <= 0 ||
      apertureRadius > radius ||
      !Number.isFinite(focus.x) ||
      !Number.isFinite(focus.y) ||
      !Number.isFinite(zoom) ||
      zoom > max ||
      zoom * RETURN_RATIO < min
    ) {
      return new EntranceRejected({ reason: "invalid-parameters" });
    }
    const at = nativeAnchor(sourceRoot, input.object, input.point);
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y)) {
      return new EntranceRejected({ reason: "invalid-parameters" });
    }
    if (!reachesCoverage(radius * max, this.camera.viewport())) {
      return new EntranceRejected({ reason: "unreachable" });
    }
    return {
      ...input,
      at,
      point: input.point && { ...input.point },
      destination: { ...input.destination, focus: { ...focus } },
    };
  }

  admitEntrance(input: EntranceInput): Entrance | EntranceRejected {
    const entrance = this.checkEntrance(input);
    if (entrance instanceof EntranceRejected) return entrance;
    const aperture = makeAperture(entrance, entrance.at);
    this.rootOf(input.source).addChild(aperture.pod);
    this.apertures.push(aperture);
    this.syncViews();
    return entrance;
  }

  canRemoveEntrance(id: string) {
    return !this.transitioning && !this.visits.some(({ aperture }) => aperture.entrance.id === id);
  }

  removeEntrance(id: string): boolean {
    if (!this.canRemoveEntrance(id)) return false;
    const index = this.apertures.findIndex(({ entrance }) => entrance.id === id);
    if (index >= 0) {
      const [removed] = this.apertures.splice(index, 1);
      removed!.pod.destroy({ children: true });
    }
    return true;
  }

  snapshot() {
    const top = this.visits.at(-1);
    return {
      active: this.active.id,
      lens: this.camera.read(),
      transition: this.chart.getSnapshot().context.handoff?.kind,
      activeVisit: top && visitSnapshot(top),
      visits: this.visits.map(visitSnapshot),
    } as const;
  }

  private anchorOf(entrance: Entrance): PointData | undefined {
    if (!entrance.object) return entrance.at;
    const { object } = entrance;
    const root = this.rootOf(entrance.source);
    if (
      object.destroyed ||
      !within(object, root) ||
      this.apertures.some(({ pod }) => within(object, pod))
    ) {
      return;
    }
    const at = nativeAnchor(root, object, entrance.point);
    if (Number.isFinite(at.x) && Number.isFinite(at.y)) return at;
  }

  private orderedApertures(world: WorldScene): Aperture[] {
    const root = this.rootOf(world);
    return this.apertures
      .filter(({ entrance, pod }) => entrance.source === world && pod.parent === root)
      .sort((a, b) => root.getChildIndex(a.pod) - root.getChildIndex(b.pod));
  }

  zoom(observer: ObservationAccess, at: PointData, delta: number, before: Lens) {
    const rejected = this.authorize(observer, "entrance");
    if (rejected) return rejected;
    if (this.transitioning) return;
    const lens = this.camera.read();
    if (delta < 0) {
      const viewport = this.camera.viewport();
      const target = this.targetAt(at, lens);
      if (!target || !reachesCoverage(target.aperture.entrance.radius * lens.zoom, viewport))
        return;
      const { aperture, center } = target;
      const { focus, zoom } = aperture.entrance.destination;
      const destinationLens = lensAt(focus, center, viewport, zoom);
      this.present(
        "enter",
        {
          aperture,
          sourceLens: { ...lens },
          destinationLens,
          returnZoom: zoom * RETURN_RATIO,
          observation: this.sessions.frame(worldId(aperture.entrance.destination.world.id)),
        },
        before,
      );
    } else if (delta > 0) {
      const visit = this.visits.at(-1);
      if (visit && lens.zoom <= visit.returnZoom) this.present("return", visit, before);
    }
  }

  /** Returns the blocked preview target for proof diagnostics; it never receives input. */
  tap(observer: ObservationAccess, at: PointData) {
    const rejected = this.authorize(observer, "interact");
    if (rejected) return rejected;
    if (this.transitioning) return;
    const lens = this.camera.read();
    const preview = this.targetAt(at, lens);
    if (preview) return preview.aperture.entrance.destination.world;
    this.active.tap(unprojectLens(lens, this.camera.viewport(), at));
    this.syncViews();
  }

  tick(deltaMS: number): void {
    const delta = Math.max(0, deltaMS);
    // The visit stack, not a view's visibility, is the semantic active World.
    // A scene ticks once regardless of how many previews observe it.
    const active = this.active;
    for (const world of this.worlds.keys()) {
      if (world.tickPolicy === "entered" && world !== active) continue;
      world.tick(delta);
    }
    // Synchronize native geometry and aperture positions before painting the
    // projection that will actually be rendered this frame.
    const entryAnchorValid = this.syncViews();
    const handoff = this.pending;
    if (handoff) {
      if (handoff.kind === "enter" && !entryAnchorValid) {
        this.finish(handoff, "cancel");
      } else if (handoff.elapsed === undefined) {
        // Present the initial projection for a rendered frame.
        handoff.elapsed = 0;
        this.paint(handoff, 0);
      } else if (handoff.elapsed < HANDOFF_MS) {
        handoff.elapsed = Math.min(HANDOFF_MS, handoff.elapsed + delta);
        const t = handoff.elapsed / HANDOFF_MS;
        this.paint(handoff, t * t * (3 - 2 * t));
      } else {
        // The final clipped frame has rendered at the matching projection.
        this.finish(handoff);
      }
    }
  }

  private targetAt(at: PointData, lens: Lens) {
    const viewport = this.camera.viewport();
    let halo: { aperture: Aperture; center: PointData } | undefined;
    for (const aperture of this.orderedApertures(this.active).reverse()) {
      const anchor = this.anchorOf(aperture.entrance);
      if (!anchor) continue;
      const center = projectLens(lens, viewport, anchor);
      const distance = Math.hypot(at.x - center.x, at.y - center.y);
      // A forgiving trigger margin must not steal a point on a visible aperture.
      if (distance <= aperture.entrance.apertureRadius * lens.zoom) return { aperture, center };
      if (distance <= aperture.entrance.radius * lens.zoom) halo ??= { aperture, center };
    }
    return halo;
  }

  private present(kind: Handoff["kind"], visit: Visit, before: Lens): void {
    const { aperture } = visit;
    const { source, destination } = aperture.entrance;
    const root = this.rootOf(source);
    const following = root.children.slice(root.getChildIndex(aperture.pod) + 1);
    // During a swap the moving aperture must include everything the
    // destination draws, including its own ordinary entrances. Add exactly
    // one layer of shallow apertures, without expanding the reference graph.
    const innerApertures = this.orderedApertures(destination.world).map(({ entrance, pod }) => {
      const inner = makeAperture(entrance, pod.position);
      this.syncAperture(inner);
      aperture.view.container.addChild(inner.pod);
      return inner;
    });
    const handoff = { kind, visit, before, following, innerApertures };
    this.pending = handoff;
    this.chart.send(
      kind === "enter" ? { type: "BEGIN_ENTER", visit } : { type: "BEGIN_RETURN", visit },
    );
    root.setChildIndex(aperture.pod, root.children.length - 1);
    this.syncAperture(aperture, true);
    this.paint(handoff, 0);
    root.visible = true;
    if (destination.world !== source) this.rootOf(destination.world).visible = false;
    this.sessions.suspend();
  }

  private paint({ kind, visit, before, innerApertures }: Handoff, t: number): void {
    const viewport = this.camera.viewport();
    const { entrance, view, pod, backing, mask, rim, label } = visit.aperture;
    const entering = kind === "enter";
    const openness = entering ? t : 1 - t;
    const sourceLens = entering ? between(before, visit.sourceLens, t) : visit.sourceLens;
    const center = projectLens(sourceLens, viewport, pod.position);
    const { focus, zoom } = entrance.destination;
    const previewZoom = zoom * PREVIEW_ZOOM_RATIO * sourceLens.zoom;
    const destinationLens = entering
      ? t === 1
        ? visit.destinationLens
        : lensAt(focus, center, viewport, mix(previewZoom, zoom, t))
      : between(before, lensAt(focus, center, viewport, previewZoom), t);
    const destinationFocus = projectLens(destinationLens, viewport, focus);
    const localZoom = destinationLens.zoom / sourceLens.zoom;
    view.container.scale.set(localZoom);
    view.container.position.set(
      (destinationFocus.x - center.x) / sourceLens.zoom - focus.x * localZoom,
      (destinationFocus.y - center.y) / sourceLens.zoom - focus.y * localZoom,
    );
    const baseRadius = entrance.apertureRadius * sourceLens.zoom;
    const farthestCorner = Math.hypot(
      Math.max(Math.abs(center.x), Math.abs(viewport.width - center.x)),
      Math.max(Math.abs(center.y), Math.abs(viewport.height - center.y)),
    );
    const coverRadius = Math.max(baseRadius, farthestCorner + 8);
    const apertureScale = mix(baseRadius, coverRadius, openness) / baseRadius;
    backing.scale.set(apertureScale);
    mask.scale.set(apertureScale);
    rim.scale.set(apertureScale);
    rim.alpha = label.alpha = 1 - openness;
    for (const { pod } of innerApertures) pod.alpha = openness;
    this.camera.write(sourceLens);
  }

  private finish(
    { kind, visit, before, following, innerApertures }: Handoff,
    outcome: "commit" | "cancel" = "commit",
  ): void {
    const { aperture } = visit;
    const { entrance } = aperture;
    this.chart.send(outcome === "cancel" ? { type: "CANCEL" } : { type: "COMMIT" });
    if (outcome === "cancel") {
      this.camera.write(before);
    } else if (kind === "enter") {
      this.camera.write(visit.destinationLens);
    } else {
      this.camera.write(visit.sourceLens);
    }
    const root = this.rootOf(entrance.source);
    root.visible = this.active === entrance.source;
    this.rootOf(entrance.destination.world).visible = this.active === entrance.destination.world;
    for (const { pod } of innerApertures) pod.destroy({ children: true });
    rest(aperture);
    // Restore the order relative to surviving siblings, not a stale index.
    const next = following.find((node) => node.parent === root);
    if (next) {
      const index = root.getChildIndex(next);
      root.setChildIndex(aperture.pod, index - Number(root.getChildIndex(aperture.pod) < index));
    }
    this.pending = undefined;
    aperture.pod.visible = this.anchorOf(entrance) !== undefined;
    this.sessions.resume(this.visits.at(-1)?.observation ?? this.sessions.home);
  }

  private syncAperture({ entrance, pod, view }: Aperture, forceVisible = false): boolean {
    const anchor = this.anchorOf(entrance);
    pod.visible = anchor !== undefined || forceVisible;
    // A completed visit can unwind through its last valid aperture even if
    // the source object is no longer there. It won't be targetable again.
    if (anchor) pod.position.copyFrom(anchor);
    if (pod.visible) view.sync();
    return anchor !== undefined;
  }

  private syncViews(): boolean {
    for (const { sync } of this.worlds.values()) sync();
    const moving = this.pending?.visit.aperture;
    let movingAnchorValid = false;
    for (const aperture of this.apertures) {
      const anchorValid = this.syncAperture(aperture, aperture === moving);
      if (aperture === moving) movingAnchorValid = anchorValid;
    }
    for (const aperture of this.pending?.innerApertures ?? []) this.syncAperture(aperture);
    return movingAnchorValid;
  }
}
