import { compileColliders } from "./collision-geometry";
import type { CollisionQueries } from "./collision-query";
import { stageConstruction } from "./world-construction";
import { emptyWorld } from "./world-document";

function ok<A>(value: A): Exclude<A, Error>;
function ok(value: unknown) {
  if (value instanceof Error) throw value;
  return value;
}

function check(condition: unknown, diagnostic: string): asserts condition {
  if (!condition) throw new Error(diagnostic);
}

const point = (x: number, y = 0) => ({ x, y });
const circle = (id: string, x: number, participation: "block" | "query" = "block") => ({
  id,
  center: point(x),
  space: { kind: "world" },
  shape: { kind: "circle", radius: 0.5 },
  participation,
  category: 1,
  mask: 1,
});
const near = (a: number, b: number, tolerance = 1e-5) => Math.abs(a - b) <= tolerance;

/** Runs against prepared queries; the backend owns engine acquisition. */
export function proveCollisionQueries(queries: CollisionQueries) {
  const world = ok(stageConstruction(emptyWorld("query-proof")));
  const definition = ok(
    compileColliders({
      world: world.document.id,
      version: 1,
      colliders: [
        circle("mover", 0),
        circle("touch", -1),
        circle("penetrating", -0.75, "query"),
        { ...circle("excluded", 0.25), category: 2 },
        {
          ...circle("wall", 5),
          rotation: Math.PI / 2,
          shape: { kind: "box", halfWidth: 3, halfHeight: 0.05 },
        },
        circle("twin-b", 9, "query"),
        circle("twin-a", 9, "query"),
        { ...circle("toucher", 20), center: { x: 20, y: 1.5 } },
        { ...circle("off-center", 19), center: { x: 19, y: 1.5 } },
        circle("a|b", 30),
        circle("c", 34),
        circle("a", 40),
        circle("b|c", 46),
        {
          id: "plate",
          center: { x: 20, y: 0 },
          space: { kind: "world" },
          shape: { kind: "box", halfWidth: 2, halfHeight: 1 },
          participation: "block",
          category: 1,
          mask: 1,
        },
        { ...circle("masked", 4.5), category: 2 },
      ],
    }),
  );
  const scene = ok(queries.scene(definition, world));
  const touch = ok(scene.contact("mover", "touch"));
  check(touch?.kind === "touch" && near(touch.separation, 0), "Touch must not be penetration");
  check(near(touch.normal.x, -1), "Contact normal points out of the first shape");
  const overlap = ok(scene.overlaps("mover"));
  check(
    overlap.length === 1 && overlap[0]?.b === "penetrating" && near(overlap[0].separation, -0.25),
    "Only admitted penetrations appear in overlaps; query-only shapes are visible",
  );
  check(
    ok(scene.contact("penetrating", "mover"))?.normal.x === 1,
    "Reversing pair reverses normal",
  );
  check(ok(scene.contact("mover", "excluded")) === null, "Mutual masks filter contact");
  check(ok(scene.contact("mover", "mover")) === null, "A collider never hits itself");
  check(ok(scene.contact("mover", "wall")) === null, "A separated pair has no contact");
  check(
    ok(scene.sweep("mover", "penetrating", point(10)))?.kind === "initial-overlap",
    "Initial penetration reports fraction zero even when moving away",
  );
  check(ok(scene.sweep("mover", "touch", point(10))) === null, "Touch does not block departure");
  check(ok(scene.sweep("mover", "touch", point(0, 5))) === null, "Tangent touch is admissible");
  check(ok(scene.sweep("mover", "touch", point(-1)))?.fraction === 0, "Closing touch hits at zero");
  const hit = ok(scene.sweep("mover", "wall", point(10)));
  check(
    hit?.kind === "hit" && near(hit.fraction, 0.445),
    "A thin, rotated obstacle still blocks a sweep",
  );
  check(
    near(hit.pointA.x, 4.95) && near(hit.pointB.x, 4.95) && near(hit.normal.x, 1),
    "Sweep witnesses and normal must be in World space",
  );
  check(
    near(ok(scene.sweep("mover", "wall", point(8), point(-2)))?.fraction ?? -1, hit.fraction),
    "Relative motion includes the target translation",
  );
  check(
    ok(scene.sweep("mover", "wall", point(10), point(10))) === null,
    "Equal translations cannot hit",
  );
  const ray = ok(scene.ray(point(0), point(10), { category: 1, mask: 1 }));
  check(
    ray[0]?.collider === "mover" && ray[0].kind === "initial-overlap" && ray[0].normal === null,
    "Ray from inside reports a distinct initial overlap",
  );
  check(
    ray
      .slice(-2)
      .map(({ collider }) => collider)
      .join(",") === "twin-a,twin-b",
    "Equal hit fractions are ordered by stable ID",
  );
  check(
    ray.some(({ collider, fraction }) => collider === "wall" && near(fraction, 0.495)) &&
      !ray.some(({ collider }) => collider === "excluded"),
    "Finite ray respects filters and reports a normalized fraction",
  );
  check(
    ok(scene.ray(point(1), point(4), { category: 1, mask: 1 })).length === 0,
    "No hit beyond ray end",
  );
  check(
    scene.ray(point(0), point(0), { category: 1, mask: 1 }) instanceof Error,
    "Reject zero ray",
  );
  check(
    ok(scene.sweep("toucher", "plate", point(1))) === null,
    "Tangent motion along a flat face is not blocked by an off-center contact",
  );
  check(
    ok(scene.sweep("off-center", "plate", point(1))) === null,
    "Tangent motion on the near side of a flat face is not blocked by the center axis",
  );
  check(
    near(ok(scene.sweep("a|b", "c", point(10)))?.fraction ?? -1, 0.3) &&
      near(ok(scene.sweep("a", "b|c", point(10)))?.fraction ?? -1, 0.5),
    "Pair identity cannot alias across a delimiter in collider IDs",
  );
  check(
    near(ok(scene.sweep("mover", "wall", point(10)))?.fraction ?? -1, 0.445),
    "An unrelated collider does not change a pairwise cast",
  );
  check(scene.sweep("mover", "wall", point(1e6)) instanceof Error, "Reject out-of-range sweep");
  check(scene.contact("absent", "wall") instanceof Error, "Reject unknown identity");
  const farScene = ok(
    queries.scene(
      ok(
        compileColliders({
          world: world.document.id,
          version: 1,
          colliders: [
            circle("a", 8185),
            {
              ...circle("b", 8190),
              shape: { kind: "box", halfWidth: 0.0625, halfHeight: 0.0625 },
            },
          ],
        }),
      ),
      world,
    ),
  );
  check(
    near(ok(farScene.sweep("a", "b", point(6)))?.fraction ?? -1, (5 - 0.5 - 0.0625) / 6, 1e-3),
    "Thin obstacles remain observable near the edge of the numeric envelope",
  );
  const repeated = JSON.stringify(hit);
  for (let i = 0; i < 500; i++) {
    check(
      JSON.stringify(ok(scene.sweep("mover", "wall", point(10)))) === repeated,
      "Stable repeated result",
    );
  }
  return {
    castFraction: hit.fraction,
    rayWallFraction: ray.find(({ collider }) => collider === "wall")?.fraction,
  };
}
