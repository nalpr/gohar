import { lensAt, unprojectLens, type Lens, type Viewport } from "./lens";
import type { Point } from "./spatial-affine";
import { captureSelection, type CapturedSelection } from "./selection";
import { frameSemanticResult, SemanticFocusRejected, type SemanticFraming } from "./semantic-focus";
import {
  semanticTargetKey,
  type CompiledSemanticQuery,
  type SemanticTarget,
  type SemanticView,
} from "./semantic-query";

export type InspectionTarget = Readonly<{
  id: string;
  label: string;
  at: Point;
  radius: number;
  target?: SemanticTarget;
}>;
type Inspected =
  | Readonly<{ kind: "semantic"; selection: CapturedSelection }>
  | Readonly<{ kind: "query"; selection: CapturedSelection }>
  | Readonly<{ kind: "presentation"; id: string }>;
const observationZoom = { min: 0.15, max: 6 } as const;

/** Candidates are in front-to-back presentation order. */
export function inspectAt(targets: readonly InspectionTarget[], point: Point) {
  return targets.find(
    (entry) => Math.hypot(point.x - entry.at.x, point.y - entry.at.y) <= entry.radius,
  );
}

/** This Lens can change its framing and inspection, never the observed World. */
export function createObservation(
  initial: Lens,
  read: () => readonly InspectionTarget[],
  view?: () => SemanticView,
) {
  let lens = initial;
  let selected: Inspected | undefined;
  let showGlyph = true;

  function semanticSelection() {
    if (selected && selected.kind !== "presentation" && view)
      return selected.selection.resolve(view());
  }

  function selection() {
    if (!selected || selected.kind === "query") return;
    let target: InspectionTarget | undefined;
    if (selected.kind === "semantic") {
      const reference = semanticSelection()?.members[0];
      if (reference) {
        const key = semanticTargetKey(reference);
        target = read().find(({ target }) => target && semanticTargetKey(target) === key);
      }
    } else {
      const id = selected.id;
      target = read().find((entry) => entry.id === id);
    }
    if (!target) selected = undefined;
    return target;
  }
  return {
    read: () => lens,
    pan: (delta: Point) => {
      lens = { ...lens, x: lens.x - delta.x / lens.zoom, y: lens.y - delta.y / lens.zoom };
    },
    zoom: (at: Point, viewport: Viewport, delta: number) => {
      if (!Number.isFinite(delta)) return;
      const next = Math.min(
        observationZoom.max,
        Math.max(observationZoom.min, lens.zoom * Math.exp(-delta / 600)),
      );
      lens = lensAt(unprojectLens(lens, viewport, at), at, viewport, next);
    },
    inspect: (at: Point, viewport: Viewport) => {
      const point = unprojectLens(lens, viewport, at);
      const hit = inspectAt(read(), point);
      selected = undefined;
      if (!hit) return;
      if (hit.target && view) {
        selected = { kind: "semantic", selection: captureSelection(view(), [hit.target]) };
        return;
      }
      selected = { kind: "presentation", id: hit.id };
    },
    inspectQuery(query: CompiledSemanticQuery) {
      const source = view?.();
      if (!source) return new SemanticFocusRejected({ reason: "unavailable" });
      const result = query.evaluate(source);
      if (result.issues.length)
        return new SemanticFocusRejected({ reason: "query", issues: result.issues });
      selected = { kind: "query", selection: captureSelection(source, result.members) };
      return result;
    },
    frameQuery(query: CompiledSemanticQuery, viewport: Viewport, framing: SemanticFraming) {
      const source = view?.();
      if (!source) return new SemanticFocusRejected({ reason: "unavailable" });
      const next = frameSemanticResult(
        source,
        query.evaluate(source),
        framing,
        viewport,
        lens,
        observationZoom,
      );
      if (!(next instanceof SemanticFocusRejected)) lens = next;
      return next;
    },
    selection,
    semanticSelection,
    toggleGlyph: () => {
      showGlyph = !showGlyph;
    },
    showsGlyph: () => showGlyph,
    snapshot: () => ({ lens, selected: selection()?.id, showGlyph }),
  };
}
export type Observation = ReturnType<typeof createObservation>;
