/**
 * The one door into the real final-beast engine: vendored unmodified from
 * nalpr/final-beast@75938e1 under ../vendor/final-beast (checked by vendor/final-beast.sha256).
 * Nothing else in src/ imports the vendor tree; tools/catalog.ts maps every name below.
 * Most names come from the renderer-free surface (src/headless.ts); physics and signals are
 * documented capabilities that headless.ts does not re-export (see FRICTION.md), so they are
 * imported from their own modules here.
 */
// ids
export { definitionId, definitionVersion, instanceId, nodeId, worldId } from "../vendor/final-beast/src/headless";
// World documents + headless execution
export { emptyWorld, readWorld, writeWorld, WorldRejected, type WorldDocument } from "../vendor/final-beast/src/headless";
export { WorldExecution, checkpoint } from "../vendor/final-beast/src/headless";
export { transformAt } from "../vendor/final-beast/src/headless";
export { constructionPoint, type ConstructionEdit } from "../vendor/final-beast/src/headless";
// reviewed authoring (grant-bound preview → confirm)
export { Authoring, grant } from "../vendor/final-beast/src/headless";
// semantic queries + selections (wins are read from these)
export { readSemanticView, compileSemanticQuery, liveSelection, captureSelection, resolveSelection } from "../vendor/final-beast/src/headless";
// reusable constructions with parameters
export { type ReusableDefinition } from "../vendor/final-beast/src/headless";
// paths
export { makePath } from "../vendor/final-beast/src/headless";
// fixed-step physical trials with explicit checkpoint publish (not in headless.ts)
export { compilePhysical, startPhysicalTrial, checkpointPhysical, type PhysicalDefinition, type PhysicalSample } from "../vendor/final-beast/src/physics";
// typed signals delivered on our clock (not in headless.ts)
export { compileSignals, openSignalNetwork, signalPoint, type SignalDelivery } from "../vendor/final-beast/src/signal";
// feedback + dependency evaluation (compounding is a discrete feedback; the haggle converges)
export { compileDependencyEvaluation, evaluateDependencies, DependencyRejected, openDiscreteFeedback, runConvergence, FeedbackRejected } from "../vendor/final-beast/src/headless";
// snap guides (spatial tool; not in headless.ts)
export { chooseSnap, defineSnapRules } from "../vendor/final-beast/src/spatial-tool";
