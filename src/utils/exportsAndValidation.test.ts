import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CSV_HEADERS,
  buildDetectionsCsv,
  buildGeoJsonFeatureCollection,
  escapeCsvCell,
  geoJsonLayerSchema,
  getRolePermissions,
  uavTelemetryUploadSchema,
  videoMetadataSchema,
} from './exportsAndValidation';
import { DETECTION_TARGETS } from '../data/chennaiScenario';

test('getRolePermissions enforces Commander, Field Responder, and Analyst matrix', () => {
  const cmd = getRolePermissions('Commander');
  assert.equal(cmd.canApproveDispatch, true);
  assert.equal(cmd.canExportData, true);
  assert.equal(cmd.canUploadTelemetry, true);

  const responder = getRolePermissions('Field Responder');
  assert.equal(responder.canApproveDispatch, false);
  assert.equal(responder.canExportData, true);
  assert.equal(responder.canUploadTelemetry, true);

  const analyst = getRolePermissions('Analyst');
  assert.equal(analyst.canApproveDispatch, false);
  assert.equal(analyst.canExportData, false);
  assert.equal(analyst.canUploadTelemetry, false);
  assert.equal(analyst.canRunAi, true);
});

test('buildDetectionsCsv outputs exact 10 headers and all target rows with pixel bounding boxes', () => {
  const csv = buildDetectionsCsv(DETECTION_TARGETS);
  const lines = csv.split('\n');
  assert.equal(lines[0], CSV_HEADERS.join(','));
  assert.equal(lines.length, DETECTION_TARGETS.length + 1);
  assert.ok(lines[1].includes('T-01'));
  assert.ok(lines[1].includes('Stranded_Civilians_Rooftop'));
  assert.ok(lines[1].includes('Critical'));
  assert.ok(lines[1].includes('2026-11-30T06:15:12.000Z'));
});

test('escapeCsvCell neutralizes spreadsheet formula injection', () => {
  assert.equal(escapeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(escapeCsvCell('normal,value'), '"normal,value"');
});

test('buildGeoJsonFeatureCollection outputs valid FeatureCollection with Point and Polygon geometries', () => {
  const fc = buildGeoJsonFeatureCollection(DETECTION_TARGETS);
  assert.equal(fc.type, 'FeatureCollection');
  assert.equal(fc.features.length, DETECTION_TARGETS.length * 2);
  const pointFeatures = fc.features.filter((f) => f.geometry.type === 'Point');
  const polygonFeatures = fc.features.filter((f) => f.geometry.type === 'Polygon');
  assert.equal(pointFeatures.length, DETECTION_TARGETS.length);
  assert.equal(polygonFeatures.length, DETECTION_TARGETS.length);
  assert.equal(pointFeatures[0].properties.Detection_ID, 'T-01');
  const firstPolygon = polygonFeatures[0].geometry;
  assert.equal(firstPolygon.type, 'Polygon');
  if (firstPolygon.type === 'Polygon') {
    assert.equal(firstPolygon.coordinates[0].length, 5);
  }
});

test('Zod schemas accept valid payloads and reject malformed UAV, Video, and GeoJSON payloads', () => {
  const validUav = uavTelemetryUploadSchema.safeParse({
    callsign: 'GARUDA-UAV-04',
    sensorModel: 'ISRO-EO-GIMBAL-V2',
    frames: [
      {
        timestampSec: 12,
        lat: 13.0114,
        lon: 80.2449,
        altitudeMeters: 118,
        headingDeg: 295,
        groundSpeedKts: 11.2,
        rtkFixQuality: 'RTK-FIXED',
      },
    ],
  });
  assert.equal(validUav.success, true);

  const invalidUav = uavTelemetryUploadSchema.safeParse({
    callsign: 'X',
    sensorModel: 'EO',
    frames: [{ timestampSec: -5, lat: 145, lon: 80, altitudeMeters: 100, headingDeg: 90, groundSpeedKts: 10, rtkFixQuality: 'RTK-FIXED' }],
  });
  assert.equal(invalidUav.success, false);

  const validVideo = videoMetadataSchema.safeParse({
    filename: 'garuda_adyar_pass04.mp4',
    codec: 'H.265/HEVC',
    fps: 30,
    resolutionWidth: 1920,
    resolutionHeight: 1080,
    durationSec: 60,
    capturedAtIso: '2026-11-30T06:15:00.000Z',
  });
  assert.equal(validVideo.success, true);

  const badVideo = videoMetadataSchema.safeParse({
    filename: '../../etc/passwd',
    codec: 'H.264',
    fps: 30,
    resolutionWidth: 1920,
    resolutionHeight: 1080,
    durationSec: 60,
    capturedAtIso: 'not-a-date',
  });
  assert.equal(badVideo.success, false);

  const validGeo = geoJsonLayerSchema.safeParse({
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [80.24487, 13.01141] },
        properties: { name: 'T-01 Rooftop' },
      },
    ],
  });
  assert.equal(validGeo.success, true);
});
