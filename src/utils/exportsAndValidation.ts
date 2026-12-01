import { z } from 'zod';
import type { DetectionTarget, OperatorRole, RolePermissions } from '../types/mission.ts';
import { computeGeorefError } from './geospatial.ts';

/**
 * RBAC Permission Matrix:
 * - Commander: Full dispatch approvals, GeoJSON/CSV exports, telemetry ingest, AI ops
 * - Field Responder: GeoJSON/CSV exports, telemetry ingest, AI ops (cannot approve P1 dispatches)
 * - Analyst: Read-only map/telemetry & AI synthesis (cannot approve dispatches or export raw data)
 */
export function getRolePermissions(role: OperatorRole): RolePermissions {
  if (role === 'Commander') {
    return {
      canApproveDispatch: true,
      canExportData: true,
      canUploadTelemetry: true,
      canRunAi: true,
    };
  }
  if (role === 'Field Responder') {
    return {
      canApproveDispatch: false,
      canExportData: true,
      canUploadTelemetry: true,
      canRunAi: true,
    };
  }
  return {
    canApproveDispatch: false,
    canExportData: false,
    canUploadTelemetry: false,
    canRunAi: true,
  };
}

/**
 * Strict Zod Schemas for Enterprise Input Hardening
 */
export const uavTelemetryUploadSchema = z.object({
  callsign: z.string().trim().min(2).max(40),
  sensorModel: z.string().trim().min(2).max(80),
  frames: z
    .array(
      z.object({
        timestampSec: z.number().min(0).max(86400),
        lat: z.number().min(-90).max(90),
        lon: z.number().min(-180).max(180),
        altitudeMeters: z.number().min(0).max(5000),
        headingDeg: z.number().min(0).max(360),
        groundSpeedKts: z.number().min(0).max(150),
        rtkFixQuality: z.enum(['RTK-FIXED', 'RTK-FLOAT']),
      })
    )
    .min(1)
    .max(500),
});

export const videoMetadataSchema = z.object({
  filename: z
    .string()
    .trim()
    .min(3)
    .max(120)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Filename may only contain letters, numbers, dots, underscores, or hyphens'),
  codec: z.enum(['H.264', 'H.265/HEVC', 'AV1', 'VP9']),
  fps: z.number().min(1).max(120),
  resolutionWidth: z.number().int().min(320).max(7680),
  resolutionHeight: z.number().int().min(240).max(4320),
  durationSec: z.number().positive().max(14400),
  capturedAtIso: z.string().datetime({ message: 'Must be a valid ISO-8601 UTC timestamp' }),
});

const coordinatePairSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

export const geoJsonLayerSchema = z.object({
  type: z.literal('FeatureCollection'),
  name: z.string().trim().min(1).max(100).optional(),
  features: z
    .array(
      z.object({
        type: z.literal('Feature'),
        geometry: z.discriminatedUnion('type', [
          z.object({
            type: z.literal('Point'),
            coordinates: coordinatePairSchema,
          }),
          z.object({
            type: z.literal('LineString'),
            coordinates: z.array(coordinatePairSchema).min(2),
          }),
          z.object({
            type: z.literal('Polygon'),
            coordinates: z.array(z.array(coordinatePairSchema).min(4)).min(1),
          }),
        ]),
        properties: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
      })
    )
    .min(1)
    .max(500),
});

export const telemetryIngestPayloadSchema = z.discriminatedUnion('schemaType', [
  z.object({
    schemaType: z.literal('uav-telemetry'),
    payload: uavTelemetryUploadSchema,
  }),
  z.object({
    schemaType: z.literal('video-metadata'),
    payload: videoMetadataSchema,
  }),
  z.object({
    schemaType: z.literal('geojson-layer'),
    payload: geoJsonLayerSchema,
  }),
]);

export const CSV_HEADERS = [
  'Detection_ID',
  'Object_Class',
  'Confidence',
  'Bounding_Box_Pixels',
  'Latitude',
  'Longitude',
  'Altitude',
  'Damage_Severity',
  'Positional_Error_m',
  'ISO_Timestamp',
] as const;

/**
 * Escapes CSV values per RFC 4180 and neutralizes spreadsheet formula prefixes.
 */
export function escapeCsvCell(raw: string | number): string {
  let str = String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Converts normalized % bounding box into pixel coordinates [x, y, w, h] on a 1920x1080 frame.
 */
export function bboxPercentToPixels(
  bbox: DetectionTarget['bbox'],
  frameWidth = 1920,
  frameHeight = 1080
): [number, number, number, number] {
  return [
    Math.round((bbox.x / 100) * frameWidth),
    Math.round((bbox.y / 100) * frameHeight),
    Math.round((bbox.w / 100) * frameWidth),
    Math.round((bbox.h / 100) * frameHeight),
  ];
}

/**
 * Generates RFC 4180 CSV with exact 10 required mission-control columns.
 */
export function buildDetectionsCsv(
  targets: DetectionTarget[],
  frameWidth = 1920,
  frameHeight = 1080
): string {
  const rows: string[] = [CSV_HEADERS.join(',')];

  for (const target of targets) {
    const georef = computeGeorefError(target.estimatedCoord, target.groundTruthCoord);
    const [px, py, pw, ph] = bboxPercentToPixels(target.bbox, frameWidth, frameHeight);
    const bboxStr = `[${px},${py},${pw},${ph}]`;

    const values: (string | number)[] = [
      target.code,
      target.objectClass,
      (target.confidencePct / 100).toFixed(4),
      bboxStr,
      target.groundTruthCoord.lat.toFixed(6),
      target.groundTruthCoord.lon.toFixed(6),
      target.groundTruthCoord.elevMeters.toFixed(2),
      target.damageSeverity,
      georef.rmse3dMeters.toFixed(2),
      target.isoTimestamp,
    ];
    rows.push(values.map(escapeCsvCell).join(','));
  }

  return rows.join('\n');
}

/**
 * Generates an RFC 7946 GeoJSON FeatureCollection containing both Point and Polygon
 * geometries for every georeferenced detection target.
 */
export function buildGeoJsonFeatureCollection(
  targets: DetectionTarget[],
  frameWidth = 1920,
  frameHeight = 1080
) {
  const features = targets.flatMap((target) => {
    const georef = computeGeorefError(target.estimatedCoord, target.groundTruthCoord);
    const [px, py, pw, ph] = bboxPercentToPixels(target.bbox, frameWidth, frameHeight);

    const sharedProps = {
      Detection_ID: target.code,
      Label: target.label,
      Object_Class: target.objectClass,
      Sector: target.sector,
      Confidence: Number((target.confidencePct / 100).toFixed(4)),
      Bounding_Box_Pixels: [px, py, pw, ph],
      Latitude: target.groundTruthCoord.lat,
      Longitude: target.groundTruthCoord.lon,
      Altitude: target.groundTruthCoord.elevMeters,
      Damage_Severity: target.damageSeverity,
      Positional_Error_m: georef.rmse3dMeters,
      Estimated_People: target.estimatedPeople,
      Submerged_Vehicles: target.submergedVehicles,
      Water_Depth_m: target.waterDepthMeters,
      ISO_Timestamp: target.isoTimestamp,
    };

    return [
      {
        type: 'Feature' as const,
        id: `${target.code}-point`,
        geometry: {
          type: 'Point' as const,
          coordinates: [
            target.groundTruthCoord.lon,
            target.groundTruthCoord.lat,
            target.groundTruthCoord.elevMeters,
          ],
        },
        properties: {
          ...sharedProps,
          Geometry_Role: 'Verified_Centroid',
        },
      },
      {
        type: 'Feature' as const,
        id: `${target.code}-polygon`,
        geometry: {
          type: 'Polygon' as const,
          coordinates: [target.polygonRing],
        },
        properties: {
          ...sharedProps,
          Geometry_Role: 'Impact_Footprint',
        },
      },
    ];
  });

  return {
    type: 'FeatureCollection' as const,
    name: 'AegisEO_Chennai_Adyar_Detections',
    generatedAt: new Date().toISOString(),
    features,
  };
}
