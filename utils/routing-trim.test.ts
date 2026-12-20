import assert from "node:assert/strict";
import test from "node:test";
import { trimJourneyLegs, trimShape } from "./routing-trim";
import type { RouteDetail } from "./types/gtfs";
import type { RideLeg } from "./routing";

test("trimShape returns only the section between journey stops", () => {
  const shape: [number, number][] = [
    [106.8, -6.2],
    [106.81, -6.2],
    [106.82, -6.2],
    [106.83, -6.2],
  ];
  const trimmed = trimShape(shape, [106.805, -6.2], [106.815, -6.2]);
  assert.equal(trimmed.length, 3);
  assert.ok(trimmed[0][0] > 106.8 && trimmed[0][0] < 106.81);
  assert.ok(trimmed.at(-1)![0] > 106.81 && trimmed.at(-1)![0] < 106.82);
});

test("trimJourneyLegs keeps the ride stops and trims selected shapes", () => {
  const leg: RideLeg = {
    kind: "ride",
    mode: "gtfs",
    routeId: "1",
    routeShortName: "1",
    routeLongName: "Blok M - Kota",
    color: "D62126",
    routeColor: "D62126",
    variantTripId: "1-forward",
    shapeIds: ["shape-1"],
    stops: [
      { id: "gtfs:A", mode: "gtfs", name: "A", lat: -6.2, lon: 106.805 },
      { id: "gtfs:B", mode: "gtfs", name: "B", lat: -6.2, lon: 106.815 },
    ],
  };
  const detail = {
    route_id: "1",
    route_short_name: "1",
    route_long_name: "Blok M - Kota",
    route_color: "D62126",
    stops: [],
    variants: [],
    geometryByShape: {
      "shape-1": [
        [106.8, -6.2],
        [106.81, -6.2],
        [106.82, -6.2],
        [106.83, -6.2],
      ],
    },
  } as unknown as RouteDetail;
  const result = trimJourneyLegs([leg], new Map([["gtfs:1", detail]]));
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].stops.map((stop) => stop.name), ["A", "B"]);
  assert.ok(result[0].geometry[0].length < detail.geometryByShape["shape-1"].length);
  assert.deepEqual(result[0].geometry[0][0], [106.805, -6.2]);
  assert.deepEqual(result[0].geometry[0].at(-1), [106.815, -6.2]);
});
