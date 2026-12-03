import { Container, Matrix } from "pixi.js";
import {
  within,
  type Anchor,
  type AttachmentRejected,
  type Attachments,
  type DerivedPose,
  type SpatialPreview,
} from "./attachment";
import {
  endAt,
  makePath,
  movePathControl,
  pathControlPoint,
  PathRejected,
  type PathAt,
  type PathGeometry,
  type PathPoint,
  type PathPolicy,
  type PathSpec,
  type PathControl,
} from "./path-geometry";

export { movePathControl, pathControlPoint } from "./path-geometry";
export type { PathControl } from "./path-geometry";
export type LivePath = Readonly<{ frame: Container }>;
export type Junction = Readonly<{ node: Container }>;
export type LivePathAnchor = Anchor;
export type PathPlacement = Readonly<{ at: PathAt; policy: PathPolicy }>;
export type PathEdit =
  | Readonly<{ kind: "geometry"; path: LivePath; spec: PathSpec }>
  | Readonly<{ kind: "junction"; junction: Junction; position: PathPoint }>
  | Readonly<{ kind: "placement"; anchor: LivePathAnchor; placement: PathPlacement }>;
type Endpoints = Readonly<{ start?: Junction; end?: Junction }>;
type PathState = {
  readonly endpoints: Endpoints;
  geometry: PathGeometry;
};
type JunctionState = { readonly frame: Container; position: PathPoint };
type AnchorState = { readonly path: LivePath; placement: PathPlacement };
type ControlState = { readonly path: LivePath; readonly slot: PathControl };
type ReflowError = PathRejected | AttachmentRejected;
export type PathDescription = Readonly<{
  path: LivePath;
  frame: Container;
  spec: PathSpec;
  endpoints: Endpoints;
  anchors: readonly Readonly<{ node: Container; placement: PathPlacement }>[];
  junctions: readonly Readonly<{ junction: Junction; frame: Container; position: PathPoint }>[];
}>;

const local = { kind: "local" } as const;
const zero = Object.freeze({ x: 0, y: 0 });
const reject = (reason: PathRejected["reason"]) => new PathRejected({ reason });
const finite = ({ x, y }: PathPoint) => Number.isFinite(x) && Number.isFinite(y);
const copyPlacement = ({ at, policy }: PathPlacement): PathPlacement => ({ at: { ...at }, policy });

/** Bridges immutable geometry to World-owned native poses and the existing solve. */
export class Paths {
  private readonly paths = new Map<LivePath, PathState>();
  private readonly junctions = new Map<Junction, JunctionState>();
  private readonly anchors = new Map<LivePathAnchor, AnchorState>();
  private readonly controls = new Map<Container, ControlState>();
  private readonly derived = new Set<Container>();

  constructor(private readonly spatial: Attachments) {}

  isDerived(node: Container) {
    return this.derived.has(node);
  }

  private validFrame(frame: Container) {
    return (
      frame !== this.spatial.root &&
      !frame.destroyed &&
      !this.derived.has(frame) &&
      within(frame, this.spatial.root)
    );
  }

  junction(frame: Container, position: PathPoint): Junction | PathRejected {
    if (!this.validFrame(frame)) return reject("scope");
    if (!finite(position)) return reject("number");
    const node = this.child(frame, { position });
    const junction = Object.freeze({ node });
    this.junctions.set(junction, { frame, position: { ...position } });
    return junction;
  }

  create(frame: Container, spec: PathSpec, endpoints: Endpoints = {}): LivePath | PathRejected {
    if (!this.validFrame(frame)) return reject("scope");
    for (const junction of [endpoints.start, endpoints.end]) {
      if (junction && this.junctions.get(junction)?.frame !== frame) return reject("scope");
    }
    const geometry = this.build(spec, endpoints, new Map());
    if (geometry instanceof PathRejected) return geometry;
    const path = Object.freeze({ frame });
    this.paths.set(path, { geometry, endpoints: { ...endpoints } });
    return path;
  }

  geometry(path: LivePath) {
    return this.paths.get(path)?.geometry;
  }

  /** Read-only authored path inventory; derived nodes still reference their frames. */
  describe(): readonly PathDescription[] {
    return [...this.paths].map(([path, state]) => ({
      path,
      frame: path.frame,
      spec: state.geometry.spec,
      endpoints: { ...state.endpoints },
      anchors: [...this.anchors]
        .filter(([, anchor]) => anchor.path === path)
        .map(([anchor, value]) => ({
          node: anchor.node,
          placement: copyPlacement(value.placement),
        })),
      junctions: [...this.junctions].map(([junction, value]) => ({
        junction,
        frame: value.frame,
        position: { ...value.position },
      })),
    }));
  }

  measure(path: LivePath, space: "local" | "world") {
    const geometry = this.geometry(path);
    if (!geometry || !this.validFrame(path.frame)) return reject("scope");
    if (space === "local") return geometry.in(local);
    const transform = new Matrix();
    // Compose only the transforms under the World root: a camera is not geometry.
    for (let node = path.frame; node !== this.spatial.root; node = node.parent!) {
      node.updateLocalTransform();
      transform.prepend(node.localTransform);
    }
    return geometry.in({ kind: "world", transform });
  }

  anchor(path: LivePath, placement: PathPlacement): LivePathAnchor | PathRejected {
    const geometry = this.geometry(path);
    if (!geometry || !this.validFrame(path.frame)) return reject("scope");
    const pose = this.anchorPose(geometry, placement);
    if (pose instanceof PathRejected) return pose;
    const node = this.child(path.frame, pose);
    const anchor = Object.freeze({ node, scope: path.frame, point: zero });
    this.anchors.set(anchor, { path, placement: copyPlacement(placement) });
    return anchor;
  }

  control(path: LivePath, slot: PathControl): Container | PathRejected {
    const state = this.paths.get(path);
    if (!state || !this.validFrame(path.frame)) return reject("scope");
    if (!("segment" in slot) && state.endpoints[slot.kind]) return reject("scope");
    const position = pathControlPoint(state.geometry.spec, slot);
    if (!position) return reject("geometry");
    const node = this.child(path.frame, { position });
    this.controls.set(node, { path, slot: { ...slot } });
    return node;
  }

  edit(edits: readonly PathEdit[]): ReflowError | undefined {
    const transaction = this.transaction(edits);
    if (transaction instanceof PathRejected || !("apply" in transaction)) return transaction;
    return transaction.apply(edits);
  }

  begin(scope: Container): SpatialPreview<ReflowError> | ReflowError | undefined {
    if (!this.derived.has(scope)) return;
    const frame = scope.parent;
    if (!frame || !this.validFrame(frame)) return reject("scope");
    const start = { x: scope.x, y: scope.y };
    const worldStart = this.spatial.point({ node: scope, scope: frame, point: zero });
    const junction = [...this.junctions.keys()].find(({ node }) => node === scope);
    const anchor = [...this.anchors.keys()].find(({ node }) => node === scope);
    const control = this.controls.get(scope);
    const path = anchor ? this.anchors.get(anchor)!.path : control?.path;
    const geometry = path && this.geometry(path);
    const placement = anchor && this.anchors.get(anchor)!.placement;
    const makeEdit = (point: PathPoint): PathEdit | PathRejected => {
      if (junction) return { kind: "junction", junction, position: point };
      if (control && geometry) {
        const spec = movePathControl(geometry.spec, control.slot, point);
        return spec instanceof PathRejected ? spec : { kind: "geometry", path: control.path, spec };
      }
      if (anchor && placement && geometry) {
        const metric = geometry.in(local);
        if (metric instanceof PathRejected) return metric;
        const sample = metric.closest(point);
        if (sample instanceof PathRejected) return sample;
        const { kind } = placement.at;
        return {
          kind: "placement",
          anchor,
          placement: { policy: placement.policy, at: { kind, value: sample[kind] } },
        };
      }
      return reject("scope");
    };
    const initial = makeEdit(start);
    if (initial instanceof PathRejected) return initial;
    const transaction = this.transaction([initial]);
    if (transaction instanceof PathRejected || !("apply" in transaction)) return transaction;
    return {
      preview: (edit) => {
        if (edit.turn !== undefined || edit.scale !== undefined) return reject("scope");
        const point = edit.translate
          ? frame.toLocal(
              { x: worldStart.x + edit.translate.x, y: worldStart.y + edit.translate.y },
              this.spatial.root,
            )
          : start;
        if (!finite(point)) return reject("transform");
        // A click should not rewrite a wrapped or clamped authored placement.
        if (anchor && (!edit.translate || (!edit.translate.x && !edit.translate.y))) {
          transaction.restore();
          return;
        }
        const next = makeEdit(point);
        return next instanceof PathRejected ? next : transaction.apply([next]);
      },
      restore: transaction.restore,
    };
  }

  /** A path frame or junction frame cannot be dissolved while its paths live. */
  allowsRemoval(subtree: Container): boolean {
    for (const path of this.paths.keys()) if (path.frame === subtree) return false;
    for (const { frame } of this.junctions.values()) if (frame === subtree) return false;
    return true;
  }

  forget(subtree: Container) {
    for (const node of this.derived) if (within(node, subtree)) this.derived.delete(node);
    for (const [path] of this.paths) if (within(path.frame, subtree)) this.paths.delete(path);
    // A junction's child is the junction's optional visual handle. If removed
    // independently, the authored shared endpoint still belongs to its frame.
    for (const [junction, { frame }] of this.junctions) {
      if (within(frame, subtree)) this.junctions.delete(junction);
    }
    for (const [anchor] of this.anchors)
      if (within(anchor.node, subtree)) this.anchors.delete(anchor);
    for (const [node] of this.controls) if (within(node, subtree)) this.controls.delete(node);
  }

  private child(frame: Container, { position, angle }: DerivedPose) {
    const node = new Container({ position, rotation: angle ?? 0 });
    this.derived.add(node);
    return frame.addChild(node);
  }

  private anchorPose(geometry: PathGeometry, placement: PathPlacement): DerivedPose | PathRejected {
    const metric = geometry.in(local);
    if (metric instanceof PathRejected) return metric;
    const sample = metric.sample(placement.at, placement.policy);
    if (sample instanceof PathRejected) return sample;
    return { position: sample.position, angle: Math.atan2(sample.tangent.y, sample.tangent.x) };
  }

  private build(spec: PathSpec, endpoints: Endpoints, moved: ReadonlyMap<Junction, PathPoint>) {
    let candidate = spec;
    if (endpoints.start) {
      candidate = {
        ...candidate,
        start: moved.get(endpoints.start) ?? this.junctions.get(endpoints.start)!.position,
      };
    }
    if (endpoints.end) {
      candidate = endAt(
        candidate,
        moved.get(endpoints.end) ?? this.junctions.get(endpoints.end)!.position,
      );
    }
    return makePath(candidate);
  }

  private transaction(edits: readonly PathEdit[]) {
    const changedPaths = new Map<LivePath, PathGeometry>();
    const changedJunctions = new Map<Junction, PathPoint>();
    const changedPlacements = new Map<LivePathAnchor, PathPlacement>();
    const frames = new Set<Container>();
    const nodes = new Set<Container>();
    const affects = (path: LivePath) => {
      const state = this.paths.get(path);
      if (!state || !this.validFrame(path.frame)) return false;
      changedPaths.set(path, state.geometry);
      frames.add(path.frame);
      return true;
    };
    for (const edit of edits) {
      if (edit.kind === "geometry") {
        if (!affects(edit.path)) return reject("scope");
      } else if (edit.kind === "junction") {
        const state = this.junctions.get(edit.junction);
        if (!state || !this.validFrame(state.frame)) return reject("scope");
        changedJunctions.set(edit.junction, state.position);
        frames.add(state.frame);
        if (!edit.junction.node.destroyed) nodes.add(edit.junction.node);
      } else {
        const state = this.anchors.get(edit.anchor);
        if (!state || !this.validFrame(state.path.frame)) return reject("scope");
        changedPlacements.set(edit.anchor, state.placement);
        frames.add(state.path.frame);
        nodes.add(edit.anchor.node);
      }
    }
    for (const [path, { endpoints }] of this.paths) {
      if (
        (endpoints.start && changedJunctions.has(endpoints.start)) ||
        (endpoints.end && changedJunctions.has(endpoints.end))
      )
        affects(path);
    }
    const anchors = [...this.anchors].filter(
      ([anchor, { path }]) => changedPaths.has(path) || changedPlacements.has(anchor),
    );
    const controls = [...this.controls].filter(([, { path }]) => changedPaths.has(path));
    for (const [anchor] of anchors) nodes.add(anchor.node);
    for (const [node] of controls) nodes.add(node);
    const solve = this.spatial.beginReflow([...frames], [...nodes]);
    if (!("preview" in solve)) return solve;

    return {
      apply: (next: readonly PathEdit[]): ReflowError | undefined => {
        const specs = new Map<LivePath, PathSpec>();
        const junctions = new Map(changedJunctions);
        const placements = new Map(changedPlacements);
        for (const edit of next) {
          if (edit.kind === "geometry") specs.set(edit.path, edit.spec);
          else if (edit.kind === "placement")
            placements.set(edit.anchor, copyPlacement(edit.placement));
          else {
            if (!finite(edit.position)) return reject("number");
            junctions.set(edit.junction, { ...edit.position });
          }
        }
        const geometry = new Map<LivePath, PathGeometry>();
        for (const [path, before] of changedPaths) {
          const built = this.build(
            specs.get(path) ?? before.spec,
            this.paths.get(path)!.endpoints,
            junctions,
          );
          if (built instanceof PathRejected) return built;
          geometry.set(path, built);
        }
        const poses = new Map<Container, DerivedPose>();
        for (const [junction, position] of junctions) {
          if (nodes.has(junction.node)) poses.set(junction.node, { position });
        }
        for (const [anchor, state] of anchors) {
          const pose = this.anchorPose(
            geometry.get(state.path) ?? this.geometry(state.path)!,
            placements.get(anchor) ?? state.placement,
          );
          if (pose instanceof PathRejected) return pose;
          poses.set(anchor.node, pose);
        }
        for (const [node, { path, slot }] of controls) {
          const position = pathControlPoint(geometry.get(path)!.spec, slot);
          if (!position) return reject("geometry");
          poses.set(node, { position });
        }
        const failure = solve.preview(poses);
        if (failure) return failure;
        for (const [path, value] of geometry) this.paths.get(path)!.geometry = value;
        for (const [junction, position] of junctions)
          this.junctions.get(junction)!.position = position;
        for (const [anchor, placement] of placements)
          this.anchors.get(anchor)!.placement = placement;
      },
      restore: () => {
        solve.restore();
        for (const [path, value] of changedPaths) this.paths.get(path)!.geometry = value;
        for (const [junction, position] of changedJunctions)
          this.junctions.get(junction)!.position = position;
        for (const [anchor, placement] of changedPlacements)
          this.anchors.get(anchor)!.placement = placement;
      },
    };
  }
}
