import { Data, Schema } from "effect";
import { fitLens, type FocusBounds } from "./lens";
import type { CameraPort } from "./world";

const SpatialTargetSchema = Schema.Struct({
  world: Schema.NonEmptyString,
  kind: Schema.Literals(["area", "object"]),
  id: Schema.NonEmptyString,
});
export type SpatialTarget = typeof SpatialTargetSchema.Type;
export type { FocusBounds };
export type TargetBounds = (target: SpatialTarget) => FocusBounds | undefined;

export class FocusRejected extends Data.TaggedError("FocusRejected")<{
  readonly reason: "target" | "scope" | "missing" | "busy";
}> {}
const decode = Schema.decodeUnknownResult(SpatialTargetSchema);

/** Frame a committed target without producing a zoom gesture or a World visit. */
export function focusSpatialTarget(
  camera: CameraPort,
  activeWorld: string,
  input: unknown,
  lookup: TargetBounds,
) {
  const target = decode(input, { onExcessProperty: "error" });
  if (target._tag === "Failure") return new FocusRejected({ reason: "target" });
  if (target.success.world !== activeWorld) return new FocusRejected({ reason: "scope" });
  const bounds = lookup(target.success);
  if (!bounds) return new FocusRejected({ reason: "missing" });
  const lens = fitLens(bounds, camera.viewport(), camera.zoomRange);
  if (!lens) return new FocusRejected({ reason: "target" });
  camera.write(lens);
}
