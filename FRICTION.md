# FRICTION — final-beast@75938e1 as Gohar met it

Gaps and sharp edges hit while building Gohar on the vendored engine, with what we did about them. Line refs are into `vendor/final-beast/src/`.

## Engine gaps and sharp edges

1. **`headless.ts` leaves out three documented capabilities.** `docs/capabilities.md` tells consumers to compose physical trials (`physics.ts`), typed signals (`signal.ts`) and snap guides (`spatial-tool.ts` `chooseSnap`/`defineSnapRules`), but `src/headless.ts` does not re-export them (it re-exports `openCollectiveTool` only). `src/engine.ts` deep-imports those modules.
2. **The query-order error is misleading.** `{ order: { kind: "axis", coordinate: "y" } }` without `space` fails with *"Expected no excess property at ["order"]["coordinate"]"*, which comes from the union, before the real *"Missing key at space"*. Took a read of `semantic-query.ts:458` to see why.
3. **Nodes are points to spatial queries.** `within`/`intersects` test a node's origin, and Areas are fixed authored rects or ellipses. An Area can't follow moving nodes (our jars are bounded by draggable dividers). So we build polygon operands from committed divider poses for each query (`models/split.ts` `jarRect`).
4. **No "order along a path" in queries.** Queries order by authored, identity, distance-to-operand or axis. For river order we query the cups, then sort them with `makePath(...).in(local).closest(p).distance` (`models/first.ts` `order`).
5. **Only one signal per route can be in flight**, and a busy route **rejects** rather than queues. If a slow frame catches up several years in one tick, the year signals collide. We had to send each year at its own logical instant (`models/grow.ts`). In THREADS, nine joints snap in the same step, so only one `snap` signal is delivered and the other eight are rejected as `busy`. A per-route queue or a fan-out policy would fit event bursts.
6. **No way to remove or cut a joint by command** (commands are impulse, force, velocity and motor). We cut a source by setting `breakUnderForce` and a `maxForce` on its distance joints, then firing impulses that snap them. That works, and the `break` events are real, but it depends on tuning.
7. **A failed convergence hides its evidence inside the Effect `Cause`.** `runConvergence` fails with `FeedbackRejected` (with `unmet` and `previews`), and in a synchronous consumer you get it by walking the `Exit` (`models/ask.ts` `findRejected`). A small `toResult` helper would help.
8. **Long-lived trials in a browser need a hand-held `Scope`.** `startPhysicalTrial` is scoped, so a game that keeps a trial across animation frames does `Scope.make` / `Scope.provide` / `Scope.close` itself (`models/base.ts` `openTrial`). An `openPhysicalTrial(...) → { trial, dispose }` would be friendlier.
9. **A reusable parameter edit needs the member ids in its grant.** Setting `months` on the vault needs the instance plus every materialized member in `grant`. There's no helper that says "the grant for instance X", so we collect the members by id prefix (`models/shield.ts`). The materials-bench example uses `isReusableMemberId` for the same thing.
10. **A trial goes stale on any World edit.** That's correct by design, but it means every level must lock input while a pour or cut runs.
11. **There's no renderer-free text or icon kit**, and headless Chrome has no colour-emoji font. Everything you see (gems, crown, house, moon, shears, seal, door…) is drawn as Pixi geometry in `src/kit/draw.ts`.

## Missing from the engine, so Gohar made its own

| Need | Our own piece |
| --- | --- |
| Drawing jewels, icons, frames | `src/kit/draw.ts` (Pixi Graphics, no images, no fonts) |
| Touch-first input: hit areas ≥ 30 stage units (~60px), drags, taps, first-touch | `src/kit/stage.ts` |
| Fitting a portrait table below the chrome, with a band for the action jewel | `Stage.fit` |
| Wordless tutorial (ghost fingertip) and feelings or advice | `src/kit/coach.ts` |
| Order along a path | `models/first.ts` `order` (engine path `closest`) |
| Jar regions bounded by moving nodes | `models/split.ts` `jarRect` → polygon query |
| Moon-by-moon runway story | `models/shield.ts` `story` (plain logic over the engine-read `months`) |
| Saving progress to the device | `localStorage` holding the engine's `writeWorld` text (`models/progress.ts`) |
