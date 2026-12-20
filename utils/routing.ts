import type { TransitMode } from "@/lib/gtfs";
import { isBusMode } from "./cities";
import type { RouteSummary, RouteVariant } from "./types/gtfs";

/** A station that can be used as a routing node. */
export interface RoutingStation {
  id: string;
  mode: TransitMode;
  name: string;
  lat: number;
  lon: number;
}

/** A route with its variants and the physical node for each stop id. */
export interface RoutingLine {
  mode: TransitMode;
  summary: RouteSummary;
  variants: RouteVariant[];
  stopNodes: ReadonlyMap<string, string>;
}

export interface RoutingNode extends RoutingStation {}

type RideEdge = {
  to: string;
  kind: "ride";
  routeKey: string;
  routeId: string;
  mode: TransitMode;
  /** Route variant identity; a journey stays on one variant while riding. */
  serviceKey: string;
  variantTripId: string;
  shapeId: string;
  durationMinutes: number;
};

type WalkEdge = {
  to: string;
  kind: "walk";
  distanceM: number;
  stopCount: 0;
};

type Edge = RideEdge | WalkEdge;

export interface RoutingGraph {
  nodes: ReadonlyMap<string, RoutingNode>;
  edges: ReadonlyMap<string, readonly Edge[]>;
  routes: ReadonlyMap<string, RouteSummary>;
}

export interface JourneyStop extends RoutingNode {}

export interface RideLeg {
  kind: "ride";
  mode: TransitMode;
  routeId: string;
  routeShortName: string;
  routeLongName: string;
  color: string;
  stops: JourneyStop[];
  /** Optional route geometry attached by the API response layer. */
  geometry?: [number, number][][];
  /** Stable route colour from the baked route summary. */
  routeColor?: string;
  /** Variant selected by the graph; used to draw only the travelled shape. */
  variantTripId?: string;
  shapeIds?: string[];
  /** Static estimate, not a live timetable prediction. */
  durationMinutes?: number;
}

export interface WalkLeg {
  kind: "walk";
  from: JourneyStop;
  to: JourneyStop;
  distanceM: number;
  durationMinutes?: number;
}

export type JourneyLeg = RideLeg | WalkLeg;

export interface Journey {
  from: JourneyStop;
  to: JourneyStop;
  legs: JourneyLeg[];
  transfers: number;
  rideStops: number;
  walkingMeters: number;
  /** Static estimate from ride distance, mode speeds, walking and transfers. */
  durationMinutes: number;
  /** Route keys used by ride legs, for alternative deduplication. */
  routeKeys?: string[];
}

export interface RoutingOptions {
  /** Maximum straight-line distance accepted for a station transfer. */
  walkingRadiusM?: number;
  /** Maximum total walking distance for one journey. */
  maxWalkingMeters?: number;
  /** Internal route bans used to produce distinct alternatives. */
  forbiddenRouteKeys?: readonly string[];
  /** Number of journey alternatives to return. */
  maxAlternatives?: number;
}

const DEFAULT_WALKING_RADIUS_M = 500;
const TRANSFER_MINUTES = 6;
const WALKING_METRES_PER_MINUTE = 80;
const MAX_WALK_EDGES = 2;
const DEFAULT_MAX_WALKING_METERS = 1_000;
const BUS_KM_PER_HOUR = 25;
const RAIL_KM_PER_HOUR = 42;
const STOP_MINUTES = 0.5;

const nodeKey = (mode: TransitMode, stopId: string) => `${mode}:${stopId}`;
const stateKey = (
  node: string,
  serviceKey: string | null,
  walkEdges = 0,
  walkMeters = 0,
) => `${node}|${serviceKey ?? ""}|w${walkEdges}|m${Math.round(walkMeters / 100)}`;
const routeKeyOf = (serviceKey: string) => serviceKey.split("#", 1)[0];

/** Metres between two latitude/longitude points. */
function haversine(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const radius = 6_371_000;
  const p1 = (lat1 * Math.PI) / 180;
  const p2 = (lat2 * Math.PI) / 180;
  const dp = ((lat2 - lat1) * Math.PI) / 180;
  const dl = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dp / 2) ** 2 +
    Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return radius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Stop-to-stop distance is a lower bound, not road distance or a timetable.
// Unlike a fixed cost per stop, it accounts for long express gaps.
function estimateRideMinutes(from: RoutingNode, to: RoutingNode, mode: TransitMode) {
  const meters = haversine(from.lat, from.lon, to.lat, to.lon);
  const speed = isBusMode(mode) ? BUS_KM_PER_HOUR : RAIL_KM_PER_HOUR;
  return STOP_MINUTES + meters * 60 / (speed * 1000);
}

const estimateWalkMinutes = (meters: number) => meters / WALKING_METRES_PER_MINUTE;

/**
 * Build a directed transit graph from baked route variants.
 *
 * A route variant is an ordered list, so only adjacent stops receive an edge.
 * This preserves one-way stops and prevents a route from being treated as an
 * undirected road. Walking edges use a spatial grid to avoid an O(n²) scan.
 */
export function buildRoutingGraph(
  stations: readonly RoutingStation[],
  lines: readonly RoutingLine[],
  options: RoutingOptions = {},
): RoutingGraph {
  const nodes = new Map<string, RoutingNode>();
  const edges = new Map<string, Edge[]>();
  const routes = new Map<string, RouteSummary>();

  for (const station of stations) {
    nodes.set(station.id, station);
    edges.set(station.id, []);
  }

  const addEdge = (from: string, edge: Edge) => {
    if (!nodes.has(from) || !nodes.has(edge.to)) return;
    edges.get(from)!.push(edge);
  };

  for (const line of lines) {
    const routeKey = `${line.mode}:${line.summary.route_id}`;
    routes.set(routeKey, line.summary);
    for (const variant of line.variants) {
      const ordered = variant.stopIds
        .map((stopId) => line.stopNodes.get(stopId))
        .filter((id): id is string => Boolean(id));
      for (let index = 0; index < ordered.length - 1; index += 1) {
        const from = ordered[index];
        const to = ordered[index + 1];
        const fromNode = nodes.get(from);
        const toNode = nodes.get(to);
        if (!fromNode || !toNode) continue;
        // A loop may revisit one node. Keeping the self-edge is harmless and
        // lets the variant remain a faithful directed sequence.
        addEdge(from, {
          to,
          kind: "ride",
          routeKey,
          routeId: line.summary.route_id,
          mode: line.mode,
          serviceKey: `${routeKey}#${variant.trip_id}`,
          variantTripId: variant.trip_id,
          shapeId: variant.shape_id,
          durationMinutes: estimateRideMinutes(fromNode, toNode, line.mode),
        });
      }
    }
  }

  const radius = options.walkingRadiusM ?? DEFAULT_WALKING_RADIUS_M;
  const cellSize = radius / 111_000;
  const buckets = new Map<string, string[]>();
  const cell = (node: RoutingNode) => [
    Math.floor(node.lat / cellSize),
    Math.floor(node.lon / cellSize),
  ] as const;
  for (const node of nodes.values()) {
    const [lat, lon] = cell(node);
    const key = `${lat}:${lon}`;
    const bucket = buckets.get(key) ?? [];
    bucket.push(node.id);
    buckets.set(key, bucket);
  }

  for (const node of nodes.values()) {
    const [latCell, lonCell] = cell(node);
    for (let lat = latCell - 1; lat <= latCell + 1; lat += 1) {
      for (let lon = lonCell - 1; lon <= lonCell + 1; lon += 1) {
        for (const candidateId of buckets.get(`${lat}:${lon}`) ?? []) {
          if (candidateId <= node.id) continue;
          const candidate = nodes.get(candidateId)!;
          const distanceM = haversine(
            node.lat,
            node.lon,
            candidate.lat,
            candidate.lon,
          );
          if (distanceM > radius) continue;
          addEdge(node.id, { to: candidate.id, kind: "walk", distanceM, stopCount: 0 });
          addEdge(candidate.id, { to: node.id, kind: "walk", distanceM, stopCount: 0 });
        }
      }
    }
  }

  return { nodes, edges, routes };
}

interface QueueEntry {
  state: string;
  node: string;
  serviceKey: string | null;
  walkEdges: number;
  walkMeters: number;
  score: number;
}

/** Small binary heap used by Dijkstra. */
class MinHeap {
  private values: QueueEntry[] = [];

  get length() {
    return this.values.length;
  }

  push(value: QueueEntry) {
    this.values.push(value);
    let index = this.values.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (this.values[parent].score <= value.score) break;
      this.values[index] = this.values[parent];
      index = parent;
    }
    this.values[index] = value;
  }

  pop(): QueueEntry | undefined {
    const top = this.values[0];
    const last = this.values.pop();
    if (!top || !last || this.values.length === 0) return top;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      if (left >= this.values.length) break;
      const right = left + 1;
      const child =
        right < this.values.length &&
        this.values[right].score < this.values[left].score
          ? right
          : left;
      if (this.values[child].score >= last.score) break;
      this.values[index] = this.values[child];
      index = child;
    }
    this.values[index] = last;
    return top;
  }
}

/** Find the journey with the lowest estimated travel time. */
export function findJourney(
  graph: RoutingGraph,
  fromId: string,
  toId: string,
  options: RoutingOptions = {},
): Journey | null {
  if (!graph.nodes.has(fromId) || !graph.nodes.has(toId)) return null;
  if (fromId === toId) {
    const station = graph.nodes.get(fromId)!;
    return {
      from: station,
      to: station,
      legs: [],
      transfers: 0,
      rideStops: 0,
      walkingMeters: 0,
      durationMinutes: 0,
    };
  }

  const start = stateKey(fromId, null, 0, 0);
  const distances = new Map<string, number>([[start, 0]]);
  const previous = new Map<string, { state: string; edge: Edge }>();
  const states = new Map<string, { node: string; serviceKey: string | null }>([
    [start, { node: fromId, serviceKey: null }],
  ]);
  const queue = new MinHeap();
  queue.push({
    state: start,
    node: fromId,
    serviceKey: null,
    walkEdges: 0,
    walkMeters: 0,
    score: 0,
  });
  let destination: string | null = null;

  while (queue.length) {
    const current = queue.pop()!;
    if (current.score !== distances.get(current.state)) continue;
    if (current.node === toId) {
      destination = current.state;
      break;
    }

    for (const edge of graph.edges.get(current.node) ?? []) {
      if (
        edge.kind === "walk" &&
        edge.distanceM > (options.walkingRadiusM ?? DEFAULT_WALKING_RADIUS_M)
      ) {
        continue;
      }
      if (
        edge.kind === "ride" &&
        options.forbiddenRouteKeys?.includes(edge.routeKey)
      ) continue;
      if (
        edge.kind === "ride" &&
        current.serviceKey !== null &&
        current.walkEdges > 0 &&
        routeKeyOf(current.serviceKey) === edge.routeKey
      ) {
        // Walking away from a service and boarding that same service again is
        // not a useful transfer. It creates misleading X -> walk -> X legs,
        // especially on looped or duplicated stop patterns.
        continue;
      }
      if (
        edge.kind === "ride" &&
        current.serviceKey !== null &&
        edge.serviceKey !== current.serviceKey &&
        routeKeyOf(current.serviceKey) === edge.routeKey
      ) {
        // Do not splice two route variants into one ride. A passenger can
        // change to another service at a stop, but cannot silently switch a
        // route's direction/pattern while remaining on the same vehicle.
        continue;
      }
      const nextService = edge.kind === "ride" ? edge.serviceKey : current.serviceKey;
      const walkEdges = edge.kind === "walk" ? current.walkEdges + 1 : 0;
      const walkMeters =
        current.walkMeters + (edge.kind === "walk" ? edge.distanceM : 0);
      if (edge.kind === "walk" && walkEdges > MAX_WALK_EDGES) continue;
      if (walkMeters > (options.maxWalkingMeters ?? DEFAULT_MAX_WALKING_METERS)) continue;
      const transfer =
        edge.kind === "ride" &&
        current.serviceKey !== null &&
        routeKeyOf(current.serviceKey) !== edge.routeKey;
      const cost =
        edge.kind === "walk"
          ? estimateWalkMinutes(edge.distanceM)
          : edge.durationMinutes + (transfer ? TRANSFER_MINUTES : 0);
      const nextState = stateKey(edge.to, nextService, walkEdges, walkMeters);
      const nextDistance = current.score + cost;
      if (nextDistance >= (distances.get(nextState) ?? Infinity)) continue;
      distances.set(nextState, nextDistance);
      states.set(nextState, { node: edge.to, serviceKey: nextService });
      previous.set(nextState, { state: current.state, edge });
      queue.push({
        state: nextState,
        node: edge.to,
        serviceKey: nextService,
        walkEdges,
        walkMeters,
        score: nextDistance,
      });
    }
  }

  if (!destination) return null;
  const steps: { from: string; to: string; edge: Edge }[] = [];
  for (let state = destination; state !== start; ) {
    const prior = previous.get(state);
    if (!prior) return null;
    const current = states.get(state)!;
    const before = states.get(prior.state)!;
    steps.push({ from: before.node, to: current.node, edge: prior.edge });
    state = prior.state;
  }
  steps.reverse();

  const legs: JourneyLeg[] = [];
  let rideStops = 0;
  let walkingMeters = 0;
  let rideMinutes = 0;
  for (const step of steps) {
    const from = graph.nodes.get(step.from)!;
    const to = graph.nodes.get(step.to)!;
    const previousLeg = legs.at(-1);
    if (step.edge.kind === "walk") {
      walkingMeters += step.edge.distanceM;
      if (previousLeg?.kind === "walk") {
        previousLeg.to = to;
        previousLeg.distanceM += step.edge.distanceM;
        previousLeg.durationMinutes = Math.max(
          1,
          Math.ceil(estimateWalkMinutes(previousLeg.distanceM)),
        );
      } else {
        legs.push({
          kind: "walk",
          from,
          to,
          distanceM: step.edge.distanceM,
          durationMinutes: Math.max(
            1,
            Math.ceil(estimateWalkMinutes(step.edge.distanceM)),
          ),
        });
      }
      continue;
    }
    rideStops += 1;
    rideMinutes += step.edge.durationMinutes;
    if (
      previousLeg?.kind === "ride" &&
      previousLeg.variantTripId === step.edge.variantTripId &&
      previousLeg.routeId === step.edge.routeId &&
      previousLeg.mode === step.edge.mode
    ) {
      previousLeg.stops.push(to);
      previousLeg.durationMinutes = (previousLeg.durationMinutes ?? 0) + step.edge.durationMinutes;
      if (!previousLeg.shapeIds?.includes(step.edge.shapeId)) {
        previousLeg.shapeIds = [...(previousLeg.shapeIds ?? []), step.edge.shapeId];
      }
    } else {
      const route = graph.routes.get(step.edge.routeKey);
      legs.push({
        kind: "ride",
        mode: step.edge.mode,
        routeId: step.edge.routeId,
        routeShortName: route?.route_short_name ?? step.edge.routeId,
        routeLongName: route?.route_long_name ?? step.edge.routeId,
        color: route?.route_color ?? "808080",
        routeColor: route?.route_color,
        variantTripId: step.edge.variantTripId,
        shapeIds: [step.edge.shapeId],
        durationMinutes: step.edge.durationMinutes,
        stops: [from, to],
      });
    }
  }

  const rideLegs = legs.filter((leg): leg is RideLeg => leg.kind === "ride").length;
  const routeKeys = legs
    .filter((leg): leg is RideLeg => leg.kind === "ride")
    .map((leg) => `${leg.mode}:${leg.routeId}`);
  return {
    from: graph.nodes.get(fromId)!,
    to: graph.nodes.get(toId)!,
    legs,
    // A transfer is a change between ride legs. Walking before the first ride
    // is access, not a transit transfer.
    transfers: Math.max(0, rideLegs - 1),
    rideStops,
    walkingMeters: Math.round(walkingMeters),
    durationMinutes: Math.max(
      1,
      Math.ceil(rideMinutes + estimateWalkMinutes(walkingMeters) + Math.max(0, rideLegs - 1) * TRANSFER_MINUTES),
    ),
    routeKeys,
  };
}

/** Convert a station + route detail into the compact line input. */
export function routingLine(
  mode: TransitMode,
  summary: RouteSummary,
  variants: RouteVariant[],
  stopNodes: ReadonlyMap<string, string>,
): RoutingLine {
  return { mode, summary, variants, stopNodes };
}

export { nodeKey };
