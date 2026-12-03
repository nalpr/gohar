import { Deferred, Effect, Layer, Scope, Stream } from "effect";
import {
  Application,
  Container,
  Graphics,
  UPDATE_PRIORITY,
  type FederatedPointerEvent,
  type FederatedWheelEvent,
  type PointData,
  type Ticker,
} from "pixi.js";
import { type ActiveLease, GestureRejected, type Ending, type Mode, type Press } from "./gesture";
import { grabFeedback } from "./grab-feedback";
import type { Lens } from "./lens";
import { SpatialWorld } from "./spatial-world";
import {
  requestEdit,
  WorldHost,
  WorldUnavailable,
  type LiveWorld,
  type ViewInput,
  type WorldPort,
} from "./world";

type Point = Readonly<PointData>;
type PointerSample = {
  readonly press: Press;
  at: Point;
  dragged: boolean;
  status: "down" | "released" | "cancelled";
};
const TAP_SLOP = 4; // CSS pixels in the host viewport.
function moveSample(sample: PointerSample, at: Point): void {
  sample.at = at;
  sample.dragged ||= Math.hypot(at.x - sample.press.at.x, at.y - sample.press.at.y) > TAP_SLOP;
}

function acquireRenderer(mount: HTMLElement) {
  return Effect.gen(function* () {
    const app = new Application();
    const canvas = document.createElement("canvas");
    // Register before init. A rejected init can leave a stage but no app.renderer.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        canvas.remove();
        if (app.renderer) app.destroy({ removeView: true }, { children: true });
        else app.stage.destroy({ children: true });
      }),
    );
    yield* Effect.tryPromise({
      try: () =>
        app.init({
          canvas,
          autoStart: false,
          sharedTicker: false,
          autoDensity: true,
          antialias: true,
          width: Math.max(1, mount.clientWidth),
          height: Math.max(1, mount.clientHeight),
          resolution: window.devicePixelRatio,
          background: 0x121819,
          eventFeatures: { globalMove: true },
        }),
      catch: (cause) => new WorldUnavailable({ reason: "start", cause }),
    }).pipe(Effect.uninterruptible);
    return app;
  });
}

function session(mount: HTMLElement, view: ViewInput, world: WorldPort) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const app = yield* acquireRenderer(mount);
      const owner = yield* Effect.scope;
      const visuals = yield* Scope.fork(owner);
      const camera = new Container();
      const root = new Container();
      camera.scale.set(view.zoom);
      camera.addChild(root);
      app.stage.addChild(camera);
      app.stage.eventMode = "static";
      app.stage.hitArea = app.screen;
      const space = new SpatialWorld(root, visuals);
      const latest = new Map<number, PointerSample>();
      const samples = new WeakMap<Press, PointerSample>();
      const zoomListeners = new Set<Parameters<LiveWorld["onZoom"]>[0]>();
      const tapListeners = new Set<(at: Point) => void>();
      let suspended = false;
      let token = 0;
      let cancelledThrough = 0;
      let accepting = true;
      let grabPointer: number | undefined;
      const rejection = new Graphics({ eventMode: "none", visible: false });
      rejection.circle(0, 0, 9).stroke({ color: 0xfa976f, width: 2 });
      app.stage.addChild(rejection);

      const begin = (mode: Mode, press: Press) =>
        Effect.gen(function* () {
          const sample = samples.get(press);
          if (
            !accepting ||
            !sample ||
            sample.status === "cancelled" ||
            press.token <= cancelledThrough
          ) {
            return yield* new GestureRejected({ reason: "pointer" });
          }
          const transaction =
            press.anchor === undefined ? undefined : space.beginGrab(press.anchor);
          if (mode === "grab" && (!transaction || !("preview" in transaction))) {
            return yield* new GestureRejected({ reason: "target" });
          }
          if (mode === "grab") grabPointer = press.pointer;
          const initialFocus = { x: camera.pivot.x, y: camera.pivot.y };
          const start = root.toLocal(press.at);
          const zoom = camera.scale.x;
          let committed = false;
          let consumed: Point | undefined;
          const driver = (at: Point) => {
            const point = root.toLocal(at);
            return { translate: { x: point.x - start.x, y: point.y - start.y } };
          };

          const preview = (at: Point) => {
            if (!transaction || !("preview" in transaction)) {
              camera.pivot.set(
                initialFocus.x - (at.x - press.at.x) / zoom,
                initialFocus.y - (at.y - press.at.y) / zoom,
              );
              return true;
            }
            const failed = transaction.preview(driver(at));
            rejection.position.copyFrom(at);
            rejection.visible = Boolean(failed);
            return !failed;
          };
          const update = () => {
            if (sample.status === "down" && sample.at !== consumed) {
              consumed = sample.at;
              preview(sample.at);
            }
          };

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              rejection.visible = false;
              if (grabPointer === press.pointer) grabPointer = undefined;
              if (!committed) {
                if (transaction && "restore" in transaction) transaction.restore();
                else camera.pivot.copyFrom(initialFocus);
              }
            }),
          );
          // A quick press/release can both reach the host before the admitted
          // gesture opens. Only a still-down pointer needs to capture.
          if (sample.status === "down") {
            yield* Effect.acquireRelease(
              Effect.try({
                try: () => app.canvas.setPointerCapture(press.pointer),
                catch: () => new GestureRejected({ reason: "pointer" }),
              }),
              () =>
                Effect.sync(() => {
                  if (app.canvas.hasPointerCapture(press.pointer))
                    app.canvas.releasePointerCapture(press.pointer);
                }),
            );
          }
          yield* Effect.acquireRelease(
            Effect.sync(() => app.ticker.add(update, undefined, UPDATE_PRIORITY.HIGH)),
            () => Effect.sync(() => app.ticker.remove(update)),
          );
          return {
            finish: (end: Ending) =>
              Effect.suspend(() => {
                if (end.type === "CANCEL" || press.token <= cancelledThrough) return Effect.void;
                if (transaction && "release" in transaction) {
                  committed = !transaction.release(driver(end.at));
                  return committed ? Effect.void : new GestureRejected({ reason: "conflict" });
                }
                committed = preview(end.at);
                if (!committed) return new GestureRejected({ reason: "conflict" });
                if (mode === "pan" && end.tapCandidate && accepting) {
                  for (const listener of tapListeners) listener(end.at);
                }
                return Effect.void;
              }),
          } satisfies ActiveLease;
        });

      const feedback = grabFeedback(yield* Scope.fork(owner), app.stage, app.ticker, () =>
        grabPointer === undefined ? undefined : latest.get(grabPointer)?.at,
      );
      yield* feedback.replace();

      function resize() {
        app.renderer.resize(
          Math.max(1, mount.clientWidth),
          Math.max(1, mount.clientHeight),
          window.devicePixelRatio,
        );
        app.stage.hitArea = app.screen;
        camera.position.set(app.screen.width / 2, app.screen.height / 2);
      }

      const point = (event: FederatedPointerEvent | FederatedWheelEvent): Point => ({
        x: event.global.x,
        y: event.global.y,
      });
      const press = (event: FederatedPointerEvent) => {
        if (suspended || event.button !== 0 || latest.has(event.pointerId)) return;
        rejection.visible = false;
        const at = point(event);
        const anchor = space.hit(event.target);
        const request = { token: ++token, pointer: event.pointerId, at, anchor };
        const sample: PointerSample = { press: request, at, dragged: false, status: "down" };
        latest.set(event.pointerId, sample);
        samples.set(request, sample);
        world.send({
          type: "PRESS",
          press: request,
          end: Deferred.makeUnsafe<Ending>(),
        });
      };
      const move = (event: FederatedPointerEvent) => {
        const sample = latest.get(event.pointerId);
        if (!sample) return;
        if (!sample.dragged && tapListeners.size) {
          const native = event.nativeEvent;
          if (native instanceof PointerEvent) {
            for (const prior of native.getCoalescedEvents?.() ?? []) {
              const at = { x: 0, y: 0 };
              app.renderer.events.mapPositionToPoint(at, prior.clientX, prior.clientY);
              moveSample(sample, at);
              if (sample.dragged) break;
            }
          }
        }
        moveSample(sample, point(event));
      };
      const release = (event: FederatedPointerEvent) => {
        const sample = latest.get(event.pointerId);
        if (!sample || event.button !== 0) return;
        latest.delete(event.pointerId);
        const at = point(event);
        moveSample(sample, at);
        sample.status = "released";
        world.send({
          type: "RELEASE",
          pointer: event.pointerId,
          token: sample.press.token,
          at,
          tapCandidate: !sample.dragged,
        });
      };
      const cancelPointer = (event: PointerEvent) => {
        const sample = latest.get(event.pointerId);
        if (!sample) return;
        sample.status = "cancelled";
        latest.delete(event.pointerId);
        world.send({ type: "CANCEL", pointer: event.pointerId });
      };
      const cancelNonPrimaryEnd = (event: PointerEvent) => {
        // A chord can end with a different button from its press. In that
        // case Pixi may not deliver pointerupoutside for the tracked press.
        if (event.buttons === 0 && event.button !== 0) cancelPointer(event);
      };
      const cancel = () => {
        cancelledThrough = token;
        for (const sample of latest.values()) sample.status = "cancelled";
        latest.clear();
        world.send({ type: "CANCEL" });
      };
      const key = (event: KeyboardEvent) => {
        if (event.key === "Escape") cancel();
        if (event.key.toLowerCase() === "f" && !event.repeat)
          world.send({ type: "REPLACE_FEEDBACK" });
      };
      const wheel = (event: FederatedWheelEvent) => {
        if (suspended) return;
        const at = point(event);
        rejection.visible = false;
        if (event.shiftKey || event.altKey) {
          const delta = event.deltaY || event.deltaX;
          if (delta === 0) return;
          const id = space.hit(event.target);
          if (id === undefined) return;
          const direction = -Math.sign(delta);
          const edit = event.shiftKey
            ? { turn: (direction * Math.PI) / 12 }
            : { scale: 1.2 ** direction };
          requestEdit(
            world,
            (current) => current.editGrab(id, edit),
            () => {
              rejection.position.copyFrom(at);
              rejection.visible = true;
            },
          );
          return;
        }
        if (event.deltaY === 0) return;
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? app.screen.height : 1;
        world.send({ type: "WHEEL", at, delta: event.deltaY * unit });
      };

      const readCamera = (): Lens => ({
        x: camera.pivot.x,
        y: camera.pivot.y,
        zoom: camera.scale.x,
      });
      const writeCamera = (lens: Lens) => {
        camera.scale.set(Math.min(view.maxZoom, Math.max(view.minZoom, lens.zoom)));
        camera.pivot.set(lens.x, lens.y);
      };

      const live: LiveWorld = {
        space,
        begin,
        camera: {
          read: readCamera,
          write: writeCamera,
          viewport: () => ({ width: app.screen.width, height: app.screen.height }),
          zoomRange: { min: view.minZoom, max: view.maxZoom },
        },
        onZoom: (listener) => {
          zoomListeners.add(listener);
          return () => zoomListeners.delete(listener);
        },
        onTap: (listener) => {
          tapListeners.add(listener);
          return () => tapListeners.delete(listener);
        },
        onFrame: (listener) => {
          const tick = (ticker: Ticker) => listener(ticker.deltaMS);
          app.ticker.add(tick);
          return () => app.ticker.remove(tick);
        },
        addOverlay: (view) => {
          app.stage.addChild(view);
          return () => view.removeFromParent();
        },
        suspendInput: () => {
          suspended = true;
          // A native press may already be queued behind the wheel event.
          // Invalidate its sample before it can open or release on either side.
          cancel();
          return () => {
            suspended = false;
          };
        },
        replaceFeedback: Effect.suspend(() =>
          accepting ? feedback.replace().pipe(Effect.asVoid) : Effect.void,
        ),
        zoom: (at, delta) => {
          if (suspended || !Number.isFinite(delta)) return;
          const before = readCamera();
          const fixed = root.toLocal(at);
          const next = Math.min(
            view.maxZoom,
            Math.max(view.minZoom, camera.scale.x * Math.exp(-delta / 600)),
          );
          camera.scale.set(next);
          camera.pivot.set(fixed.x - (at.x - camera.x) / next, fixed.y - (at.y - camera.y) / next);
          for (const listener of zoomListeners) listener(at, delta, before);
        },
      };

      // Readiness includes a successful first paint and an attached canvas.
      resize();
      mount.append(app.canvas);
      yield* Effect.try({
        try: () => app.render(),
        catch: (cause) => new WorldUnavailable({ reason: "start", cause }),
      });
      app.start();
      const observer = new ResizeObserver(resize);
      observer.observe(mount);
      app.stage
        .on("pointerdown", press)
        .on("globalpointermove", move)
        .on("pointerup", release)
        .on("pointerupoutside", release)
        .on("wheel", wheel);
      app.canvas.addEventListener("pointercancel", cancelPointer);
      app.canvas.addEventListener("lostpointercapture", cancelPointer);
      window.addEventListener("pointerup", cancelNonPrimaryEnd, true);
      window.addEventListener("blur", cancel);
      window.addEventListener("keydown", key);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          accepting = false;
          latest.clear();
          zoomListeners.clear();
          tapListeners.clear();
          app.stop();
          observer.disconnect();
          app.stage
            .off("pointerdown", press)
            .off("globalpointermove", move)
            .off("pointerup", release)
            .off("pointerupoutside", release)
            .off("wheel", wheel);
          app.canvas.removeEventListener("pointercancel", cancelPointer);
          app.canvas.removeEventListener("lostpointercapture", cancelPointer);
          window.removeEventListener("pointerup", cancelNonPrimaryEnd, true);
          window.removeEventListener("blur", cancel);
          window.removeEventListener("keydown", key);
        }),
      );
      return Stream.concat(Stream.make(live), Stream.never);
    }),
  );
}

export const pixiHost = (mount: HTMLElement) =>
  Layer.succeed(WorldHost, { session: (view, world) => session(mount, view, world) });
