import assert from "node:assert/strict";
import test from "node:test";
import type { RouteDetail, RouteSummary } from "./types/gtfs";
import {
  buildRoutingGraph,
  findJourney,
  type RoutingLine,
  type RoutingStation,
} from "./routing";
import type { TransitMode } from "../lib/gtfs";

const summary = (id: string, name = id): RouteSummary => ({
  route_id: id,
  route_short_name: id,
  route_long_name: name,
  route_desc: "",
  route_color: "00629F",
  route_text_color: "FFFFFF",
});

const station = (
  id: string,
  name: string,
  lat: number,
  lon: number,
  mode: TransitMode = "gtfs",
): RoutingStation => ({
  id: `${mode}:${id}`,
  mode,
  name,
  lat,
  lon,
});

const line = (
  id: string,
  stopIds: string[],
  mode: TransitMode = "gtfs",
): RoutingLine => ({
  mode,
  summary: summary(id),
  variants: [
    {
      trip_id: `${id}-forward`,
      shape_id: `${id}-shape`,
      direction_id: "0",
      kind: "utama",
      headsign: stopIds.at(-1) ?? "",
      via: null,
      service_id: "test",
      headwaySecs: null,
      windows: [],
      stopCount: stopIds.length,
      extraStops: [],
      skippedStops: [],
      stopIds,
    },
  ],
  stopNodes: new Map(stopIds.map((stopId) => [stopId, `${mode}:${stopId}`])),
});

test("findJourney follows one service and groups its ride into one leg", () => {
  const graph = buildRoutingGraph([
    station("A", "Alpha", -6.2, 106.8),
    station("B", "Bravo", -6.201, 106.801),
    station("C", "Charlie", -6.202, 106.802),
  ], [line("R1", ["A", "B", "C"])]);

  const journey = findJourney(graph, "gtfs:A", "gtfs:C", { walkingRadiusM: 1 });

  assert.ok(journey);
  assert.equal(journey.transfers, 0);
  assert.equal(journey.legs.length, 1);
  assert.equal(journey.legs[0].kind, "ride");
  assert.equal(journey.legs[0].routeId, "R1");
  assert.equal(journey.legs[0].variantTripId, "R1-forward");
  assert.deepEqual(journey.legs[0].stops.map((stop) => stop.id), [
    "gtfs:A",
    "gtfs:B",
    "gtfs:C",
  ]);
});

test("findJourney chooses a transfer and reports two ride legs", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.201, 106.801),
      station("C", "Charlie", -6.202, 106.802),
      station("D", "Delta", -6.203, 106.803),
    ],
    [line("R1", ["A", "B", "C"]), line("R2", ["C", "D"])],
    { walkingRadiusM: 10 },
  );

  const journey = findJourney(graph, "gtfs:A", "gtfs:D");

  assert.ok(journey);
  assert.equal(journey.transfers, 1);
  assert.ok(journey.durationMinutes > 0);
  assert.deepEqual(
    journey.legs.filter((leg) => leg.kind === "ride").map((leg) => leg.routeId),
    ["R1", "R2"],
  );
  assert.equal(journey.legs[0].kind, "ride");
  assert.deepEqual(journey.legs[0].stops.map((stop) => stop.name), [
    "Alpha",
    "Bravo",
    "Charlie",
  ]);
});

test("walking transfer connects nearby services but rejects distant nodes", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.201, 106.801),
      station("C", "Charlie", -6.2011, 106.8011),
      station("D", "Delta", -6.25, 106.85),
    ],
    [line("R1", ["A", "B"]), line("R2", ["C", "D"])],
    { walkingRadiusM: 500 },
  );

  const walkJourney = findJourney(graph, "gtfs:A", "gtfs:D");
  assert.ok(walkJourney);
  assert.equal(walkJourney.legs.some((leg) => leg.kind === "walk"), true);
  assert.equal(walkJourney.transfers, 0);
  assert.ok(walkJourney.legs.some((leg) => leg.kind === "walk" && (leg.durationMinutes ?? 0) > 0));
  assert.ok(walkJourney.durationMinutes > 0);

  assert.equal(findJourney(graph, "gtfs:A", "gtfs:D", { walkingRadiusM: 10 }), null);
});

test("walking cannot leave and re-board the same service", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.2, 106.804),
      station("C", "Charlie", -6.2, 106.808),
      station("D", "Delta", -6.2, 106.812),
    ],
    [line("R1", ["A", "B", "C", "D"])],
    { walkingRadiusM: 500 },
  );
  const journey = findJourney(graph, "gtfs:A", "gtfs:D", { walkingRadiusM: 500 });
  assert.ok(journey);
  assert.equal(journey.legs.filter((leg) => leg.kind === "ride").length, 1);
  assert.equal(journey.legs.some((leg) => leg.kind === "walk"), false);
});

test("routing cost uses time and a realistic transfer penalty", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.2, 106.81),
      station("C", "Charlie", -6.2, 106.82),
      station("D", "Delta", -6.2, 106.83),
    ],
    [line("R1", ["A", "B", "D"]), line("R2", ["A", "C", "D"])],
    { walkingRadiusM: 1 },
  );
  const journey = findJourney(graph, "gtfs:A", "gtfs:D", { walkingRadiusM: 1 });
  assert.ok(journey);
  assert.equal(journey.transfers, 0);
  assert.ok(journey.durationMinutes > 0);
});

test("consecutive walking edges become one walking leg", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.2, 106.804),
      station("C", "Charlie", -6.2, 106.808),
    ],
    [],
    { walkingRadiusM: 500 },
  );
  const journey = findJourney(graph, "gtfs:A", "gtfs:C", { walkingRadiusM: 500, maxWalkingMeters: 1000 });
  assert.ok(journey);
  assert.equal(journey.legs.length, 1);
  assert.equal(journey.legs[0].kind, "walk");
  assert.equal(journey.legs[0].from.name, "Alpha");
  assert.equal(journey.legs[0].to.name, "Charlie");
  const walk = journey.legs[0];
  assert.ok(walk.distanceM > 800 && walk.distanceM < 900);
  assert.equal(walk.durationMinutes, Math.ceil(walk.distanceM / 80));
  assert.equal(journey.durationMinutes, walk.durationMinutes);
});

test("walking cannot chain through a long sequence of unrelated stops", () => {
  const graph = buildRoutingGraph(
    [
      station("A", "Alpha", -6.2, 106.8),
      station("B", "Bravo", -6.2, 106.804),
      station("C", "Charlie", -6.2, 106.808),
      station("D", "Delta", -6.2, 106.812),
    ],
    [],
    { walkingRadiusM: 500 },
  );
  assert.equal(findJourney(graph, "gtfs:A", "gtfs:D", { walkingRadiusM: 500 }), null);
});

test("a route variant can travel in reverse without making edges undirected", () => {
  const stations = [
    station("A", "Alpha", -6.2, 106.8),
    station("B", "Bravo", -6.201, 106.801),
  ];
  const route = line("R1", ["A", "B"]);
  route.variants.push({ ...route.variants[0], trip_id: "R1-reverse", direction_id: "1", stopIds: ["B", "A"] });
  const graph = buildRoutingGraph(stations, [route]);

  assert.ok(findJourney(graph, "gtfs:B", "gtfs:A"));
  assert.ok(findJourney(graph, "gtfs:A", "gtfs:B"));
});

void ({} as RouteDetail);
