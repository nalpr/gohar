import {
  causeFromError,
  createEffectActor,
  createEffectEventStreamLogic,
  createEffectLogic,
  sendAndAwait,
  setupEffect,
  waitFor,
  type EffectActor,
} from "@xstate/effect";
import { Cause, Context as Service, Data, Deferred, Effect, Option, Schema, Stream } from "effect";
import { types, type ActorRef, type Snapshot } from "xstate";
import type { PointData } from "pixi.js";
import type { Container } from "pixi.js";
import {
  type ActiveLease,
  type Ending,
  type GesturePort,
  type Mode,
  type Press,
  type Release,
} from "./gesture";
import type { Lens, Viewport } from "./lens";
import type { SpatialWorld } from "./spatial-world";

const View = Schema.Struct({
  zoom: Schema.Finite,
  minZoom: Schema.Finite,
  maxZoom: Schema.Finite,
});
export type ViewInput = typeof View.Type;
export class WorldUnavailable extends Data.TaggedError("WorldUnavailable")<{
  readonly reason: "start" | "inactive" | "busy";
  readonly cause?: unknown;
}> {}

export interface CameraPort {
  readonly read: () => Lens;
  readonly write: (lens: Lens) => void;
  readonly viewport: () => Viewport;
  readonly zoomRange: Readonly<{ min: number; max: number }>;
}
type PointerRelease = Release & { readonly pointer: number; readonly token: number };
type WheelListener = (at: Readonly<PointData>, delta: number, before: Lens) => void;
export interface LiveWorld extends GesturePort {
  readonly space: SpatialWorld;
  readonly camera: CameraPort;
  readonly zoom: (at: Readonly<PointData>, delta: number) => void;
  readonly replaceFeedback: Effect.Effect<void>;
  readonly onZoom: (listener: WheelListener) => () => void;
  readonly onTap: (listener: (at: Readonly<PointData>) => void) => () => void;
  readonly onFrame: (listener: (deltaMS: number) => void) => () => void;
  readonly addOverlay: (view: Container) => () => void;
  readonly suspendInput: () => () => void;
}
interface Job {
  readonly run: (space: SpatialWorld) => Effect.Effect<void>;
  readonly reject: (reason: "inactive" | "busy") => Effect.Effect<void>;
}
type Lease = {
  readonly mode: Mode;
  readonly press: Press;
  readonly end: Deferred.Deferred<Ending>;
  /** Acquisition-only cancellation: a pending begin must not hold teardown. */
  readonly abort: Deferred.Deferred<void>;
};
class LeaseAborted extends Data.TaggedError("LeaseAborted") {}
type WorldEvents =
  | { readonly type: "READY"; readonly live: LiveWorld }
  | {
      readonly type: "PRESS";
      readonly press: Press;
      readonly end: Deferred.Deferred<Ending>;
    }
  | PointerRelease
  | { readonly type: "CANCEL"; readonly pointer?: number }
  | { readonly type: "REPLACE_FEEDBACK" }
  | { readonly type: "WHEEL"; readonly at: Readonly<PointData>; readonly delta: number }
  | { readonly type: "EDIT"; readonly job: Job }
  | { readonly type: "RETRY" }
  | { readonly type: "STOP" };

export type WorldPort = Pick<ActorRef<Snapshot<unknown>, WorldEvents>, "send"> & {
  readonly getSnapshot: () => Snapshot<unknown> & {
    readonly context: { readonly live?: LiveWorld };
  };
  readonly subscribe: (onSnapshot: () => void) => { readonly unsubscribe: () => void };
};

export class WorldHost extends Service.Service<
  WorldHost,
  {
    readonly session: (
      view: ViewInput,
      world: WorldPort,
    ) => Stream.Stream<LiveWorld, WorldUnavailable>;
  }
>()("final-beast/WorldHost") {}

const session = createEffectEventStreamLogic(({ input }: { input: WorldStart }) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const host = yield* WorldHost;
      const actor = yield* Deferred.await(input.port);
      return Stream.map(host.session(input.view, actor), (live): WorldEvents => ({
        type: "READY",
        live,
      }));
    }),
  ),
);
const runEdit = createEffectLogic(({ input }: { input: { live: LiveWorld; job: Job } }) =>
  input.job.run(input.live.space),
);
const trackLease = createEffectLogic(({ input }: { input: { live: LiveWorld; lease: Lease } }) =>
  Effect.gen(function* () {
    const active: ActiveLease = yield* Effect.raceFirst(
      input.live.begin(input.lease.mode, input.lease.press),
      Deferred.await(input.lease.abort).pipe(Effect.andThen(Effect.fail(new LeaseAborted()))),
    );
    const ending = yield* Deferred.await(input.lease.end);
    yield* active.finish(ending);
  }),
);

type WorldStart = { readonly view: ViewInput; readonly port: Deferred.Deferred<WorldPort> };
interface Context {
  readonly start: WorldStart;
  readonly live: LiveWorld | undefined;
  readonly lease: Lease | undefined;
  readonly job: Job | undefined;
  readonly failure: WorldUnavailable | undefined;
  readonly stopRequested: boolean;
}

const setup = setupEffect({
  actors: { session, runEdit, trackLease },
  actions: {
    rejectJob: ({ job, reason }: { job: Job; reason: "inactive" | "busy" }) => job.reject(reason),
    zoom: ({ live, at, delta }: { live: LiveWorld; at: Readonly<PointData>; delta: number }) =>
      Effect.sync(() => live.zoom(at, delta)),
    endLease: ({ lease, event }: { lease: Lease; event: Ending }) =>
      Deferred.succeed(lease.end, event).pipe(Effect.asVoid),
    stopLease: ({ lease }: { lease: Lease }) =>
      Deferred.succeed(lease.abort, undefined).pipe(
        Effect.andThen(Deferred.succeed(lease.end, { type: "CANCEL" })),
        Effect.asVoid,
      ),
    replaceFeedback: ({ live }: { live: LiveWorld }) => live.replaceFeedback,
  },
  schemas: {
    input: types<WorldStart>(),
    context: types<Context>(),
    actions: {
      rejectJob: { params: types<{ job: Job; reason: "inactive" | "busy" }>() },
      zoom: { params: types<{ live: LiveWorld; at: Readonly<PointData>; delta: number }>() },
      endLease: { params: types<{ lease: Lease; event: Ending }>() },
      stopLease: { params: types<{ lease: Lease }>() },
      replaceFeedback: { params: types<{ live: LiveWorld }>() },
    },
    events: {
      READY: types<{ live: LiveWorld }>(),
      PRESS: types<{ press: Press; end: Deferred.Deferred<Ending> }>(),
      RELEASE: types<Omit<PointerRelease, "type">>(),
      CANCEL: types<{ pointer?: number }>(),
      REPLACE_FEEDBACK: types<Record<never, never>>(),
      WHEEL: types<{ at: Readonly<PointData>; delta: number }>(),
      EDIT: types<{ job: Job }>(),
      RETRY: types<Record<never, never>>(),
      STOP: types<Record<never, never>>(),
    },
  },
});

function failure(error: unknown) {
  const expected = Option.getOrUndefined(Cause.findErrorOption(causeFromError(error)));
  return expected instanceof WorldUnavailable
    ? expected
    : new WorldUnavailable({ reason: "start", cause: error });
}

export const worldMachine = setup.createMachine({
  id: "world",
  initial: "session",
  context: ({ input }) => ({
    start: input,
    lease: undefined,
    live: undefined,
    job: undefined,
    failure: undefined,
    stopRequested: false,
  }),
  on: {
    STOP: { target: ".stopped", context: { lease: undefined, live: undefined, job: undefined } },
    EDIT: ({ event, actions, self }, enq) => {
      enq(actions.rejectJob, { self, job: event.job, reason: "inactive" });
    },
  },
  states: {
    session: {
      initial: "starting",
      invoke: {
        src: "session",
        input: ({ context }) => context.start,
        onError: ({ event }) => ({
          target: "#world.failed",
          context: {
            failure: failure(event.error),
            lease: undefined,
            live: undefined,
            job: undefined,
            stopRequested: false,
          },
        }),
        onDone: () => ({
          target: "#world.failed",
          context: {
            failure: new WorldUnavailable({ reason: "start", cause: "Host session ended" }),
            lease: undefined,
            live: undefined,
            job: undefined,
            stopRequested: false,
          },
        }),
      },
      states: {
        starting: {
          on: {
            READY: ({ event }) => ({ target: "ready", context: { live: event.live } }),
          },
        },
        ready: {
          initial: "free",
          on: {
            EDIT: ({ event, actions, self }, enq) => {
              enq(actions.rejectJob, { self, job: event.job, reason: "busy" });
            },
          },
          states: {
            free: {
              on: {
                PRESS: ({ event }) => {
                  const mode = event.press.anchor === undefined ? "pan" : "grab";
                  return {
                    target: "held",
                    context: {
                      lease: {
                        mode,
                        press: event.press,
                        end: event.end,
                        abort: Deferred.makeUnsafe<void>(),
                      },
                    },
                  };
                },
                EDIT: ({ event }) => ({ target: "editing", context: { job: event.job } }),
                WHEEL: ({ context, event, actions, self }, enq) => {
                  enq(actions.zoom, {
                    self,
                    live: context.live!,
                    at: event.at,
                    delta: event.delta,
                  });
                },
              },
            },
            editing: {
              invoke: {
                src: "runEdit",
                input: ({ context }) => ({ live: context.live!, job: context.job! }),
                onDone: { target: "free", context: { job: undefined } },
                onError: { target: "free", context: { job: undefined } },
              },
            },
            held: {
              invoke: {
                src: "trackLease",
                input: ({ context }) => ({ live: context.live!, lease: context.lease! }),
                onDone: ({ context }) =>
                  context.stopRequested
                    ? {
                        target: "#world.stopped",
                        context: { lease: undefined, live: undefined, job: undefined },
                      }
                    : { target: "free", context: { lease: undefined } },
                onError: ({ context }) =>
                  context.stopRequested
                    ? {
                        target: "#world.stopped",
                        context: { lease: undefined, live: undefined, job: undefined },
                      }
                    : { target: "free", context: { lease: undefined } },
              },
              on: {
                STOP: ({ context, actions, self }, enq) => {
                  enq(actions.stopLease, { self, lease: context.lease! });
                  return { context: { stopRequested: true } };
                },
                REPLACE_FEEDBACK: ({ context, actions, self }, enq) => {
                  if (context.lease?.mode === "grab") {
                    enq(actions.replaceFeedback, { self, live: context.live! });
                  }
                },
                RELEASE: ({ context, event, actions, self }, enq) => {
                  const lease = context.lease!;
                  if (lease.press.pointer === event.pointer && lease.press.token === event.token) {
                    enq(actions.endLease, {
                      self,
                      lease,
                      event: { type: "RELEASE", at: event.at, tapCandidate: event.tapCandidate },
                    });
                  }
                },
                CANCEL: ({ context, event, actions, self }, enq) => {
                  const lease = context.lease!;
                  if (event.pointer === undefined || lease.press.pointer === event.pointer) {
                    enq(actions.endLease, { self, lease, event: { type: "CANCEL" } });
                  }
                },
              },
            },
          },
        },
      },
    },
    failed: {
      on: {
        RETRY: {
          target: "session",
          context: { failure: undefined, stopRequested: false },
        },
      },
    },
    stopped: { type: "final" },
  },
});

export type WorldActor = EffectActor<typeof worldMachine>;
export const startWorld = (view: ViewInput) =>
  Effect.gen(function* () {
    const input = yield* Schema.decodeEffect(View)(view);
    if (!(input.minZoom > 0 && input.minZoom <= input.zoom && input.zoom <= input.maxZoom)) {
      return yield* new WorldUnavailable({ reason: "start", cause: "Invalid camera zoom range" });
    }
    const port = yield* Deferred.make<WorldPort>();
    const actor = yield* createEffectActor(worldMachine, { input: { view: input, port } });
    yield* Deferred.succeed(port, actor);
    // Scope exit follows the same teardown as an explicit stop: release the
    // lease (including a pending acquisition) before the host session closes.
    yield* Effect.addFinalizer(() => Effect.ignore(stopWorld(actor)));
    return actor;
  });

/** Dispatch and wait for the invoked operation, not just the EDIT transition. */
export const editWorld = <A, E>(
  world: WorldActor,
  run: (space: SpatialWorld) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const done = yield* Deferred.make<A, E | WorldUnavailable>();
    yield* sendAndAwait(world, {
      type: "EDIT",
      job: {
        run: (space) =>
          Effect.onExit(run(space), (exit) => Deferred.done(done, exit)).pipe(
            Effect.exit,
            Effect.asVoid,
          ),
        reject: (reason) =>
          Deferred.fail(done, new WorldUnavailable({ reason })).pipe(Effect.asVoid),
      },
    });
    const result = yield* Effect.exit(Deferred.await(done));
    yield* waitFor(world, (state) => !state.matches({ session: { ready: "editing" } }));
    return yield* result;
  });

export const requestEdit = <E>(
  world: WorldPort,
  run: (space: SpatialWorld) => Effect.Effect<void, E>,
  rejected: () => void,
) =>
  world.send({
    type: "EDIT",
    job: {
      run: (space) => Effect.catch(run(space), () => Effect.sync(rejected)),
      reject: () => Effect.sync(rejected),
    },
  });

export const stopWorld = (world: WorldActor) =>
  Effect.gen(function* () {
    if (world.getSnapshot().matches("stopped")) return;
    world.send({ type: "STOP" });
    yield* waitFor(world, (state) => state.matches("stopped"));
  });
