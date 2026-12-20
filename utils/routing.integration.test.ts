import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { buildRoutingGraph, findJourney, type RoutingLine, type RoutingStation } from "./routing";
import type { RouteDetail, RouteSummary, StationIndexEntry } from "./types/gtfs";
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
