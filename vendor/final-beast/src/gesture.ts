import { Data, Effect, type Scope } from "effect";
import type { PointData } from "pixi.js";

export type Mode = "pan" | "grab";
export type Press = Readonly<{
  token: number;
  pointer: number;
  at: Readonly<PointData>;
  anchor: number | undefined;
}>;
export type Release = Readonly<{
  type: "RELEASE";
  at: Readonly<PointData>;
  tapCandidate: boolean;
}>;
export type Ending = Release | { readonly type: "CANCEL" };

export class GestureRejected extends Data.TaggedError("GestureRejected")<{
  readonly reason: "pointer" | "target" | "conflict";
}> {}

/** Scoped preview and input lease. The World interaction chart owns its lifetime. */
export interface ActiveLease {
  readonly finish: (end: Ending) => Effect.Effect<void, GestureRejected>;
}

/** The browser adapter opens one lease; it never owns admission or world state. */
export interface GesturePort {
  readonly begin: (
    mode: Mode,
    press: Press,
  ) => Effect.Effect<ActiveLease, GestureRejected, Scope.Scope>;
}
