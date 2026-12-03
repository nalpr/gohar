import { Data, Schema } from "effect";
import { nodeId, type NodeId, type WorldId } from "./contracts";
import { makePath, PathRejected, type PathSpec } from "./path-geometry";
import { applyAffine, type Affine, type Point } from "./spatial-affine";
import type { PhysicalEvent, PhysicalSample } from "./physics";
import type { WorldSnapshot } from "./world-execution";
import type { Construction } from "./world-construction";

const Name = Schema.NonEmptyString;
const TIME_EPSILON = 1e-9;

export const SignalKindSchema = Schema.Literals([
  "pulse",
  "contact",
  "sensor",
  "fluid",
  "break",
  "query",
  "note",
  "light",
]);
export type SignalKind = typeof SignalKindSchema.Type;

export const SignalPayloadSchema = Schema.Struct({
  kind: SignalKindSchema,
  value: Schema.Finite,
  label: Schema.optionalKey(Name),
});
export type SignalPayload = typeof SignalPayloadSchema.Type;

export const SignalEndpointSchema = Schema.Struct({ node: Name, port: Name });
export type SignalEndpoint = typeof SignalEndpointSchema.Type;

export const SignalPortSchema = Schema.Struct({
  node: Name,
  name: Name,
  accepts: Schema.Array(SignalKindSchema).check(Schema.isMinLength(1)),
});
export type SignalPort = typeof SignalPortSchema.Type;

export const SignalRouteSchema = Schema.Struct({
  id: Name,
  from: SignalEndpointSchema,
  to: SignalEndpointSchema,
  path: Name,
  arrival: Name,
  /** The only payload kind this route carries. */
  payload: SignalKindSchema,
  /** Departure-time geometry is captured at send; live geometry follows the committed path. */
  policy: Schema.Literals(["departure-time", "live"]),
  unitsPerSecond: Schema.Finite.check(Schema.isGreaterThan(0)),
});
export type SignalRoute = typeof SignalRouteSchema.Type;

export const SignalBindingSchema = Schema.Struct({
  route: Name,
  on: Schema.Literals(["contact", "sensor", "fluid", "break", "fracture"]),
  from: Schema.optionalKey(Name),
  to: Schema.optionalKey(Name),
  label: Schema.optionalKey(Name),
});
export type SignalBinding = typeof SignalBindingSchema.Type;

export const SignalDefinitionSchema = Schema.Struct({
  id: Name,
  version: Schema.Literal(1),
  world: Name,
  ports: Schema.Array(SignalPortSchema).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  routes: Schema.Array(SignalRouteSchema).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  bindings: Schema.Array(SignalBindingSchema).check(Schema.isMaxLength(64)),
});
export type SignalDefinition = typeof SignalDefinitionSchema.Type;

export class SignalRejected extends Data.TaggedError("SignalRejected")<{
  readonly reason:
    | "definition"
    | "identity"
    | "port"
    | "path"
    | "cycle"
    | "busy"
    | "payload"
    | "source"
    | "range";
  readonly detail?: string;
}> {}
const reject = (reason: SignalRejected["reason"], detail?: string) =>
  new SignalRejected({ reason, detail });
const decodeDefinition = Schema.decodeUnknownResult(SignalDefinitionSchema);
const decodePayload = Schema.decodeUnknownResult(SignalPayloadSchema, {
  onExcessProperty: "error",
});
const key = (endpoint: SignalEndpoint) => `${endpoint.node}:${endpoint.port}`;
const payloadKind = (event: SignalBinding["on"]): SignalKind =>
  event === "fracture" ? "pulse" : event;

export type SignalGeometry = Readonly<{
  spec: PathSpec;
  matrix: Affine;
  distance: number;
  revision: number;
}>;
export type CompiledRoute = Readonly<{
  authored: SignalRoute;
  from: NodeId;
  to: NodeId;
  geometry: SignalGeometry;
}>;
export type CompiledSignals = Readonly<{
  _tag: "CompiledSignals";
  definition: SignalDefinition;
  routes: readonly CompiledRoute[];
  bindings: readonly SignalBinding[];
}>;

function measure(
  view: Construction,
  revision: number,
  route: SignalRoute,
): SignalGeometry | SignalRejected {
  const path = view.document.paths.find(({ frame }) => frame === route.path);
  const anchor = path?.anchors.find(({ id }) => id === route.arrival);
  const pose = view.poses.find(({ id }) => id === route.path);
  if (!path || !anchor || !pose) return reject("path", route.id);
  const curve = makePath(path.spec);
  if (curve instanceof PathRejected) return reject("path", route.id);
  const metric = curve.in({ kind: "local" });
  if (metric instanceof PathRejected) return reject("path", route.id);
  const end = metric.sample(anchor.at, anchor.policy);
  if (end instanceof PathRejected) return reject("path", route.id);
  return {
    spec: path.spec,
    matrix: pose.matrix,
    distance: end.distance,
    revision,
  };
}

/**
 * Validate declared ports, payload compatibility, geometry, identities and
 * explicit cycles once. A route cycle is rejected rather than resolved
 * implicitly: feedback loops need an explicit delay or boundary contract.
 */
export function compileSignals(
  input: unknown,
  view: Construction,
): CompiledSignals | SignalRejected {
  const decoded = decodeDefinition(input, { onExcessProperty: "error" });
  if (decoded._tag === "Failure") return reject("definition");
  const definition = decoded.success;
  if (definition.world !== view.document.id) return reject("definition", "world");
  const nodes = new Set<string>(view.document.nodes.map(({ id }) => id));
  const ports = new Map<string, SignalPort>();
  for (const port of definition.ports) {
    if (!nodes.has(port.node)) return reject("port", port.node);
    const id = `${port.node}:${port.name}`;
    if (ports.has(id)) return reject("identity", id);
    ports.set(id, port);
  }
  const routes: CompiledRoute[] = [];
  const seen = new Set<string>();
  for (const route of definition.routes) {
    if (seen.has(route.id)) return reject("identity", route.id);
    seen.add(route.id);
    if (!nodes.has(route.from.node) || !nodes.has(route.to.node)) return reject("port", route.id);
    if (route.from.node === route.to.node) return reject("cycle", route.id);
    const from = ports.get(key(route.from));
    const to = ports.get(key(route.to));
    if (!from || !to) return reject("port", route.id);
    if (!from.accepts.includes(route.payload) || !to.accepts.includes(route.payload))
      return reject("payload", route.id);
    const geometry = measure(view, 0, route);
    if (geometry instanceof SignalRejected) return geometry;
    routes.push({
      authored: route,
      from: nodeId(route.from.node),
      to: nodeId(route.to.node),
      geometry,
    });
  }
  for (const binding of definition.bindings) {
    if (!seen.has(binding.route)) return reject("definition", binding.route);
    const route = definition.routes.find(({ id }) => id === binding.route)!;
    if (route.payload !== payloadKind(binding.on)) return reject("payload", binding.route);
    if (binding.from !== undefined && binding.to !== undefined && binding.from === binding.to)
      return reject("payload", binding.route);
  }
  const adjacency = new Map<string, string[]>();
  for (const route of definition.routes) {
    const list = adjacency.get(route.from.node) ?? [];
    list.push(route.to.node);
    adjacency.set(route.from.node, list);
  }
  const visiting = new Set<string>();
  const done = new Set<string>();
  const visit = (id: string): string | undefined => {
    if (visiting.has(id)) return id;
    if (done.has(id)) return;
    visiting.add(id);
    for (const next of adjacency.get(id) ?? []) {
      const cycle = visit(next);
      if (cycle !== undefined) return cycle;
    }
    visiting.delete(id);
    done.add(id);
    return;
  };
  for (const node of adjacency.keys()) {
    const cycle = visit(node);
    if (cycle !== undefined) return reject("cycle", cycle);
  }
  return Object.freeze({
    _tag: "CompiledSignals" as const,
    definition,
    routes: Object.freeze(routes),
    bindings: Object.freeze(definition.bindings),
  });
}

export type SignalDelivery = Readonly<{
  route: string;
  from: SignalEndpoint;
  to: SignalEndpoint;
  payload: SignalPayload;
  departed: number;
  arrived: number;
  /** The committed revision used for the geometry that delivered this signal. */
  revision: number;
  sequence: number;
}>;
export type SignalFlight = Readonly<{
  route: string;
  payload: SignalPayload;
  departed: number;
  changedAt: number;
  due: number;
  travelled: number;
  speed: number;
  geometry: SignalGeometry;
}>;
export type SignalState =
  | Readonly<{ kind: "idle" }>
  | Readonly<{ kind: "travelling"; flight: SignalFlight }>
  | Readonly<{ kind: "delivered"; delivery: SignalDelivery }>
  | Readonly<{ kind: "cancelled"; route: string }>;

export type SignalWorldRead = Readonly<{
  read: (world: WorldId) => WorldSnapshot | undefined;
}>;

/**
 * A tick-driven signal network. It owns no clock: the consumer supplies the
 * same fixed-step time as the physical trial, so delivery is deterministic.
 * One in-flight signal per route keeps backpressure explicit.
 */
export function openSignalNetwork(
  compiled: CompiledSignals,
  reader: SignalWorldRead,
  world: WorldId,
  source?: object,
) {
  const routes = new Map(compiled.routes.map((route) => [route.authored.id, route]));
  const flights = new Map<string, SignalFlight>();
  const deliveries: SignalDelivery[] = [];
  const outcomes = new Map<string, SignalState>();
  let sequence = 0;
  let closed = false;
  const snapshot = (): WorldSnapshot | undefined => reader.read(world);
  const current = (route: CompiledRoute): SignalGeometry | SignalRejected => {
    const view = snapshot();
    if (!view) return reject("path", route.authored.id);
    return measure(view, Number(view.revision), route.authored);
  };
  const push = (delivery: SignalDelivery) => {
    outcomes.set(delivery.route, { kind: "delivered", delivery });
    deliveries.push(delivery);
    if (deliveries.length > 256) deliveries.splice(0, deliveries.length - 256);
  };
  const send = (routeId: string, input: unknown, at: number): SignalFlight | SignalRejected => {
    if (closed) return reject("definition", "closed");
    if (!Number.isFinite(at) || at < 0) return reject("range");
    const route = routes.get(routeId);
    if (!route) return reject("identity", routeId);
    if (flights.has(routeId)) return reject("busy", routeId);
    const decoded = decodePayload(input);
    if (decoded._tag === "Failure") return reject("payload", routeId);
    if (decoded.success.kind !== route.authored.payload) return reject("payload", routeId);
    const geometry = current(route);
    if (geometry instanceof SignalRejected) return geometry;
    const flight = {
      route: routeId,
      payload: decoded.success,
      departed: at,
      changedAt: at,
      due: at + (geometry.distance / route.authored.unitsPerSecond) * 1000,
      travelled: 0,
      speed: route.authored.unitsPerSecond,
      geometry,
    };
    flights.set(routeId, flight);
    outcomes.set(routeId, { kind: "travelling", flight });
    return flight;
  };
  const advance = (at: number): readonly SignalDelivery[] => {
    if (!Number.isFinite(at) || at < 0) return [];
    const due = [...flights.values()]
      .filter((flight) => flight.due <= at + TIME_EPSILON)
      .sort((a, b) => (a.due === b.due ? (a.route < b.route ? -1 : 1) : a.due - b.due));
    const sent: SignalDelivery[] = [];
    for (const flight of due) {
      const route = routes.get(flight.route)!;
      const delivery = {
        route: flight.route,
        from: route.authored.from,
        to: route.authored.to,
        payload: flight.payload,
        departed: flight.departed,
        arrived: flight.due,
        revision: flight.geometry.revision,
        sequence: sequence++,
      };
      flights.delete(flight.route);
      push(delivery);
      sent.push(delivery);
    }
    return Object.freeze(sent);
  };
  return {
    route: (id: string) => routes.get(id),
    send,
    /** Trace live flights with the committed path. An earlier arrival always wins. */
    refresh: (at: number) => {
      const view = snapshot();
      if (!view) return;
      for (const [id, flight] of flights) {
        const route = routes.get(id)!;
        if (route.authored.policy !== "live" || Number(view.revision) <= flight.geometry.revision)
          continue;
        if (flight.due <= at) continue;
        const measured = measure(view, Number(view.revision), route.authored);
        if (measured instanceof SignalRejected) continue;
        const travelled =
          flight.travelled + ((at - flight.changedAt) * route.authored.unitsPerSecond) / 1000;
        const next = {
          ...flight,
          travelled,
          changedAt: at,
          geometry: measured,
          due:
            at +
            (Math.max(0, measured.distance - travelled) / route.authored.unitsPerSecond) * 1000,
        };
        flights.set(id, next);
        outcomes.set(id, { kind: "travelling", flight: next });
      }
    },
    advance,
    /**
     * Map typed physical events to declared bindings. Events keep their own step
     * time, and each event is admitted before its due signal is delivered, so a
     * batched advance behaves exactly like one step at a time.
     */
    ingest: (sample: PhysicalSample, at: number) => {
      if (source !== undefined && sample.token !== source)
        return Object.freeze({
          rejected: Object.freeze([reject("source", String(sample.definition))]),
          delivered: Object.freeze([]),
        });
      const rejected: SignalRejected[] = [];
      const delivered: SignalDelivery[] = [];
      const events = [...sample.events].sort((a, b) => Number(a.tick) - Number(b.tick));
      for (const event of events) {
        const eventAt = at - (Number(sample.tick) - Number(event.tick)) * sample.stepMs;
        for (const delivery of advance(eventAt)) delivered.push(delivery);
        for (const binding of compiled.bindings) {
          if (binding.on !== event.kind) continue;
          if (!matches(event, binding.from, binding.to)) continue;
          const route = compiled.routes.find(({ authored }) => authored.id === binding.route);
          if (!route) continue;
          const outcome = send(
            binding.route,
            {
              kind: payloadKind(binding.on),
              value: Number(event.tick),
              ...(binding.label ? { label: binding.label } : {}),
            },
            Math.max(0, eventAt),
          );
          if (outcome instanceof SignalRejected) rejected.push(outcome);
        }
      }
      for (const delivery of advance(at)) delivered.push(delivery);
      return Object.freeze({
        rejected: Object.freeze(rejected),
        delivered: Object.freeze(delivered),
      });
    },
    /** Describe entry and exit from a query result as typed payloads. */
    membership: (
      before: readonly string[],
      after: readonly string[],
      routeId: string,
      at: number,
    ) => {
      const prior = new Set(before);
      const next = new Set(after);
      const entered = after.filter((id) => !prior.has(id));
      const exited = before.filter((id) => !next.has(id));
      const rejected: SignalRejected[] = [];
      for (const id of [...entered, ...exited]) {
        const outcome = send(
          routeId,
          { kind: "query", value: entered.includes(id) ? 1 : 0, label: id },
          at,
        );
        if (outcome instanceof SignalRejected) rejected.push(outcome);
      }
      return Object.freeze(rejected);
    },
    inFlight: () => Object.freeze([...flights.values()]),
    deliveries: () => Object.freeze([...deliveries]),
    state: (routeId: string) => outcomes.get(routeId) ?? { kind: "idle" as const },
    close: () => {
      closed = true;
      flights.clear();
    },
  };
}
export type SignalNetwork = ReturnType<typeof openSignalNetwork>;

function matches(event: PhysicalEvent, from: string | undefined, to: string | undefined) {
  if (event.kind === "break")
    return (from === undefined || event.joint === from) && (to === undefined || event.joint === to);
  if (event.kind === "fracture")
    return (from === undefined || event.body === from) && (to === undefined || event.body === to);
  if (from !== undefined && to !== undefined)
    return (event.a === from && event.b === to) || (event.a === to && event.b === from);
  if (from !== undefined) return event.a === from || event.b === from;
  if (to !== undefined) return event.a === to || event.b === to;
  return true;
}

/** The World-space point of an in-flight signal, using its captured geometry. */
export function signalPoint(flight: SignalFlight, at: number): Point | undefined {
  const curve = makePath(flight.geometry.spec);
  if (curve instanceof PathRejected) return;
  const metric = curve.in({ kind: "local" });
  if (metric instanceof PathRejected) return;
  const distance = Math.min(
    flight.geometry.distance,
    Math.max(
      0,
      flight.travelled + ((Math.min(at, flight.due) - flight.changedAt) * flight.speed) / 1000,
    ),
  );
  const sample = metric.sample({ kind: "distance", value: distance }, "clamp");
  if (sample instanceof PathRejected) return;
  return applyAffine(flight.geometry.matrix, sample.position);
}

/** Payload kind each declared endpoint accepts. */
export function signalPorts(compiled: CompiledSignals) {
  return compiled.definition.ports.map((port) => ({
    node: port.node,
    port: port.name,
    accepts: port.accepts,
  }));
}
