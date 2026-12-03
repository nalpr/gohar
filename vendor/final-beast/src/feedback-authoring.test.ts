import { expect, test } from "bun:test";
import { Effect } from "effect";
import { Authoring, grant } from "./authoring";
import { nodeId, worldId } from "./contracts";
import { runConvergence } from "./feedback";
import { transformAt } from "./spatial-affine";
import { emptyWorld, WorldRejected } from "./world-document";
import { WorldExecution } from "./world-execution";

test("only the granted authoring review can publish a converged spatial result", async () => {
  const id = worldId("feedback-test");
  const world = WorldExecution.open([emptyWorld(id)]);
  if (world instanceof WorldRejected) throw world;
  const base = world.read(id)!;
  const { authoring, review } = new Authoring(world).reviewed(grant(id, ["piece"]));
  const settled = await Effect.runPromise(
    runConvergence({
      initial: { x: 0, y: 0 },
      step: ({ x, y }) => ({ x: Math.min(3, x + 1), y }),
      residual: (previous, next) => Math.abs(next.x - previous.x),
      tolerance: 0,
      exact: [{ id: "seam", test: ({ x }) => x === 3 }],
      stepWork: 1,
      limits: { maxIterations: 16, maxWork: 100, maxPreviews: 2, yieldEvery: 1 },
      isCurrent: () => world.read(id) === base,
    }),
  );
  expect(world.read(id)).toBe(base);
  const interaction = review(base);
  const ticket = interaction.preview(() =>
    authoring.stageEdits(
      [
        {
          kind: "place",
          node: {
            id: nodeId("piece"),
            kind: "tile",
            parent: null,
            pose: transformAt(settled.value.x, settled.value.y),
          },
        },
      ],
      base,
    ),
  );
  if (!ticket || ticket instanceof WorldRejected) throw new Error("Expected a review ticket");
  expect(world.read(id)).toBe(base);
  expect(interaction.confirm(ticket)).toBeUndefined();
  expect(world.read(id)?.document.nodes).toMatchObject([
    { id: nodeId("piece"), pose: transformAt(3, 0) },
  ]);
});
