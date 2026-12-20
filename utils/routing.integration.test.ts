import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { buildRoutingGraph, findJourney, type RoutingLine, type RoutingStation } from "./routing";
import type { RouteDetail, RouteSummary, StationIndexEntry } from "./types/gtfs";
import { getRoutingGraph } from "../lib/gtfs";
import type { TransitMode } from "../lib/gtfs";

const root = path.join(process.cwd(), "data");
const read = <T>(file: string) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8")) as T;

test("the baked Transjakarta graph routes between real route-1 stops", () => {
  const mode: TransitMode = "gtfs";
  const entries = read<StationIndexEntry[]>(`${mode}/stops.json`);
  const summaries = read<RouteSummary[]>(`${mode}/routes.json`);
  const summary = summaries.find((route) => route.route_id === "1")!;
  const detail = read<RouteDetail>(`${mode}/routes/1.json`);
  const stations: RoutingStation[] = entries.map((entry) => ({
    id: `${mode}:${entry.id}`,
    mode,
    name: entry.name,
    lat: entry.lat,
    lon: entry.lon,
  }));
  const byStop = new Map(
    entries
      .filter((entry) => entry.routes.includes("1"))
      .flatMap((entry) =>
        detail.stops
          .filter((stop) => stop.stop_name === entry.name)
          .map((stop) => [stop.stop_id, `${mode}:${entry.id}`] as const),
      ),
  );
  const line: RoutingLine = {
    mode,
    summary,
    variants: detail.variants,
    stopNodes: byStop,
  };
  const first = byStop.get(detail.stops[0].stop_id)!;
  const last = byStop.get(detail.stops.at(-1)!.stop_id)!;
  const journey = findJourney(buildRoutingGraph(stations, [line], { walkingRadiusM: 5 }), first, last, {
    walkingRadiusM: 5,
  });

  assert.ok(journey);
  const ride = journey.legs.find((leg) => leg.kind === "ride");
  assert.ok(ride);
  assert.equal(ride.routeId, "1");
  assert.ok(ride.variantTripId);
  assert.equal(ride.shapeIds?.length, 1);
  assert.ok(journey.rideStops > 1);
  assert.ok(journey.durationMinutes > 0);
});

test("routing graph excludes tourist bus services", async () => {
  const graph = await getRoutingGraph(["gtfs"], 1);
  const touristEdges = [...graph.edges.values()].flat().filter(
    (edge) => edge.kind === "ride" && edge.routeId === "BW4",
  );
  assert.equal(touristEdges.length, 0);
});

test("routing graph keeps only primary route variants", async () => {
  const { getRoutingGraph, getRouteDetail } = await import("../lib/gtfs");
  const detail = (await getRouteDetail("1", "gtfs"))!;
  const primaryTrips = new Set(
    detail.variants.filter((variant) => variant.kind === "utama").map((variant) => variant.trip_id),
  );
  const graph = await getRoutingGraph(["gtfs"], 1);
  const routeEdges = [...graph.edges.values()].flat().filter(
    (edge) => edge.kind === "ride" && edge.routeId === "1",
  );
  assert.ok(routeEdges.length > 0);
  assert.ok(routeEdges.every((edge) => edge.kind === "ride" && primaryTrips.has(edge.variantTripId)));
});

test("primary 2A geometry stops at the first Grogol call", async () => {
  const { getRoutingGraph, getRouteDetail, searchStations } = await import("../lib/gtfs");
  const { trimJourneyLegs } = await import("./routing-trim");
  const from = (await searchStations("Kayu Jati", 20, "gtfs")).find((hit) => hit.name === "Kayu Jati")!;
  const to = (await searchStations("Grogol Reformasi", 20, "gtfs")).find((hit) => hit.name === "Grogol Reformasi")!;
  const graph = await getRoutingGraph(["gtfs"], 500);
  const journey = findJourney(graph, `gtfs:${from.id}`, `gtfs:${to.id}`, { walkingRadiusM: 500 });
  assert.ok(journey);
  const details = new Map([
    ["gtfs:4", (await getRouteDetail("4", "gtfs"))!],
    ["gtfs:2A", (await getRouteDetail("2A", "gtfs"))!],
  ]);
  const route2a = trimJourneyLegs(journey.legs, details).find((item) => item.leg.routeId === "2A");
  assert.ok(route2a);
  assert.equal(route2a.stops.at(-1)?.name, "Grogol");
  assert.ok(Math.min(...route2a.geometry[0].map(([lon]) => lon)) > 106.78);
});

test("Kayu Jati to Puri Beta 2 does not detour via Cibubur", async () => {
  const { searchStations } = await import("../lib/gtfs");
  const from = (await searchStations("Kayu Jati", 20, "gtfs")).find((hit) => hit.name === "Kayu Jati");
  const to = (await searchStations("Puri Beta 2", 20, "gtfs")).find((hit) => hit.name === "Puri Beta 2");
  assert.ok(from && to);
  const graph = await getRoutingGraph(["gtfs"], 500);
  const journey = findJourney(graph, `gtfs:${from.id}`, `gtfs:${to.id}`);
  assert.ok(journey);
  const rides = journey.legs.filter((leg) => leg.kind === "ride");
  assert.deepEqual(rides.map((leg) => leg.routeId), ["4K", "L13E"]);
  assert.equal(rides[0].stops.at(-1)?.name, "Tegal Mampang");
  assert.equal(rides[1].stops[0].name, "Tegal Mampang");
});

test("graph keeps mode-qualified nodes separate when route ids overlap", () => {
  const station = (mode: TransitMode, id: string): RoutingStation => ({
    id: `${mode}:${id}`,
    mode,
    name: id,
    lat: -6.2,
    lon: 106.8,
  });
  const summary = (id: string): RouteSummary => ({
    route_id: id,
    route_short_name: id,
    route_long_name: id,
    route_desc: "",
    route_color: "00629F",
    route_text_color: "FFFFFF",
  });
  const line = (mode: TransitMode): RoutingLine => ({
    mode,
    summary: summary("1"),
    variants: [{
      trip_id: `${mode}-1`, shape_id: `${mode}-1`, direction_id: "0", kind: "utama",
      headsign: "B", via: null, service_id: "test", headwaySecs: null, windows: [],
      stopCount: 2, extraStops: [], skippedStops: [], stopIds: ["A", "B"],
    }],
    stopNodes: new Map([["A", `${mode}:A`], ["B", `${mode}:B`]]),
  });
  const graph = buildRoutingGraph(
    [station("gtfs", "A"), station("gtfs", "B"), station("mrt", "A"), station("mrt", "B")],
    [line("gtfs"), line("mrt")],
    { walkingRadiusM: 1 },
  );

  assert.ok(findJourney(graph, "gtfs:A", "gtfs:B"));
  assert.ok(findJourney(graph, "mrt:A", "mrt:B"));
  const crossMode = findJourney(graph, "gtfs:A", "mrt:B");
  assert.ok(crossMode);
  assert.equal(crossMode.rideStops, 0);
  assert.equal(crossMode.legs[0].kind, "walk");
});
