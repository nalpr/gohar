# Gohar · گوهر

**A wordless jewel box about owning your money.** Six small, beautiful lessons that most of us were never taught. There are almost no words: jewels, gold line icons, numbers where they matter, and a ghost fingertip that shows you what to do. It's made for a phone in portrait first.

▶ **Play:** https://nalpr.github.io/gohar/ · **Engine map:** https://nalpr.github.io/gohar/map/

Built on **[final-beast](https://github.com/nalpr/final-beast)**, vendored unmodified and pinned at `75938e1131…` (`vendor/FINAL_BEAST_COMMIT`, checked by `vendor/final-beast.sha256`).

## The story

Income falls like jewels from a golden sky. Every card in the box is one old secret. Pay yourself first, and before the leak. Plant early. Keep a shield for the storm. Ask higher than their first stone. Never hang everything on one star. Win a card and its jewel lights up in your crown. The crown is saved on your phone as a World document.

## How to play (no words needed)

- The **ghost fingertip** shows the move. Touch anywhere and it steps aside.
- **Drag** gold things: dividers, cups, the seed, your stone, the jewels.
- Press the big **gold jewel** button: ▶ to run, ✓ to seal, ✂ to cut.
- If something goes hungry, a **ruby teardrop** sits on it with an arrow, and the ghost shows the fix. A **✋** means "not yours to move".
- The top row of diamonds is your crown. ◁ goes back to the cards and ↻ starts the card again.

## The six cards

| # | Card | What you do | What it teaches | The engine decides |
| --- | --- | --- | --- | --- |
| 1 | 👑 **Split** | Slide two gold dividers to size three jars (👑 you · 🏠 needs · ✨ joy), then pour 12 jewels | Split every income on purpose, with a share for yourself | A fixed-step **physical trial** pours them. The landed poses are **checkpointed** into the World, and each jar is counted by **semantic query** |
| 2 | 〰 **First** | Put cups along a golden river. A 🕳 leak sits mid-river | Pay yourself (and needs) *before* everyday spending eats the rest | Cups move by **reviewed authoring** (preview ticket → confirm). The leak is outside your **grant**, so the engine refuses it (✋). The order comes from a **path** plus a **query** |
| 3 | 🌱 **Grow** | Plant a 2-jewel seed at an age from 25 to 45. Reach 👑 (40) by 65 | Compounding: starting early beats starting big | Each year is a **typed signal** travelling the sky path on our clock. Growth is a **discrete feedback** step over a **dependency graph** (this year reads last year) |
| 4 | 🛡 **Shield** | Set how many months the vault holds (▲▼). Six calm moons, then a 4-moon storm | An emergency runway of a few months' costs, but not everything (keep some joy) | The vault is a **reusable construction** with a `months` parameter. The engine materializes one slot member per month |
| 5 | ⚖ **Ask** | They offer 5. Your worth is 7. Drag your stone, then seal | Anchor high and never take the first offer, but not so high they leave | Every ask is a **reviewed ticket**. The haggle is a real **convergence** with an exact condition ("they stay"). Their stone is not yours (✋) |
| 6 | ⭐ **Threads** | Re-hang nine jewels across three stars (🌙 ☀ ⭐), then ✂ | Don't tie all your money to one person or source | A **physical trial** with distance **joints**: impulses snap the cut star's threads (`break` events → **signal**). A **saved selection** remembers the doomed strand, and the poses are **checkpointed**. "Kept" is a **semantic query** |

## final-beast: used, not used, made our own

Generated in detail in [`CATALOG.md`](CATALOG.md) and on the [map page](https://nalpr.github.io/gohar/map/). Gaps are in [`FRICTION.md`](FRICTION.md).

**Used for real (each one decides something in play):**
- World documents and headless execution: `emptyWorld`, `WorldExecution` (open, prepare, commit, export), `writeWorld`/`readWorld` for saved progress.
- Reviewed authoring: `Authoring.reviewed(grant)` → `review(base).preview(stageEdits)` → `confirm(ticket)`, with authority refusals as gameplay (FIRST, ASK).
- Semantic queries and selections: `readSemanticView`, `compileSemanticQuery` (`type` ∩ `within` polygon, axis order), `liveSelection`, `captureSelection` + `resolveSelection` (the strand that gets cut).
- Physical trials: `compilePhysical`, `startPhysicalTrial`, `checkpoint` port, `checkpointPhysical` (SPLIT pour, THREADS joints, impulses and `break` events).
- Typed signals: `compileSignals`, `openSignalNetwork` (`send`/`advance`/`ingest`), `signalPoint` (GROW years, THREADS snaps).
- Feedback and dependencies: `compileDependencyEvaluation`, `evaluateDependencies`, `openDiscreteFeedback` (compounding) and `runConvergence` with exact conditions and previews (haggle).
- Reusable constructions with parameters: `ReusableDefinition` with `repeat` bound to a public `months` input, `instantiate`, and `parameters`/`set` edits.
- Paths: `makePath` → `in(local).sample/closest` (the river, ordering) and document paths as signal routes.
- Snap guides: `defineSnapRules`, `chooseSnap` (river slots with a latched guide, seed plots).
- `transformAt`, `constructionPoint` (where the vault's repeated slots are), and ids (`worldId`, `nodeId`, `instanceId`, `definitionId`, `definitionVersion`).

**Available but not used (yet):** the live Pixi World session (`startWorld`, `pixiHost`), navigation, entrances and Lenses, observation and `frameQuery`, the collective tool (`captureSemanticCollective`/`openCollectiveTool` translate, rotate and scale), relationship participants, attach/arrange/align/distribute edits, path runs, reusable `detach`/`extract`, `openTemporalFeedback`, behavior timelines and note audio, motion and Nape collision queries, Area evaluation, named selections stored in documents, fracture, fluids, motors. The catalog lists every one with its file and line.

**Missing from the engine, so we made our own:** jewel and icon drawing, touch-first hit areas and drags, fitting a phone portrait layout, the ghost-hand tutorial and feelings, ordering along a path, jar regions bounded by moving nodes, the moon-by-moon runway story, and on-device saving. See `FRICTION.md` for each.

## Mobile first

- Portrait phones from 360×640 to 430×932 first. Landscape and desktop also work: the table sits centred and the action jewel moves beside it.
- `100dvh`, safe-area insets, `touch-action: none`, a fixed body, and `user-scalable=no`, so there's no pull-to-refresh, double-tap zoom or scroll fights.
- Pointer events only (touch, pen and mouse alike), with no hover states. Every target is at least 30 stage units, about 58–60px on a phone, so above 44px.
- One request for the game script. No images and no web fonts: every visual is vector geometry.

## Build and proof

```sh
bun install
bun run verify          # typecheck, model tests, catalog freshness, build
bun run proof           # headless Chrome: touch-emulated 390×844 and 360×640, plus desktop
```

`tools/levels-proof.mjs` plays every card under a **touch-emulated mobile context** (CDP touch events become pointer events). For each card it checks the tutorial, a wrong move with its engine-read advice, the win the engine verifies, and the crown surviving a reload. Screenshots go to `/workspace/gohar-shots/` (`<context>-<card>-{tutorial,advice,win}.png`).

## Layout

- `src/engine.ts` is the one door into the vendored engine. `tools/catalog.ts` fails the build if the door carries an unused name.
- `src/models/*` are headless, engine-backed rules for each card (tested in `models.test.ts`).
- `src/levels/*` are the views: Pixi drawing and touch only.
- `src/kit/*` holds the stage, the drawing and the coach.
