import type {
  GeoPoint,
  GisFacility,
  GisLayerToggles,
  GisRoute,
  PopulationHotspot,
  UavTelemetryFrame,
} from '../types/mission.ts';

const EARTH_RADIUS_METERS = 6371000;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Exact great-circle Haversine distance in meters between two WGS84 coordinates.
 */
export function haversineDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLon = toRadians(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

export interface GeorefErrorResult {
  horizontalErrorMeters: number;
  verticalErrorMeters: number;
  rmse3dMeters: number;
  bearingDeg: number;
  accuracyGrade: 'NOMINAL' | 'CAUTION' | 'DRIFT';
  gaugePct: number;
}

/**
 * Computes georeferencing error metrics comparing UAV photogrammetric coordinates
 * against verified ISRO / DGPS ground-truth coordinates.
 */
export function computeGeorefError(
  estimated: GeoPoint,
  groundTruth: GeoPoint
): GeorefErrorResult {
  const horizontalErrorMeters = haversineDistanceMeters(
    estimated.lat,
    estimated.lon,
    groundTruth.lat,
    groundTruth.lon
  );
  const verticalErrorMeters = Math.abs(estimated.elevMeters - groundTruth.elevMeters);
  const rmse3dMeters = Math.sqrt(
    horizontalErrorMeters * horizontalErrorMeters +
      verticalErrorMeters * verticalErrorMeters
  );

  // Bearing from ground truth to estimated coordinate
  const y =
    Math.sin(toRadians(estimated.lon - groundTruth.lon)) *
    Math.cos(toRadians(estimated.lat));
  const x =
    Math.cos(toRadians(groundTruth.lat)) * Math.sin(toRadians(estimated.lat)) -
    Math.sin(toRadians(groundTruth.lat)) *
      Math.cos(toRadians(estimated.lat)) *
      Math.cos(toRadians(estimated.lon - groundTruth.lon));
  const bearingDeg = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;

  let accuracyGrade: 'NOMINAL' | 'CAUTION' | 'DRIFT' = 'NOMINAL';
  if (rmse3dMeters >= 4.0) {
    accuracyGrade = 'DRIFT';
  } else if (rmse3dMeters >= 2.0) {
    accuracyGrade = 'CAUTION';
  }

  // Gauge scale maps 0m..6m RMSE to 0%..100%
  const gaugePct = Math.min(100, Math.max(4, (rmse3dMeters / 6) * 100));

  return {
    horizontalErrorMeters: Number(horizontalErrorMeters.toFixed(2)),
    verticalErrorMeters: Number(verticalErrorMeters.toFixed(2)),
    rmse3dMeters: Number(rmse3dMeters.toFixed(2)),
    bearingDeg: Math.round(bearingDeg),
    accuracyGrade,
    gaugePct: Number(gaugePct.toFixed(1)),
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + diff * t) % 360) + 360) % 360;
}

export function formatTimecode(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Smoothly interpolates UAV telemetry metadata between recorded mission keyframes.
 */
export function interpolateUavState(
  frames: UavTelemetryFrame[],
  timestampSec: number
): UavTelemetryFrame {
  if (frames.length === 0) {
    throw new Error('UAV telemetry frames array cannot be empty');
  }

  const sorted = [...frames].sort((a, b) => a.timestampSec - b.timestampSec);
  const clampedSec = Math.max(
    sorted[0].timestampSec,
    Math.min(sorted[sorted.length - 1].timestampSec, timestampSec)
  );

  for (let i = 0; i < sorted.length - 1; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (clampedSec >= start.timestampSec && clampedSec <= end.timestampSec) {
      const span = end.timestampSec - start.timestampSec || 1;
      const t = (clampedSec - start.timestampSec) / span;
      const nearest = t < 0.5 ? start : end;
      return {
        timestampSec: Number(clampedSec.toFixed(1)),
        timecode: formatTimecode(clampedSec),
        lat: Number(lerp(start.lat, end.lat, t).toFixed(5)),
        lon: Number(lerp(start.lon, end.lon, t).toFixed(5)),
        altitudeMeters: Math.round(lerp(start.altitudeMeters, end.altitudeMeters, t)),
        groundSpeedKts: Number(lerp(start.groundSpeedKts, end.groundSpeedKts, t).toFixed(1)),
        headingDeg: Math.round(lerpAngleDeg(start.headingDeg, end.headingDeg, t)),
        pitchDeg: Number(lerp(start.pitchDeg, end.pitchDeg, t).toFixed(1)),
        rollDeg: Number(lerp(start.rollDeg, end.rollDeg, t).toFixed(1)),
        gimbalPitchDeg: Number(lerp(start.gimbalPitchDeg, end.gimbalPitchDeg, t).toFixed(1)),
        windHeadwindKts: Number(lerp(start.windHeadwindKts, end.windHeadwindKts, t).toFixed(1)),
        rtkFixQuality: nearest.rtkFixQuality,
        activeTargetId: nearest.activeTargetId,
        telemetryNote: nearest.telemetryNote,
      };
    }
  }

  return sorted[sorted.length - 1];
}

export interface GisSummaryStats {
  accessibleRouteCount: number;
  blockedRouteCount: number;
  visibleHospitalCount: number;
  visibleShelterCount: number;
  totalAffectedPopulation: number;
}

/**
 * Computes active GIS layer summary statistics based on user layer toggles.
 */
export function summarizeGisLayers(
  routes: GisRoute[],
  facilities: GisFacility[],
  hotspots: PopulationHotspot[],
  toggles: GisLayerToggles
): GisSummaryStats {
  const accessibleRouteCount = toggles.accessibleRoutes
    ? routes.filter((r) => r.status === 'accessible').length
    : 0;
  const blockedRouteCount = toggles.blockedRoutes
    ? routes.filter((r) => r.status === 'blocked').length
    : 0;
  const visibleHospitalCount = toggles.hospitals
    ? facilities.filter((f) => f.kind === 'hospital').length
    : 0;
  const visibleShelterCount = toggles.shelters
    ? facilities.filter((f) => f.kind === 'shelter').length
    : 0;
  const totalAffectedPopulation = toggles.populationHeatmap
    ? hotspots.reduce((sum, h) => sum + h.estimatedAffected, 0)
    : 0;

  return {
    accessibleRouteCount,
    blockedRouteCount,
    visibleHospitalCount,
    visibleShelterCount,
    totalAffectedPopulation,
  };
}

/**
 * Validates that an external link uses safe http/https scheme before binding to href.
 */
export function sanitizeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
