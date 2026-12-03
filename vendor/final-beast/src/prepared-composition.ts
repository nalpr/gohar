import { createEffectLogic, setupEffect, waitFor } from "@xstate/effect";
import { Data, Deferred, Effect, Exit, Fiber, Scope } from "effect";
import type { ActorStoppedError, EventRejectedError } from "@xstate/effect";
import type { Container } from "pixi.js";
import { editWorld, WorldUnavailable, type WorldActor } from "./world";
import type { SpatialWorld } from "./spatial-world";
import { types } from "xstate";

class PreparationCancelled extends Data.TaggedError("PreparationCancelled") {}

type Options<T extends Container, BindingError> = Readonly<{
  parent?: Container;
  bind?: (space: SpatialWorld, node: T) => Effect.Effect<void, BindingError>;
}>;

/**
 * Load outside the edit lease, then stage a hidden subtree and bind it in one
 * admitted edit. The bind is the commit point: cancellation or failure closes
 * the pending scope and removes the staged subtree before the edit reports.
 * The caller's statechart owns load/ready/failed/cancelled presentation.
 */
export function mountPrepared<T extends Container, E, BindingError = never>(
  world: WorldActor,
  prepare: Effect.Effect<() => T, E, Scope.Scope>,
  options?: Options<T, BindingError>,
): Effect.Effect<
  T,
  | E
  | BindingError
  | PreparationCancelled
  | WorldUnavailable
  | import("./spatial-world").CompositionRejected
  | ActorStoppedError
  | EventRejectedError
> {
  return Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const resources = yield* Scope.make();
      const cancel = yield* Deferred.make<void>();
      let adopted = false;
      let adoptedNode: Container | undefined;
      let adoptedSpace: SpatialWorld | undefined;
      const close = Scope.close(resources, Exit.void);
      const rollback = () =>
        adoptedSpace && adoptedNode && !adoptedNode.destroyed
          ? adoptedSpace.remove(adoptedNode)
          : Effect.void;
      const cancelled = Deferred.await(cancel).pipe(
        Effect.andThen(Effect.fail(new PreparationCancelled())),
      );
      const untilCancelled = <A, Err>(effect: Effect.Effect<A, Err>) =>
        Effect.raceFirst(effect, cancelled);

      const workflow = Effect.gen(function* () {
        const make = yield* untilCancelled(Scope.provide(prepare, resources));
        while (true) {
          const snapshot = yield* untilCancelled(
            waitFor(
              world,
              (current) =>
                current.matches({ session: { ready: "free" } }) ||
                current.matches("failed") ||
                current.matches("stopped"),
            ),
          );
          if (!snapshot.matches({ session: { ready: "free" } })) {
            return yield* new WorldUnavailable({ reason: "inactive" });
          }
          const result = yield* Effect.result(
            editWorld(world, (space) =>
              Effect.uninterruptibleMask((interruptible) =>
                Effect.gen(function* () {
                  if (yield* Deferred.isDone(cancel)) return yield* new PreparationCancelled();
                  let wasVisible = true;
                  const node = yield* space
                    .mount(
                      () => {
                        const staged = make();
                        if (!staged.parent && !staged.destroyed) {
                          wasVisible = staged.visible;
                          staged.visible = false;
                        }
                        return staged;
                      },
                      options?.parent,
                      close,
                    )
                    .pipe(Effect.onError(() => close));
                  return yield* Effect.gen(function* () {
                    const bind = options?.bind;
                    if (bind) yield* interruptible(untilCancelled(bind(space, node)));
                    return yield* Effect.suspend(() => {
                      if (Deferred.isDoneUnsafe(cancel)) {
                        return Effect.fail(new PreparationCancelled());
                      }
                      adopted = true;
                      adoptedNode = node;
                      adoptedSpace = space;
                      node.visible = wasVisible;
                      return Effect.succeed(node);
                    });
                  }).pipe(Effect.onError(() => space.remove(node)));
                }),
              ),
            ),
          );
          if (result._tag === "Success") {
            if (Deferred.isDoneUnsafe(cancel)) {
              yield* Effect.exit(rollback());
              adopted = false;
              adoptedNode = undefined;
              adoptedSpace = undefined;
              return yield* new PreparationCancelled();
            }
            return result.success;
          }
          if (result.failure instanceof PreparationCancelled) return yield* result.failure;
          if (!(result.failure instanceof WorldUnavailable) || result.failure.reason !== "busy") {
            return yield* Effect.fail(result.failure);
          }
        }
      }).pipe(Effect.onExit(() => (adopted ? Effect.void : close)));
      const fiber = yield* Effect.forkDetach(workflow);
      return yield* restore(
        Fiber.join(fiber).pipe(
          Effect.onInterrupt(() =>
            Deferred.succeed(cancel, undefined).pipe(
              Effect.andThen(Fiber.await(fiber)),
              Effect.andThen(Effect.exit(rollback())),
              Effect.asVoid,
            ),
          ),
        ),
      );
    }),
  );
}

type Construction = Readonly<{ prepare: Effect.Effect<void, unknown> }>;
const prepare = createEffectLogic(({ input }: { input: Construction }) => input.prepare);

const setup = setupEffect({
  actors: { prepare },
  schemas: {
    input: types<Construction>(),
    context: types<{ job: Construction; failure: unknown }>(),
    events: { CANCEL: types<Record<never, never>>(), RETRY: types<Record<never, never>>() },
  },
});

export const constructionMachine = setup.createMachine({
  initial: "loading",
  context: ({ input }) => ({ job: input, failure: undefined }),
  states: {
    loading: {
      invoke: {
        src: "prepare",
        input: ({ context }) => context.job,
        onDone: () => ({ target: "ready" }),
        onError: ({ event }) => ({ target: "failed", context: { failure: event.error } }),
      },
      on: { CANCEL: { target: "cancelled" } },
    },
    ready: {},
    failed: { on: { RETRY: { target: "loading", context: { failure: undefined } } } },
    cancelled: {},
  },
});
