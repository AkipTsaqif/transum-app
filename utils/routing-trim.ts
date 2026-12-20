import type { JourneyLeg, RideLeg, JourneyStop } from "./routing";
import type { RouteDetail } from "./types/gtfs";
import { metresBetween, type LngLat } from "./live-path";

export interface TrimmedRide {
  leg: RideLeg;
  stops: JourneyStop[];
  geometry: [number, number][][];
}

const projectProgressCandidates = (shape: readonly LngLat[], point: LngLat) => {
  const candidates: { distance: number; progress: number }[] = [];
  let travelled = 0;
  for (let index = 0; index + 1 < shape.length; index += 1) {
    const a = shape[index];
    const b = shape[index + 1];
    const kx = 111_320 * Math.cos((point[1] * Math.PI) / 180);
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * 110_540;
    const px = (point[0] - a[0]) * kx;
    const py = (point[1] - a[1]) * 110_540;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared
      ? Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared))
      : 0;
    const projected: LngLat = [
      a[0] + (b[0] - a[0]) * t,
      a[1] + (b[1] - a[1]) * t,
    ];
    const distance = metresBetween(projected, point);
    const segmentLength = metresBetween(a, b);
    candidates.push({ distance, progress: travelled + segmentLength * t });
    travelled += segmentLength;
  }
  return candidates.sort((a, b) => a.distance - b.distance);
};

const projectProgress = (shape: readonly LngLat[], point: LngLat) =>
  projectProgressCandidates(shape, point)[0] ?? { distance: Infinity, progress: 0 };

/** Return only the shape portion between two journey stops. */
export function trimShape(
  shape: readonly LngLat[],
  from: LngLat,
  to: LngLat,
): [number, number][] {
  if (shape.length < 2) return [];
  const start = projectProgress(shape, from);
  const end = projectProgress(shape, to);
  if (start.distance > 250 || end.distance > 250) return [];
  const reversed = start.progress > end.progress;
  const low = reversed ? end : start;
  const high = reversed ? start : end;
  const unique = sliceProgress(shape, low.progress, high.progress);
  return reversed ? unique.reverse() : unique;
}

export function trimShapeInTravelOrder(
  shape: readonly LngLat[],
  from: LngLat,
  to: LngLat,
): [number, number][] {
  const starts = projectProgressCandidates(shape, from).filter((candidate) => candidate.distance <= 250);
  const ends = projectProgressCandidates(shape, to).filter((candidate) => candidate.distance <= 250);
  let pair: { start: number; end: number } | null = null;
  for (const start of starts) {
    for (const end of ends) {
      if (end.progress <= start.progress) continue;
      if (!pair || end.progress - start.progress < pair.end - pair.start) {
        pair = { start: start.progress, end: end.progress };
      }
    }
  }
  if (!pair) return trimShape(shape, from, to);
  return sliceProgress(shape, pair.start, pair.end);
}

function sliceProgress(
  shape: readonly LngLat[],
  startProgress: number,
  endProgress: number,
): [number, number][] {
  const points: [number, number][] = [pointAtProgress(shape, startProgress)];
  let travelled = 0;
  for (let index = 0; index + 1 < shape.length; index += 1) {
    const segmentLength = metresBetween(shape[index], shape[index + 1]);
    travelled += segmentLength;
    if (travelled > startProgress && travelled < endProgress) points.push(shape[index]);
  }
  points.push(pointAtProgress(shape, endProgress));
  return points.filter((point, index) => index === 0 || metresBetween(point, points[index - 1]) > 0.05);
}

function pointAtProgress(shape: readonly LngLat[], target: number): [number, number] {
  let travelled = 0;
  for (let index = 0; index + 1 < shape.length; index += 1) {
    const a = shape[index];
    const b = shape[index + 1];
    const length = metresBetween(a, b);
    if (travelled + length >= target) {
      const t = length ? (target - travelled) / length : 0;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    travelled += length;
  }
  return [...shape.at(-1)!];
}

/**
 * Attach one trimmed geometry to each ride leg. The journey stops are already
 * ordered by the routing engine, so the first and last stop define the slice.
 */
export function trimJourneyLegs(
  legs: readonly JourneyLeg[],
  details: ReadonlyMap<string, RouteDetail>,
): TrimmedRide[] {
  return legs.flatMap((leg) => {
    if (leg.kind !== "ride") return [];
    const detail = details.get(`${leg.mode}:${leg.routeId}`);
    const shapeIds = leg.shapeIds ?? [];
    const from = leg.stops[0];
    const to = leg.stops.at(-1);
    if (!detail || !from || !to) return [];
      const geometry = shapeIds
      .map((shapeId) => detail.geometryByShape[shapeId])
      .map((shape) =>
        shape
          ? withExactStopEndpoints(
              trimShapeInTravelOrder(
                shape,
                [from.lon, from.lat],
                [to.lon, to.lat],
              ),
              [from.lon, from.lat],
              [to.lon, to.lat],
            )
          : [],
      )
      .filter((shape): shape is [number, number][] => shape.length > 1);
    return [{ leg, stops: leg.stops, geometry }];
  });
}

function withExactStopEndpoints(
  shape: [number, number][],
  from: [number, number],
  to: [number, number],
): [number, number][] {
  if (shape.length < 2) return [];
  return [from, ...shape.slice(1, -1), to];
}
