import { Effect, Exit, Scope } from "effect";
import { Graphics, UPDATE_PRIORITY, type Container, type PointData, type Ticker } from "pixi.js";

/** An adapter-local visual for the interaction chart's active grab lease. */
export function grabFeedback(
  owner: Scope.Scope,
  stage: Container,
  ticker: Ticker,
  sample: () => Readonly<PointData> | undefined,
) {
  let current: Scope.Closeable | undefined;
  let alternate = false;

  return {
    replace: () =>
      Effect.gen(function* () {
        const scope = yield* Scope.fork(owner);
        const visual = new Graphics({ eventMode: "none" });
        visual.circle(0, 0, alternate ? 18 : 13).stroke({
          color: alternate ? 0xeed6ff : 0xc3e2df,
          width: alternate ? 3 : 1,
          alpha: 0.8,
        });
        const sync = () => {
          const at = sample();
          visual.visible = at !== undefined;
          if (at) visual.position.copyFrom(at);
        };
        ticker.add(sync, undefined, UPDATE_PRIORITY.NORMAL);
        yield* Scope.addFinalizer(
          scope,
          Effect.sync(() => {
            ticker.remove(sync);
            visual.destroy();
          }),
        );
        sync();
        stage.addChild(visual);
        const previous = current;
        current = scope;
        alternate = !alternate;
        if (previous) yield* Scope.close(previous, Exit.void);
        return visual;
      }).pipe(Effect.uninterruptible),
  };
}
