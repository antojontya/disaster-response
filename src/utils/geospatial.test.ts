import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGeorefError,
  formatTimecode,
  haversineDistanceMeters,
  interpolateUavState,
  sanitizeExternalHttpUrl,
  summarizeGisLayers,
} from './geospatial';
import {
  GIS_FACILITIES,
  GIS_ROUTES,
  POPULATION_HOTSPOTS,
  UAV_TELEMETRY_FRAMES,
} from '../data/chennaiScenario';

test('haversineDistanceMeters returns 0 for identical coordinates', () => {
  assert.equal(haversineDistanceMeters(13.0067, 80.2565, 13.0067, 80.2565), 0);
});

test('haversineDistanceMeters computes accurate sub-2m photogrammetry offset', () => {
  // ~0.00001 deg latitude is ~1.11 meters
  const dist = haversineDistanceMeters(13.01142, 80.24486, 13.01141, 80.24487);
  assert.ok(dist > 1.3 && dist < 1.8, `Expected ~1.55m, got ${dist}`);
});

test('computeGeorefError classifies NOMINAL, CAUTION, and DRIFT accurately', () => {
  const nominal = computeGeorefError(
    { lat: 13.01142, lon: 80.24486, elevMeters: 11.4 },
    { lat: 13.01141, lon: 80.24487, elevMeters: 11.1 }
  );
  assert.equal(nominal.accuracyGrade, 'NOMINAL');
  assert.ok(nominal.rmse3dMeters < 2.0);
  assert.equal(nominal.verticalErrorMeters, 0.3);

  const caution = computeGeorefError(
    { lat: 13.01145, lon: 80.24486, elevMeters: 11.9 },
    { lat: 13.01143, lon: 80.24487, elevMeters: 11.1 }
  );
  assert.equal(caution.accuracyGrade, 'CAUTION');
  assert.ok(caution.rmse3dMeters >= 2.0 && caution.rmse3dMeters < 4.0);

  const drift = computeGeorefError(
    { lat: 13.01762, lon: 80.23915, elevMeters: 7.5 },
    { lat: 13.01759, lon: 80.23919, elevMeters: 6.9 }
  );
  assert.equal(drift.accuracyGrade, 'DRIFT');
  assert.ok(drift.rmse3dMeters >= 4.0);
});

test('interpolateUavState interpolates midpoint coordinates, altitude, and wrap-around heading', () => {
  const mid = interpolateUavState(UAV_TELEMETRY_FRAMES, 6);
  assert.equal(mid.timecode, '00:06');
  assert.equal(mid.altitudeMeters, 120);
  assert.ok(mid.lat > 13.0042 && mid.lat < 13.0114);
  assert.ok(mid.headingDeg >= 295 && mid.headingDeg <= 312);

  // Clamping out-of-range timestamps
  const clampedLow = interpolateUavState(UAV_TELEMETRY_FRAMES, -10);
  assert.equal(clampedLow.timestampSec, 0);
  const clampedHigh = interpolateUavState(UAV_TELEMETRY_FRAMES, 120);
  assert.equal(clampedHigh.timestampSec, 60);
});

test('formatTimecode zero-pads minutes and seconds', () => {
  assert.equal(formatTimecode(0), '00:00');
  assert.equal(formatTimecode(65), '01:05');
});

test('summarizeGisLayers respects active toggle state', () => {
  const allOn = summarizeGisLayers(GIS_ROUTES, GIS_FACILITIES, POPULATION_HOTSPOTS, {
    accessibleRoutes: true,
    blockedRoutes: true,
    hospitals: true,
    shelters: true,
    populationHeatmap: true,
    detectionPins: true,
  });
  assert.equal(allOn.accessibleRouteCount, 2);
  assert.equal(allOn.blockedRouteCount, 2);
  assert.equal(allOn.visibleHospitalCount, 2);
  assert.equal(allOn.visibleShelterCount, 2);
  assert.equal(allOn.totalAffectedPopulation, 9200);

  const routesOnly = summarizeGisLayers(GIS_ROUTES, GIS_FACILITIES, POPULATION_HOTSPOTS, {
    accessibleRoutes: true,
    blockedRoutes: false,
    hospitals: false,
    shelters: false,
    populationHeatmap: false,
    detectionPins: true,
  });
  assert.equal(routesOnly.accessibleRouteCount, 2);
  assert.equal(routesOnly.blockedRouteCount, 0);
  assert.equal(routesOnly.totalAffectedPopulation, 0);
});

test('sanitizeExternalHttpUrl rejects javascript and data URLs while keeping https', () => {
  assert.equal(
    sanitizeExternalHttpUrl('https://example.ai.studio/app'),
    'https://example.ai.studio/app'
  );
  assert.equal(sanitizeExternalHttpUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeExternalHttpUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeExternalHttpUrl(''), null);
});
