import { Schema } from "effect";
import type { DriverEdit } from "./constraints";
import type {
  Candidate,
  ReviewedOperation,
  OpenReview,
  ReviewedAuthoring,
  OperationValues,
  ReviewedWorldAuthoring,
  Feasibility,
} from "./authoring";
import type { ReviewedConstruction, ReviewedWorlds } from "./authoring-review";
import {
  captureCollective,
  collectiveChanges,
  collectivePivot,
  defaultCollectivePivot,
  type CollectiveCapture,
  type CollectiveIntent,
  type CollectivePivot,
  type CollectiveScope,
} from "./collective-transform";
import type { WorldId } from "./contracts";
import { PointSchema } from "./spatial-affine";
import type { Affine, Point } from "./spatial-affine";
import type { Construction, AuthoringEdit } from "./world-construction";
import { WorldRejected } from "./world-document";
import type { WorldReadRevision, WorldSnapshot } from "./world-execution";

const Rules = Schema.Struct({
  enter: Schema.Finite,
  leave: Schema.Finite,
  guides: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      at: PointSchema,
      priority: Schema.Finite,
    }),
  ),
});

export type SnapRules = typeof Rules.Type;
type Guide = SnapRules["guides"][number];

export function defineSnapRules(rules: SnapRules): SnapRules {
  const result = Schema.decodeResult(Rules)(rules, { onExcessProperty: "error" });
  if (
    result._tag === "Failure" ||
    !(rules.enter > 0 && rules.leave >= rules.enter) ||
    new Set(rules.guides.map(({ id }) => id)).size !== rules.guides.length
  )
    throw new Error("Invalid authored snap guides"); // Source-authored configuration, not a user input.
  return result.success;
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const same = (a: Point | undefined, b: Point | undefined) =>
  !!a && !!b && a.x === b.x && a.y === b.y;

/** Identity breaks exact ties; a latched guide wins until its separate leave threshold. */
export function chooseSnap(rules: SnapRules, point: Point, latched?: string) {
  const active = rules.guides.find(({ id }) => id === latched);
  if (active && distance(active.at, point) <= rules.leave) return active;
  let best: Guide | undefined;
  let gap = Infinity;
  for (const guide of rules.guides) {
    const current = distance(guide.at, point);
    if (current > rules.enter) continue;
    if (
      !best ||
      guide.priority > best.priority ||
      (guide.priority === best.priority &&
        (current < gap || (current === gap && guide.id < best.id)))
    ) {
      best = guide;
      gap = current;
    }
  }
  return best;
}

export type ProjectedGrab = Readonly<{
  preview: (edit: DriverEdit) => WorldRejected | undefined;
  release: (edit: DriverEdit) => WorldRejected | undefined;
  restore: () => void;
}>;

type PreviewInput = Readonly<{
  base: WorldSnapshot;
  review: OpenReview;
}>;
const sameEdit = (a: DriverEdit | undefined, b: DriverEdit) =>
  a !== undefined &&
  a.translate?.x === b.translate?.x &&
  a.translate?.y === b.translate?.y &&
  a.turn === b.turn &&
  a.scale === b.scale;
const neutral = (edit: DriverEdit) =>
  (edit.translate?.x ?? 0) === 0 &&
  (edit.translate?.y ?? 0) === 0 &&
  (edit.turn ?? 0) === 0 &&
  (edit.scale ?? 1) === 1;

/** The Pixi lease owns restore. Only the last offered sample can be released. */
function projectedGrab(
  { base, review: open }: PreviewInput,
  stage: (edit: DriverEdit) => Candidate | WorldRejected | undefined,
  paint: (view?: Construction, failed?: WorldRejected) => void,
): ProjectedGrab {
  const review = open(base);
  const world = base.document.id;
  let last: DriverEdit | undefined;
  let ticket: ReviewedConstruction | undefined;
  let failure: WorldRejected | undefined;
  const clear = (error?: WorldRejected) => {
    review.clear();
    ticket = undefined;
    failure = error;
    paint(undefined, error);
    return error;
  };
  return {
    preview(edit) {
      const unavailable = review.available();
      if (unavailable) return clear(unavailable);
      if (sameEdit(last, edit)) return failure;
      last = edit;
      const next = review.preview(() => stage(edit));
      if (!next || next instanceof WorldRejected) return clear(next);
      ticket = next;
      failure = undefined;
      paint(next.view);
    },
    release(edit) {
      const unavailable = review.available();
      const error =
        unavailable ??
        (!last && neutral(edit)
          ? undefined
          : sameEdit(last, edit)
            ? failure
            : new WorldRejected({
                world,
                reason: "stale",
                detail: "Release after the new preview is visible.",
              }));
      if (error || !ticket) {
        review.cancel();
        return clear(error);
      }
      const result = review.confirm(ticket);
      return clear(result);
    },
    restore() {
      if (review.cancel()) clear();
    },
  };
}

/** The consumer maps a driver to a trusted World edit, never to release policy. */
export function openProjectedEdit(
  input: PreviewInput &
    Readonly<{
      authoring: ReviewedAuthoring;
      edit: (base: Construction, edit: DriverEdit) => AuthoringEdit | WorldRejected;
      paint: (view?: Construction) => void;
    }>,
) {
  const { base, authoring } = input;
  return projectedGrab(
    input,
    (edit) => {
      if (neutral(edit)) return;
      const change = input.edit(base, edit);
      if (change instanceof WorldRejected) return change;
      return authoring.stageEdits([change], base);
    },
    input.paint,
  );
}

type ToolInput = PreviewInput &
  Readonly<{
    operation: ReviewedOperation;
    origin: Point;
    rules: SnapRules;
    bind: (point: Point) => OperationValues;
    paint: (view?: Construction, guide?: Guide, failed?: WorldRejected) => void;
    mapDelta?: (delta: Point) => Point;
  }>;

/** One candidate per pointer lease. The host owns the gesture and disposes it on scope exit. */
export function openSpatialTool(input: ToolInput) {
  const { base, origin, rules, operation, paint } = input;
  const world = base.document.id;
  let guide: Guide | undefined;
  return projectedGrab(
    input,
    (edit) => {
      const delta = edit.translate;
      if (!delta || edit.turn !== undefined || edit.scale !== undefined)
        return new WorldRejected({
          world,
          reason: "operation",
          detail: "Drag this handle to position it.",
        });
      const shift = input.mapDelta?.(delta) ?? delta;
      const desired = { x: origin.x + shift.x, y: origin.y + shift.y };
      if (same(desired, origin)) {
        guide = undefined;
        return;
      }
      guide = chooseSnap(rules, desired, guide?.id);
      const point = guide?.at ?? desired;
      return operation.stage(input.bind(point), base);
    },
    (view, failed) => paint(view, view ? guide : undefined, failed),
  );
}

export type CollectiveHandle = Readonly<{ kind: CollectiveIntent["kind"]; pivot: Point }>;
const collectiveCapabilities = Object.freeze([
  Object.freeze({ id: "spatial.collective.translate", version: 1, kind: "translate" }),
  Object.freeze({ id: "spatial.collective.rotate", version: 1, kind: "rotate" }),
  Object.freeze({ id: "spatial.collective.scale", version: 1, kind: "scale" }),
] as const);
export type CollectiveCapability = (typeof collectiveCapabilities)[number] &
  (
    | Readonly<{ availability: "available" }>
    | Readonly<{ availability: "unavailable"; cause: WorldRejected }>
  );

/** Semantic controls share one captured basis and one reviewed publication lease. */
export function openCollectiveTool(
  input: Readonly<{
    authoring: ReviewedWorldAuthoring;
    pivot?: CollectivePivot;
  }> &
    (
      | Readonly<{
          bases: readonly WorldSnapshot[];
          scopes: readonly CollectiveScope[];
          worldToFrame?: ReadonlyMap<WorldId, Affine>;
        }>
      | Readonly<{ capture: CollectiveCapture }>
    ),
) {
  let bases: readonly WorldSnapshot[];
  if ("capture" in input) bases = input.capture.bases;
  else bases = Object.freeze([...input.bases]);
  const review = input.authoring.review(bases);
  const unavailable = review.available();
  if (unavailable) return unavailable;
  let capture: CollectiveCapture | WorldRejected;
  if ("capture" in input) capture = input.capture;
  else capture = captureCollective(bases, input.scopes, input.worldToFrame);
  if (capture instanceof WorldRejected) return capture;
  const at = collectivePivot(capture, input.pivot ?? defaultCollectivePivot);
  if (at instanceof WorldRejected) return at;
  let pivot = at;
  let preflight: Readonly<{ command: string; sources: readonly WorldReadRevision[] }> | undefined;
  const requirements = capture.drivers.map(({ world, id }) => ({ world, nodes: [id] }));
  return Object.freeze({
    handles: (): readonly CollectiveHandle[] =>
      Object.freeze([...collectiveCapabilities.map(({ kind }) => Object.freeze({ kind, pivot }))]),
    discover(): readonly CollectiveCapability[] {
      const denied = input.authoring.checkAvailability(requirements);
      return Object.freeze(
        collectiveCapabilities.map((capability): CollectiveCapability => {
          if (denied)
            return Object.freeze({ ...capability, availability: "unavailable", cause: denied });
          return Object.freeze({ ...capability, availability: "available" });
        }),
      );
    },
    preflight(intent: CollectiveIntent): Feasibility | Readonly<{ kind: "no-change" }> {
      const unavailable = review.available();
      if (unavailable) return { kind: "blocked", cause: unavailable };
      const changes = collectiveChanges(capture, pivot, intent);
      if (changes instanceof WorldRejected) return { kind: "blocked", cause: changes };
      if (!changes.length) return { kind: "no-change" };
      const result = input.authoring.preflight(changes, bases);
      if (result.kind === "feasible")
        preflight = { command: JSON.stringify(changes), sources: result.sources };
      return result;
    },
    adjustPivot(adjustment: CollectivePivot) {
      const unavailable = review.available();
      review.clear();
      if (unavailable) return unavailable;
      const next = collectivePivot(capture, adjustment);
      if (next instanceof WorldRejected) return next;
      pivot = next;
      preflight = undefined;
      return pivot;
    },
    preview(intent: CollectiveIntent) {
      const unavailable = review.available();
      if (unavailable) {
        review.clear();
        return unavailable;
      }
      const changes = collectiveChanges(capture, pivot, intent);
      if (changes instanceof WorldRejected) {
        review.clear();
        return changes;
      }
      if (!changes.length) {
        review.clear();
        return;
      }
      if (preflight?.command === JSON.stringify(changes))
        return review.preview(changes, preflight.sources);
      return review.preview(changes);
    },
    confirm: (ticket: ReviewedWorlds | undefined) => review.confirm(ticket),
    cancel: () => review.cancel(),
  });
}

type CollectiveTool = Exclude<ReturnType<typeof openCollectiveTool>, WorldRejected>;

/** Adapt an admitted lease to the collective review without restaging on release. */
export function bindCollectiveGesture(
  tool: CollectiveTool,
  map: (edit: DriverEdit) => CollectiveIntent,
  paint: (ticket?: ReviewedWorlds, error?: WorldRejected) => void,
  published: () => void,
): ProjectedGrab {
  let last: DriverEdit | undefined;
  let result: ReviewedWorlds | WorldRejected | undefined;
  const clear = () => {
    tool.cancel();
    paint();
  };
  return {
    preview(edit) {
      if (!sameEdit(last, edit)) {
        last = edit;
        result = tool.preview(map(edit));
        if (result instanceof WorldRejected) paint(undefined, result);
        else paint(result);
      }
      if (result instanceof WorldRejected) return result;
    },
    release(edit) {
      if (!sameEdit(last, edit)) {
        clear();
        if (neutral(edit) && !last) return;
        const error = new WorldRejected({
          world: "",
          reason: "stale",
          detail: "Endpoint was not previewed",
        });
        paint(undefined, error);
        return error;
      }
      if (result instanceof WorldRejected) {
        clear();
        return result;
      }
      if (!result) {
        clear();
        return;
      }
      const error = tool.confirm(result);
      if (error instanceof WorldRejected) {
        paint(undefined, error);
        return error;
      }
      paint();
      published();
    },
    restore: clear,
  };
}
