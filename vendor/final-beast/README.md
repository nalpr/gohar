# Final Beast

A programmable spatial World foundation. Authored records, constraint solving and committed World authority are renderer-independent; PixiJS projects them; XState coordinates interaction lifecycles; Effect owns scoped dependencies and resources.

[Capability composition guide](docs/capabilities.md): public entry points, working consumers, and a discovery → preflight → review example.

## Environment

The repository pins its toolchain in `mise.toml`:

- Node 26.14.0
- Bun 1.4.5
- Agent Browser 0.43.0 (mise-managed npm tool)
- `@effect/tsgo` 0.74.1, supplying TypeScript 7.0.2 and the Effect-patched compiler
- `oxlint` 1.95.0 and `tsrs` 7.1.0-beta.tsrs5

`typescript` and `oxlint-tsgolint` are intentionally not installed: `effect-tsgo` supplies its supported compiler, and the pinned `tsrs` lane provides type-aware Oxlint input.

```sh
mise install
mise run install
mise run verify
mise run verify:collision
mise run typecheck:tsrs
```

`mise run verify` is the same gate in an interactive shell and a fresh agent session. `bun run dev` serves <http://127.0.0.1:3500/>.

Project `opencode.json` retains a single Effect-aware server entry for LSP-capable clients. OpenCode V2 [preserves this configuration but does not run LSP servers](https://opencode.ai/docs/migrate-v1/#supported-fields-without-direct-native-equivalents). The configured `effect-tsgo` command answers a standalone LSP hover; use the pinned CLI gates in OpenCode V2. Agent Browser is checked with:

```sh
agent-browser doctor --offline --quick
```

## Architecture

| Layer | Responsibility |
|---|---|
| **Contracts** | Effect Schema owns World documents, records, references, authoring commands, grants, and domain errors. Brands distinguish World, node, relationship, definition, instance, Area and entrance IDs, operation identity, revisions, allocation and runtime ticks. World v2 still encodes ordinary strings, numbers and records. |
| **Computation** | Renderer-free affine math, translation equations, constraint solving, path geometry, path-run compilation and parametric evaluation. |
| **Construction** | `world-construction.ts` stages ordinary edits into a detached construction. It validates hierarchy, transforms, relationships, paths, reusable records and ownership. |
| **Authority** | `world-execution.ts` owns committed snapshots, revisions, allocation floors and publication. The composition root hands out a detached `WorldReader`, grant-bound staging, review admission and trusted automation as separate runtime capabilities. |
| **Runtime** | Simulation, motion, observation and behavior own independent runtime state. Simulation receives one lineage-bound `WorldCheckpoint`; only an explicit checkpoint publishes through World authority. |
| **Physics** | `physics.ts` compiles authored rigid bodies, joints, sensors, fluids, materials and filters into placed definitions, then opens independent fixed-step trials over a private Nape `Space`. Fracture is runtime-only. |
| **Signals** | `signal.ts` validates typed ports and paths, then delivers departure-time or live geometry through an explicit tick. Physical events, query membership and behaviors compose without a scene controller. |
| **Lifecycles** | `world.ts` owns the interaction lease; `navigation-chart.ts` owns the visit stack and handoff phase; `prepared-composition.ts` stages, binds and adopts one pending construction; `behavior.ts` isolates cue, condition and outcome failures per playback. |
| **Adapters** | `spatial-world.ts` owns native Pixi mounts and local resource scopes; `pixi-world.ts` owns the renderer session and reports readiness only after a successful first paint; example scenes project committed Worlds. |
| **Examples** | `examples/catalog.ts` lazily loads independent consumers. Each example owns its vocabulary, geometry, UI, assets and tests; no example imports another. |

### Spatial authoring

The composition root issues the ports; no tool supplies a grant during staging:

```ts
const { authoring, review } = new Authoring(authority).reviewed(grant)
const interaction = review(expected)
const ticket = interaction.preview(() => authoring.stageEdits(edits, expected))
// On the matching user confirmation:
if (ticket && !(ticket instanceof WorldRejected)) interaction.confirm(ticket)
```

Ordinary operation steps are `place`, `group`, `attach`, `arrange`, `translate` and `line-end`. A planter row composes these steps. Arrangement target roles bind local axes as well as anchors, and distribution roles must resolve to different nodes; there is no optional `distinct` flag. Both compiled operations and direct edits use the same per-step authorization over the evolving draft.

Reusable definitions support `instantiate`, `parameters`, `detach` and `extract`. Detach ends the definition dependency while retaining every member identity as ordinary, reserved structure. Extract captures the effective top-level construction as a new definition and either detaches the source (`preserve`) or re-keys it without changing identities (`link`). Both survive World v2 export and restore.

A grant independently names the World, node targets, allowed World metadata changes and any reusable instances it may edit. A stationary anchor, scope, reference or local frame can still require permission. Staging checks actual effects as well, including descendants, solver followers, path/binding metadata and reusable placement ownership. An instance grant covers only its validated managed members during its own edit, not external followers or its separate root-node and library permissions.

`Candidate` is inspectable, not publishable. A review admits the exact candidate from its paired stager at the current committed snapshot. Confirmation consumes the exact issued ticket. Trusted automation receives `perform`/`apply` for its own fixed grant; it cannot adopt someone else's candidate.

### Semantic composition

- `compileSemanticQuery` composes identity, type, capability, hierarchy, connectivity, named selection, and spatial predicates over an explicit read scope. Queries can order by identity, authored order, distance, or axis. Spatial reads use authored geometry and explicit mappings; they do not query artwork or grant mutation. Live subscriptions report ordered changes and source revisions or ticks.
- `captureSelection` fixes identity and order while geometry stays live. Named selections store captured references or a live query in the World document. Deletion invalidates exact references; name-following and remapping are explicit. Lens inspection can use the same identities. Optional authoring records extend World v2 without requiring existing v2 files to change.
- `captureSemanticCollective` and `openCollectiveTool` turn resolved targets into a reviewed translate, rotate, or positive uniform scale. The default pivot is the centroid of normalized direct drivers; an adjusted pivot belongs to the tool. `Authoring.reviewedWorlds` and `automationWorlds` bind separate grants, capture read-only dependencies, and stage one atomic publication. Preview includes solver followers and automatic relationship or reference changes.
- A relationship binding maps selection members to ordered, local anchor roles. A failed transition exposes the attempted membership and blockers and keeps the existing valid edge. Revalidation uses a fixed grant supplied by the composition root. An operation may read another World, but an individual constraint solves in its owning World.
- `compileDependencyEvaluation` rejects implicit cycles and identifies their causes. Explicit boundaries can read the previous accepted state. `openDiscreteFeedback`, `openTemporalFeedback`, and `runConvergence` evaluate detached state; speculative rounds never publish. A successful result still needs an authorized World operation.

World commits revalidate the captured read revisions and semantic dependency topology. Reference invalidation is part of the authored footprint: a foreign document change requires its own grant and expected base. Historical restore is conservative about exact references to names retired by the current lineage. Query-driven Lens framing and inspection read the same typed results without entering or changing a World.

### Worlds and observation

`WorldExecution` publishes all affected Worlds atomically before delivering observations. Observer registrations have independent lifetimes; a throwing consumer cannot suppress later delivery, and re-registering the same callback cannot receive a pre-disposal event. A delivered snapshot may be older than a fresh `read()`.

Observation admits a committed snapshot with a revision or a runtime sample with a tick. Runtime samples have neither a committed revision nor the identity required for authoring.

Entrances bind a source object to a destination World and initial framing. `navigation-chart.ts` is the only owner of the visit stack and handoff phase; the Pixi adapter only interpolates apertures and sends semantic commit or cancel. A visit captures the exact source Lens; return restores it. Previews never receive interaction authority and never share scene nodes with another aperture.

### Reusable constructions and paths

Reusable definitions use ordinary World node, path and relationship records. Exact-version instances, nested parameter bindings, sparse overrides, stable surviving members and lineage allocation floors are supported. `reset-placement` restores definition-authored placement and re-solves its connected definition-owned component; external conflicts reject atomically.

Path geometry is pure: line, quadratic, cubic, orthogonal, freeform, closed and shared-junction paths. Sampling reports position, tangent, segment, distance and proportion with explicit reject/clamp/wrap policies. Path-run definitions compile bounded frame-local extent; live and pinned instances share the same structural reflow.

### Runtime capabilities

- **Simulation** uses independent fixed steps, explicit phase lifecycle, stale detection and atomic checkpoints through a single-World `WorldCheckpoint` port.
- **Motion** integrates velocity and acceleration through the structural solver and reports requested/resolved displacement.
- **Collision** uses independently authored geometry, explicit participation/filtering, query-only or blocking colliders, and one checked clipped alternative. `collision-nape.ts` implements the shared query policy over a dedicated, never-stepped Nape index. The old Rapier proof suite is retained as the parity oracle and now runs against Nape.
- **Physical trials** compile authored rigid bodies, native joints, forces, impulses, motors, sensors, fluid regions, materials and filters. Each trial owns one private `Space`, a fixed step and detached reads. `physicalCheckpoint` publishes only accepted dynamic poses, and only through the caller's lineage-bound checkpoint port. Runtime fracture never writes authored topology.
- **Signals** declare typed ports, a path, an arrival anchor and departure-time or live geometry. Delivery is driven by the consumer's tick, so a physical trial, a query result and a behavior cue share one deterministic clock. Cycles require an explicit boundary and are rejected at compilation.
- **Behavior** compiles bounded Schema definitions into XState songs with Effect-clock timing. A throwing condition ends only its own playback; a rejected or defective action is reported while later authored cues continue in order, and a consumer outcome callback cannot stop peers.
- **Areas** evaluate authored regions at member anchors; their readings feed appearance and expression only.

## Examples

Examples are lazy catalog entries, not a compatibility surface. Open
`/?example=<id>`; an unknown or missing id renders the catalog.

- `?example=garden` — Music Garden: independent Worlds, reusable planting, Areas, instrument, save/restore and exact Lens return.
- `?example=bridge` — Bridge: linked/pinned path runs, snapping, clamp rejection and document restore. It shares no vocabulary with Printworks.
- `?example=printworks` — Counterweight Printworks: press registration, reusable type with surviving identities, review cancel/confirm, bounded behavior and a fixed-step trial with an explicit checkpoint.
- `?example=materials-bench` — two fixed-step physical trials over one committed construction, sensor-driven signals, runtime fracture, a detached fixture and extraction as a new definition.
- `?example=acoustic-canopy` — lasso and mixed named selection, collective handles across mapped Worlds, live distribution with conflict recovery, and reviewed feedback.
- `?example=registration-jig` — independent captured cut list, cross-World quarter-turn, guide staleness and follower authority.

The former Anchor, Language Room and Story Machine scenes were retired. Their
unique semantics moved to core contract tests and the Printworks journey:
revision-bound review, read-only secondary observation and declared behavior
playback.

Trusted Chromium lanes:

```sh
session=$(agent-browser session id --scope worktree --prefix final-beast)
agent-browser --session "$session" open 'http://127.0.0.1:3500/?example=printworks'
CDP=$(agent-browser --session "$session" get cdp-url) bun examples/printworks/printworks.browser.ts
CDP=$(agent-browser --session "$session" get cdp-url) bun examples/printworks/pointer-chord.browser.ts
CDP=$(agent-browser --session "$session" get cdp-url) bun examples/bridge/bridge.browser.ts
CDP=$(agent-browser --session "$session" get cdp-url) bun examples/acoustic-canopy/acoustic-canopy.browser.ts
AGENT_BROWSER_SESSION="$session" bun examples/registration-jig/registration.browser.ts
agent-browser --session "$session" close
```

The Printworks journey drives native wheel and mouse input, asserts exact visit
return, exercises cancel/confirm and the trial checkpoint, and checks a
secondary Lens against the committed revision. `pointer-chord.browser.ts`
preserves the native multi-button regression. `bridge.browser.ts` is the
independent consumer parity check.

## Verification

| Guarantee | Primary evidence |
|---|---|
| Affine and path mathematics | `spatial-affine.test.ts`, `path-geometry.test.ts`, and seeded Effect `Arbitrary` properties in `spatial-properties.test.ts` |
| Relationship solving | `attachment.test.ts`, `alignment.test.ts`, `distribution.test.ts`, `paths.test.ts` |
| Schema and document contracts | `schema-contracts.test.ts`, `world-execution.test.ts`, `structural-edit.test.ts` |
| Identity and restore | `identity.test.ts`, `relationship-edit.test.ts`, `reusable-construction.test.ts` |
| Transactional authority | `world-execution.test.ts`, `authoring-composition.test.ts`, and Phase 4 runtime and compiler controls |
| Statechart transitions | `statecharts.test.ts`, `navigation-chart.test.ts`, `behavior.test.ts`, `simulation.test.ts` |
| Resource ownership | `world.test.ts`, `garden-projection.test.ts`, `simulation.test.ts` |
| Independent composition | `garden-cutover.test.ts`, `reusable-display.test.ts`, `examples/printworks/printworks.test.ts` |
| Example isolation | `verify:boundaries` (no core→example imports, no example→example imports, renderer-free headless bundle) |
| Trusted browser interaction | `examples/printworks/printworks.browser.ts`, `pointer-chord.browser.ts`, `examples/bridge/bridge.browser.ts` |
| Semantic composition | `semantic-query.test.ts`, `selection.test.ts`, `semantic-publication.test.ts`, `collective-transform.test.ts`, and the two new example journeys |
| Controlled feedback | `dependency-evaluation.test.ts`, `feedback.test.ts`, `feedback-authoring.test.ts` |
| Physics trials | `physics.test.ts`, including twin determinism, sensors, fluids, motors, runtime fracture, checkpoint eligibility and stale rejection |
| Signal composition | `signal.test.ts`, including port validation, cycles, departure versus live geometry and physical-event ingestion |
| Detach and extract | `reusable-lifecycle.test.ts`, including identity preservation, reserved roots and World v2 round-trip |
| Collision backend | `verify:collision` with the installed `@newkrok/nape-js` pin and the retained parity proofs |
| Independent physical consumer | `examples/materials-bench/headless.test.ts` |
| Lazy physics | `verify:boundaries` checks the production entry reaches no Nape bytes through static imports |

`bun test --coverage` is indicative only; browser adapters and the Nape lane are verified outside the Bun coverage run.

### Measured production cost

Measured with Bun 1.4.5, browser target, minified, against the built `dist` and cold Chromium request sets. Startup is the document, stylesheet and the statically reachable entry JavaScript. An example activation is the extra set a page requests after the catalog.

| Path | Raw | gzip | Brotli |
|---|---:|---:|---:|
| Startup (HTML + CSS + entry JS) | 607,010 B | 193,355 B | 166,187 B |
| Printworks activation, no physics | 409,283 B | 125,214 B | 110,687 B |
| Materials Bench activation, with physics | 1,100,114 B | 266,056 B | 216,373 B |
| Bench scene chunk (scene + model + physics + signals + Nape) | 729,055 B | 156,318 B | 119,585 B |
| Physics/bench marginal over Printworks | 690,831 B | 140,842 B | 105,686 B |

The marginal includes the different consumer scene, so it is an upper bound for the physics capability. A cold catalog page requested only the entry chunk; the Materials Bench requested the lazy chunks, and none of them appears in the startup set. `verify:boundaries` fails if any Nape byte becomes statically reachable from the production entry, and it includes an eager-import negative control.

### Collision proof artifact

`mise run verify:collision` runs the retained query, blocking and observation proofs against the installed `@newkrok/nape-js@3.43.5` (`632f134b14bf513a4fbc6ef2c29ded8889c54b30`, MIT). The proofs were written against the shared `CollisionQueries` contract, so the same assertions establish parity: cast fraction `0.445`, wall ray `0.495`, the clipped alternative `3.4921875` and the explicit checkpoint. The package is pinned in `package.json` and `bun.lock`.

## Limits

- World v2 is the only supported document version. V1 is rejected, not migrated.
- No history, replay, rewind, branching, nonuniform resize, cross-World constraint solving, or general path authoring.
- Spatial queries use scans and bounded approximations for general boundaries. Curve subdivision uses a tolerance of `1e-4` in the comparison space; if the outline budget runs out, the read reports indeterminate geometry. Ellipse boundary comparisons use a sampled outline where no analytic test applies. Participant cycle validation conservatively tracks geometry in the declared search Worlds.
- Motion blocking remains translation-only: one clipped alternative, no sliding or depenetration. The physical trial is a separate capability with its own dynamics.
- Physics determinism is same-runtime, same-platform repeatability under identical fixed steps, inputs, construction order and configuration. Cross-platform bit-exactness and lossless rollback of a running `Space` are not claimed; native snapshots reset clock, listeners and sleep state.
- Fracture is runtime-only. It requires a polygon body, is seeded for repeatability and never publishes topology into the authored World.
- Physics is an optional lazy chunk. A World with no physical definition opens, edits, restores and renders without evaluating Nape.
- Collision contact normals use the witness direction when it agrees with body separation, otherwise the center axis. Sweep normals and fractions are exact; blocking decisions use the sweep.
- A signal route carries one in-flight delivery at a time; a second send rejects as `busy`. Route cycles reject at compilation and need an explicit boundary contract rather than an implicit loop.
- Cartographic/resource logistics, general behavior arbitration, live definition rollout and cross-World structural transfer remain future accepted-direction work.
- Examples are experiments. Their removal must not remove a capability or its independent control. Core tests and `src/headless.ts` must run without the `examples/` directory.
