# Composing with Final Beast

Use [`src/headless.ts`](../src/headless.ts) from a programmable consumer. The composition root opens authored World v2 documents and gives consumers a `WorldReader`, fixed-grant Authoring ports, or both. Use native Pixi geometry for the presentation. Keep authored intent, view state and the renderer in your consumer.

| Need | Compose these | Working proof |
| --- | --- | --- |
| Read objects, anchors, paths, Areas and relationships | `readSemanticView` and `compileSemanticQuery`. Declare the readable Worlds and any mappings to a common frame. Queries can combine identities, hierarchy, connectivity, capabilities and spatial predicates, then order results. | [Query contracts](../src/semantic-query.test.ts) |
| Keep an ordered cut-list, a live rule, or a saved selection | `captureSelection` fixes ordered exact references; `liveSelection` binds query references while membership changes. Named World selections persist a captured list or query. Specify `binding: "name"` only to follow reuse of a name. | [Selection contracts](../src/selection.test.ts) |
| Stage one or many changes | Use `Authoring.reviewed(grant)` for one World, `reviewedWorlds(grants)` for several. Stage ordinary edits or compile a role-bound operation. `preview` issues a review ticket; `confirm` publishes only that ticket while its bases and dependencies are valid. | [Review contracts](../src/collective-transform.test.ts), [Printworks](../examples/printworks/scene.ts) |
| Discover and check a collective action | `captureSemanticCollective` takes the result and the **same** evaluated snapshots and mappings; `openCollectiveTool` exposes `discover`, `preflight`, `preview`, `confirm` and `cancel`. Translate, rotate and positive uniform scale use a common frame. The centroid uses normalized direct drivers; followers and references do not vote. | [Registration Jig](../examples/registration-jig/registration.ts), [Acoustic Canopy](../examples/acoustic-canopy/interaction.ts) |
| Frame and inspect query results | `createObservation(initial, hitTargets, readView)` gives each Lens local state. `frameQuery(query, viewport, { space })` fits all members; add `member` to frame an index in declared order. `inspectQuery` captures exact ordered identities; `semanticSelection()` re-resolves them. | [Lens contracts](../src/observation.test.ts), [Registration Jig](../examples/registration-jig/registration.ts) |
| Keep a constraint bound to live membership | Bind a named selection to declared local anchor roles with `RelationshipParticipants`. The owner supplies a separate fixed relationship grant. A failed transition reports the attempted members and typed failure while keeping the last valid edge. | [Publication contracts](../src/semantic-publication.test.ts) |
| Compose reusable geometry | Use authored nodes, paths and edges in `ReusableDefinition`. Instantiate exact versions, then set/reset public parameters with `reusable` edits. Exposed placements and `reset-placement` use the same review model. | [Reusable contracts](../src/reusable-construction.test.ts) |
| Attach, align, distribute, snap or reshape a path | Use the `attach`, `arrange`, `revise-relationship`, `path` and `line-end` edit variants. `makePath` measures and samples in explicit spaces. Snap guides are temporary suggestions until a tool commits an edit. | [Construction commands](../src/world-construction.ts), [Bridge](../examples/bridge/bridge-span.ts), [Path contracts](../src/paths.test.ts) |
| Enter and observe Worlds | Entrances name a destination and initial Lens. Navigation owns the visit stack and exact Lens return; previews and secondary Lenses have no edit or entry authority. | [Navigation](../src/world-navigation.ts), [Printworks](../examples/printworks/scene.ts) |
| Compose timed or feedback behavior | `compileBehavior` and `startPlayback` run scoped cues. `compileDependencyEvaluation` declares read/write ordering and delayed reads; `openDiscreteFeedback`, `openTemporalFeedback` and `runConvergence` own acceptance policy. Stage a successful structural result through Authoring. | [Feedback authoring](../src/feedback-authoring.test.ts), [Behavior contracts](../src/behavior.test.ts) |
| Simulate motion and optional collision | `compileSimulation` and `startSimulationSession` separate fixed-step runtime from committed snapshots. A lineage-bound `checkpoint` publishes explicitly. Motion goes through the constraint solver; `openNapeCollisionQueries()` supplies bounded translation blocking. | [Simulation contracts](../src/simulation.test.ts), [Motion adapter](../src/motion.ts), [Collision proof](../src/motion-blocking.proof.ts) |
| Run a physical trial | `compilePhysical` binds authored bodies to concrete nodes or exposed reusable anchors. `startPhysicalTrial` opens one private fixed-step `Space`; commands, typed events, fluids, joints and runtime fracture stay in that trial. `physicalCheckpoint` prepares exact structural edits; only your `WorldCheckpoint` publishes them. | [Physics contracts](../src/physics.test.ts), [Materials Bench](../examples/materials-bench/model.ts) |
| Compose typed signals | `compileSignals` validates ports, paths, arrival anchors and explicit cycles. `openSignalNetwork` sends departure-time or live geometry, ingests physical events and query membership, and delivers on your tick. | [Signal contracts](../src/signal.test.ts), [Headless consumer](../examples/materials-bench/headless.test.ts) |
| Detach or extract a reusable construction | `detach` ends the definition dependency while preserving member identities as ordinary reserved structure. `extract` captures the effective construction as a new definition; `link` re-keys the source without changing identities, `preserve` detaches it. | [Lifecycle contracts](../src/reusable-lifecycle.test.ts) |

## Discover, preflight, then review

```ts
const result = resolveSelection(view, selection);
const capture = captureSemanticCollective(result, view, bases);
if (capture instanceof WorldRejected) return capture;

const tool = openCollectiveTool({ authoring: reviewedWorlds, capture });
if (tool instanceof WorldRejected) return tool;

const rotation = tool.discover().find(({ kind }) => kind === "rotate");
if (rotation?.availability === "unavailable") return rotation.cause;

const intent = { kind: "rotate", radians: Math.PI / 2 } as const;
const outcome = tool.preflight(intent);
if (outcome.kind === "blocked") return outcome.cause;
if (outcome.kind === "feasible") showImpacts(outcome.worlds);

// When the caller asks to start a review:
const ticket = tool.preview(intent);
if (ticket && !(ticket instanceof WorldRejected)) showReview(ticket);
// On explicit confirmation of this exact preview: tool.confirm(ticket).
```

- **Availability** checks the direct driver roles against a fixed grant; it does not predict followers. Generic multi-World clients can use `reviewedWorlds.checkAvailability(requirements)` and `reviewedWorlds.preflight(changes, bases)` for ordinary edits.
- **Feasibility** stages through the normal preparation path and discards its token. Its report has footprints and every read revision in `sources`, including implicit relationship reads. The collective tool revalidates the sources for the same intent at preview. Generic callers can pass `outcome.sources` to `review.preview(changes, outcome.sources)` to hold their preflight evidence to the same rule. Inspect `WorldRejected.denied`, `.blockers`, `.semanticIssues`, `.dependency` and `.participant` for typed causes. A feasible structural edit can still have a last-valid participant conflict in `world.view.participantStatus`.
- **Confirmation** grants no new rights. Include read-only guides as bases, not grants. If an operation would persist invalidation in another authored document, include both that World's expected base and the permission for the affected record type. Direct driver pins remain fixed in the combined relationship solve.
- **Framing** is read-only. Specify `{ kind: "world", world }` or `{ kind: "comparison" }`. A lone World without mappings supplies its own comparison frame; a multi-World comparison needs a mapping for every member World. Points keep the current zoom if their collective extent is zero; paths use conservative control hulls. Unresolved queries, missing mappings and targets without authored geometry refuse framing without moving the Lens. A framing command never enters a World.

Examples are disposable. Reuse the engine methods and typed outcomes, not the examples' Pixi hierarchy, UI state, or fixture vocabulary. Cross-World constraints, general history/replay, authored fracture topology and nonuniform resize are outside this capability surface.
