import { Effect, Exit, Scope } from "effect";
import {
  WorldExecution, WorldRejected, checkpoint, checkpointPhysical, compilePhysical, compileSemanticQuery,
  liveSelection, nodeId, readSemanticView, startPhysicalTrial, transformAt, worldId,
  type ConstructionEdit, type PhysicalDefinition, type PhysicalSample, type WorldDocument,
} from "../engine";

/** Stage units: every level is authored on a 400×700 portrait table (y down). */
export const STAGE = { w: 400, h: 700 } as const;

export function must<T>(value: T, what = "engine"): Exclude<T, Error | undefined> {
  if (value instanceof Error || value === undefined) throw new Error(`${what}: ${value instanceof Error ? JSON.stringify({ ...value, message: value.message }) : "missing"}`);
  return value as Exclude<T, Error | undefined>;
}

export const node = (id: string, kind: string, x: number, y: number) => ({ id: nodeId(id), kind, parent: null, pose: transformAt(x, y) });

/** One headless World authority per level. */
export class Table {
  readonly execution: WorldExecution;
  readonly world;
  constructor(readonly doc: WorldDocument) {
    this.execution = must(WorldExecution.open([doc]), "open");
    this.world = worldId(doc.id);
  }
  read() {
    return must(this.execution.read(this.world), "read");
  }
  /** Committed origin of a node (world frame). */
  at(id: string) {
    const n = this.read().document.nodes.find((x) => x.id === id);
    return n ? { x: n.pose.x, y: n.pose.y } : undefined;
  }
  apply(edits: readonly ConstructionEdit[]) {
    const prepared = this.execution.prepare([{ world: this.world, edits }]);
    if (prepared instanceof WorldRejected) return prepared;
    const committed = this.execution.commit(prepared);
    return committed instanceof WorldRejected ? committed : committed[0]!;
  }
  moveTo(id: string, x: number, y: number) {
    const p = this.at(id)!;
    if (p.x === x && p.y === y) return this.read();
    return this.apply([{ kind: "move", id: nodeId(id), edit: { translate: { x: x - p.x, y: y - p.y } } }]);
  }
  /** Engine fact: ids of nodes of `kind` inside an axis-aligned rect, via a semantic query. */
  within(kind: string, r: { x: number; y: number; w: number; h: number }, order?: "x" | "y") {
    const view = readSemanticView(this.execution, { worlds: [this.world] });
    const q = must(
      compileSemanticQuery({
        where: {
          kind: "intersection",
          terms: [
            { kind: "type", name: kind },
            { kind: "within", operand: { kind: "polygon", points: [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }] } },
          ],
        },
        ...(order ? { order: { kind: "axis", coordinate: order, space: { kind: "world", world: this.world } } } : {}),
      }),
      "query",
    );
    return liveSelection(view, q).resolve(view).members.map((m) => String((m as { id: string }).id));
  }
  /** Engine fact: every node of `kind`, in the engine's axis order. */
  ordered(kind: string, axis: "x" | "y") {
    const view = readSemanticView(this.execution, { worlds: [this.world] });
    const q = must(compileSemanticQuery({ where: { kind: "type", name: kind }, order: { kind: "axis", coordinate: axis, space: { kind: "world", world: this.world } } }), "query");
    return liveSelection(view, q).resolve(view).members.map((m) => String((m as { id: string }).id));
  }
  export() {
    return must(this.execution.export(this.world), "export");
  }
}

/**
 * A fixed-step physical trial bound to the Table's committed snapshot. It lives in its own
 * Scope (closed by stop()). publish() checkpoints accepted dynamic poses back into the World.
 */
export function openTrial(table: Table, def: PhysicalDefinition, seed = 7) {
  const compiled = must(compilePhysical(def, table.read()), "compile physics");
  const port = checkpoint(table.execution, table.world);
  const scope = Effect.runSync(Scope.make());
  const trial = Effect.runSync(Scope.provide(scope)(startPhysicalTrial(compiled, { port }, { seed })));
  must(trial.start(), "start");
  let sample: PhysicalSample = trial.snapshot();
  const events: PhysicalSample["events"][number][] = [];
  return {
    trial,
    compiled,
    get sample() {
      return sample;
    },
    events,
    step(commands: Parameters<typeof trial.step>[0] = []) {
      sample = must(trial.step(commands), "step");
      events.push(...sample.events);
      return sample;
    },
    settled() {
      return sample.bodies.every((b) => b.sleeping || compiled.bodies.find((c) => c.id === b.id)?.type !== "dynamic" || Math.hypot(b.velocity.x, b.velocity.y) < 2);
    },
    publish(ids: readonly string[]) {
      return must(checkpointPhysical(port, trial, ids), "checkpoint");
    },
    stop() {
      trial.stop();
      Effect.runSync(Scope.close(scope, Exit.void));
    },
  };
}
export type Trial = ReturnType<typeof openTrial>;
