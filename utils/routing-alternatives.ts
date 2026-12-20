import type { TransitMode } from "@/lib/gtfs";
import { findJourney, type Journey, type RoutingGraph } from "./routing";

export interface JourneyAlternativesOptions {
  walkingRadiusM?: number;
  /** Default is 300 m; override only for a deliberate longer walk. */
  maxWalkingMeters?: number;
  limit?: number;
}

/**
 * Find distinct route combinations by banning one used service at a time.
 * Every candidate uses the same time-based cost as the primary journey.
 */
export function findJourneyAlternatives(
  graph: RoutingGraph,
  fromId: string,
  toId: string,
  options: JourneyAlternativesOptions = {},
): Journey[] {
  const limit = Math.min(Math.max(options.limit ?? 3, 1), 3);
  const found: Journey[] = [];
  const seen = new Set<string>();
  const queue: (readonly string[])[] = [[]];
  const examined = new Set<string>();
  const maxSearches = Math.max(4, limit * 2);

  while (queue.length && found.length < limit && examined.size < maxSearches) {
    const forbiddenRouteKeys = queue.shift()!;
    const signature = [...forbiddenRouteKeys].sort().join(",");
    if (examined.has(signature)) continue;
    examined.add(signature);

    const journey = findJourney(graph, fromId, toId, {
      walkingRadiusM: options.walkingRadiusM,
      maxWalkingMeters: options.maxWalkingMeters,
      forbiddenRouteKeys,
    });
    if (!journey) continue;
    const routeSignature = journey.routeKeys?.join(">") ?? "";
    if (!seen.has(routeSignature)) {
      seen.add(routeSignature);
      found.push(journey);
    }
    // Search one-route bans from each newly found journey. This creates a
    // small bounded alternative set instead of enumerating route-key subsets.
    if (forbiddenRouteKeys.length === 0) {
      for (const routeKey of journey.routeKeys ?? []) {
        queue.push([routeKey]);
      }
    }
  }

  return found.sort(
    (a, b) =>
      a.durationMinutes - b.durationMinutes ||
      a.walkingMeters - b.walkingMeters ||
      a.transfers - b.transfers,
  );
}

export const routeModes = (journey: Journey): TransitMode[] =>
  journey.legs
    .filter((leg): leg is Extract<Journey["legs"][number], { kind: "ride" }> => leg.kind === "ride")
    .map((leg) => leg.mode);
