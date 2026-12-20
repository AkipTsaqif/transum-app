import { NextResponse } from "next/server";
import { CITY_MODES, isCity } from "@/utils/cities";
import { getRouteDetail, getRoutingGraph, parseMode, type TransitMode } from "@/lib/gtfs";
import { findJourneyAlternatives } from "@/utils/routing-alternatives";
import { trimJourneyLegs } from "@/utils/routing-trim";

export const dynamic = "force-dynamic";

const parsePositive = (raw: string | null, fallback: number, max: number) => {
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.min(Math.max(value, 1), max) : null;
};

export async function GET(request: Request) {
  const search = new URL(request.url).searchParams;
  const fromId = search.get("fromId");
  const toId = search.get("toId");
  const fromMode = search.get("fromMode");
  const toMode = search.get("toMode");
  if (!fromId || !toId || !fromMode || !toMode) {
    return NextResponse.json(
      { error: "fromMode, fromId, toMode and toId are required" },
      { status: 400 },
    );
  }

  const parsedFrom = parseMode(fromMode);
  const parsedTo = parseMode(toMode);
  if (parsedFrom !== fromMode || parsedTo !== toMode) {
    return NextResponse.json({ error: "Invalid transit mode." }, { status: 400 });
  }

  const rawCity = search.get("city");
  if (rawCity !== null && !isCity(rawCity)) {
    return NextResponse.json({ error: "Invalid city." }, { status: 400 });
  }
  const walkingRadiusM = parsePositive(search.get("walkingRadius"), 500, 2000);
  const maxWalkingMeters = parsePositive(search.get("maxWalking"), 1000, 3000);
  if (walkingRadiusM === null || maxWalkingMeters === null) {
    return NextResponse.json({ error: "walkingRadius and maxWalking must be numbers" }, { status: 400 });
  }
  const modes: TransitMode[] = rawCity
    ? [...CITY_MODES[rawCity]]
    : [...new Set([parsedFrom, parsedTo])];
  if (!modes.includes(parsedFrom) || !modes.includes(parsedTo)) {
    return NextResponse.json({ error: "Modes are outside the selected city." }, { status: 400 });
  }

  try {
    const graph = await getRoutingGraph(modes, walkingRadiusM);
    const journeys = findJourneyAlternatives(
      graph,
      `${parsedFrom}:${fromId}`,
      `${parsedTo}:${toId}`,
      { walkingRadiusM, maxWalkingMeters, limit: 3 },
    );
    if (!journeys.length) {
      return NextResponse.json({ error: "No transit route found." }, { status: 404 });
    }

    const details = new Map<string, NonNullable<Awaited<ReturnType<typeof getRouteDetail>>>>();
    await Promise.all(
      journeys.flatMap((journey) =>
        journey.legs.map(async (leg) => {
          if (leg.kind !== "ride") return;
          const key = `${leg.mode}:${leg.routeId}`;
          if (details.has(key)) return;
          const detail = await getRouteDetail(leg.routeId, leg.mode);
          if (detail) details.set(key, detail);
        }),
      ),
    );
    for (const journey of journeys) {
      for (const trimmed of trimJourneyLegs(journey.legs, details)) {
        trimmed.leg.geometry = trimmed.geometry;
      }
    }
    return NextResponse.json(
      { journey: journeys[0], journeys },
      { headers: { "Cache-Control": "private, max-age=30" } },
    );
  } catch (error) {
    console.error("Routing failed:", error);
    return NextResponse.json({ error: "Routing data unavailable." }, { status: 503 });
  }
}
