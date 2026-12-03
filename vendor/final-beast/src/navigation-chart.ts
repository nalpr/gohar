import { createActor, setup, types } from "xstate";

export type NavigationHandoff<T> = Readonly<{
  kind: "enter" | "return";
  visit: T;
}>;

type NavigationContext<T> = {
  visits: readonly T[];
  handoff: NavigationHandoff<T> | undefined;
};

/**
 * One owner of the semantic visit stack and handoff phase. Interpolation,
 * aperture geometry and camera projection stay in the Pixi adapter; this chart
 * only accepts semantic begin/commit/cancel events.
 */
export function navigationMachine<T>() {
  return setup({
    schemas: {
      context: types<NavigationContext<T>>(),
      events: {
        BEGIN_ENTER: types<{ visit: T }>(),
        BEGIN_RETURN: types<{ visit: T }>(),
        COMMIT: types<Record<never, never>>(),
        CANCEL: types<Record<never, never>>(),
      },
    },
  }).createMachine({
    id: "world-navigation",
    initial: "stable",
    context: { visits: [], handoff: undefined },
    states: {
      stable: {
        on: {
          BEGIN_ENTER: ({ event }) => ({
            target: "transitioning",
            context: { handoff: { kind: "enter", visit: event.visit } },
          }),
          BEGIN_RETURN: ({ context, event }) =>
            context.visits.length > 0
              ? {
                  target: "transitioning",
                  context: { handoff: { kind: "return", visit: event.visit } },
                }
              : undefined,
        },
      },
      transitioning: {
        on: {
          COMMIT: ({ context }) =>
            context.handoff?.kind === "enter"
              ? {
                  target: "stable",
                  context: {
                    visits: [...context.visits, context.handoff.visit],
                    handoff: undefined,
                  },
                }
              : {
                  target: "stable",
                  context: {
                    visits: context.visits.slice(0, -1),
                    handoff: undefined,
                  },
                },
          CANCEL: {
            target: "stable",
            context: { handoff: undefined },
          },
        },
      },
    },
  });
}

export const createNavigation = <T>() => createActor(navigationMachine<T>()).start();
export type NavigationActor<T> = ReturnType<typeof createNavigation<T>>;
