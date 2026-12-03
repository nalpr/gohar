import { Effect, Schema } from "effect";
import type { ReviewPorts } from "./authoring";
import type { ReviewedConstruction } from "./authoring-review";
import { SpatialAnchor, SpatialId } from "./construction-records";
import type { ObservationRejected } from "./observation-session";
import type { Point } from "./spatial-affine";
import { constructionPoint } from "./world-construction";
import { WorldRejected } from "./world-document";
import type { WorldSnapshot } from "./world-execution";

/** A caller declares visible interaction targets; artwork and collision are not searched. */
export const AttachmentTargetsSchema = Schema.Array(
  Schema.Struct({
    kind: Schema.Literal("anchor"),
    id: SpatialId,
    anchor: SpatialAnchor,
    worldRadius: Schema.Finite.check(Schema.isGreaterThan(0)),
  }),
);
const Pair = Schema.Struct({ moving: SpatialId, reference: SpatialId });
export type AttachmentTargets = typeof AttachmentTargetsSchema.Type;
export type AnchorTarget = AttachmentTargets[number] & Readonly<{ at: Point }>;
export type AnchorHit =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "anchor"; target: AnchorTarget }>
  | Readonly<{ kind: "ambiguous"; ids: readonly string[] }>;

const decodeTargets = Schema.decodeUnknownResult(AttachmentTargetsSchema);
const decodePair = Schema.decodeUnknownResult(Pair);
const options = { onExcessProperty: "error" } as const;

/** Hit resolution operates in World units. Overlap is explicit, never a tie broken by array order. */
export function hitAttachmentAnchor(targets: readonly AnchorTarget[], at: Point): AnchorHit {
  const hits = targets.filter(
    ({ at: point, worldRadius }) => Math.hypot(at.x - point.x, at.y - point.y) <= worldRadius,
  );
  if (!hits.length) return { kind: "none" };
  if (hits.length > 1) return { kind: "ambiguous", ids: hits.map(({ id }) => id).sort() };
  return { kind: "anchor", target: hits[0]! };
}

/** Capture target identities and one revision for this authoring interaction. */
export function openAttachmentTool(
  input: Readonly<{
    base: WorldSnapshot;
    read: () => WorldSnapshot | undefined;
    targets: unknown;
    authorize: () => ObservationRejected | undefined;
  }> &
    ReviewPorts,
) {
  const { base, read, authoring } = input;
  const world = base.document.id;
  const reject = (reason: WorldRejected["reason"], detail: string) =>
    new WorldRejected({ world, reason, detail });
  const denied = () => {
    const failure = input.authorize();
    return failure && reject("authority", failure.reason);
  };
  return Effect.acquireRelease(
    Effect.suspend(() => {
      const unauthorized = denied();
      if (unauthorized) return Effect.fail(unauthorized);
      if (read() !== base) return Effect.fail(reject("stale", "Target view changed."));
      const decoded = decodeTargets(input.targets, options);
      if (decoded._tag === "Failure") return Effect.fail(reject("operation", "attachment targets"));
      const byId = new Map<string, AnchorTarget>();
      for (const target of decoded.success) {
        const { id, anchor } = target;
        const at = constructionPoint(base, anchor.node, anchor.point);
        if (byId.has(id) || !at || !base.poses.some(({ id }) => id === anchor.scope))
          return Effect.fail(reject("identity", id));
        Object.freeze(anchor.point);
        Object.freeze(anchor);
        byId.set(id, Object.freeze({ ...target, at: Object.freeze(at) }));
      }
      const review = input.review(base);
      const targets = Object.freeze([...byId.values()]);
      return Effect.succeed({
        targets,
        hit: (at: Point) => hitAttachmentAnchor(targets, at),
        preview(selection: unknown) {
          return review.preview(() => {
            const unauthorized = denied();
            if (unauthorized) return unauthorized;
            const pair = decodePair(selection, options);
            if (pair._tag === "Failure" || pair.success.moving === pair.success.reference)
              return reject("operation", "Select two distinct anchors.");
            const { moving, reference } = pair.success;
            const a = byId.get(moving)?.anchor;
            const b = byId.get(reference)?.anchor;
            if (!a || !b) return reject("identity", a ? reference : moving);
            return authoring.stageStructural({ world, edits: [{ kind: "attach", a, b }] }, base);
          });
        },
        confirm(ticket: ReviewedConstruction) {
          const unauthorized = denied();
          if (unauthorized) {
            review.cancel();
            return unauthorized;
          }
          return review.confirm(ticket);
        },
        cancel: review.cancel,
      });
    }),
    (tool) => Effect.sync(tool.cancel),
  );
}
