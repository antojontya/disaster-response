import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Crosshair,
  ExternalLink,
  Layers,
  MapPin,
  Navigation,
  Radio,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  GIS_FACILITIES,
  GIS_ROUTES,
  MISSION_ASSETS,
  POPULATION_HOTSPOTS,
  SCENARIO_META,
} from '../data/chennaiScenario';
import type {
  DetectionTarget,
  GisLayerToggles,
  MapConfigResponse,
  UavTelemetryFrame,
  WindyOverlay,
} from '../types/mission';
import { sanitizeExternalHttpUrl, summarizeGisLayers } from '../utils/geospatial';

interface WindyAPI {
  map: {
    flyTo: (latLng: [number, number], zoom?: number, options?: { duration?: number }) => void;
    setView: (latLng: [number, number], zoom?: number) => void;
    removeLayer: (layer: unknown) => void;
  };
  store: {
    set: (key: string, value: string) => void;
  };
}

interface LeafletStatic {
  layerGroup: () => {
    addTo: (map: unknown) => unknown;
    clearLayers: () => void;
  };
  polyline: (
    latLngs: [number, number][],
    options: Record<string, unknown>
  ) => {
    bindTooltip: (content: string) => { addTo: (group: unknown) => void };
  };
  circle: (
    latLng: [number, number],
    options: Record<string, unknown>
  ) => {
    bindTooltip: (content: string) => { addTo: (group: unknown) => void };
  };
  circleMarker: (
    latLng: [number, number],
    options: Record<string, unknown>
  ) => {
    bindTooltip: (content: string) => {
      on: (event: string, fn: () => void) => { addTo: (group: unknown) => void };
      addTo: (group: unknown) => void;
    };
  };
}

declare global {
  interface Window {
    windyInit?: (
      options: { key: string; lat: number; lon: number; zoom: number; verbose?: boolean },
      callback: (api: WindyAPI) => void
    ) => void;
    L?: LeafletStatic;
  }
}

interface WindySatelliteMapProps {
  activeOverlay: WindyOverlay;
  onOverlayChange: (overlay: WindyOverlay) => void;
  targets: DetectionTarget[];
  selectedTargetId: string;
  onSelectTarget: (targetId: string) => void;
  uavFrame: UavTelemetryFrame;
  gisToggles: GisLayerToggles;
  onToggleGisLayer: (key: keyof GisLayerToggles) => void;
  expanded?: boolean;
}

const OVERLAY_OPTIONS: { id: WindyOverlay; label: string; description: string }[] = [
  { id: 'satellite', label: 'Satellite', description: 'IR + Visible Cloud Top' },
  { id: 'rain', label: 'Rain', description: '3h Convective Accumulation' },
  { id: 'wind', label: 'Wind', description: 'Surface Gust Streamlines' },
  { id: 'radar', label: 'Radar', description: 'Doppler Echo Intensity' },
];

export default function WindySatelliteMap({
  activeOverlay,
  onOverlayChange,
  targets,
  selectedTargetId,
  onSelectTarget,
  uavFrame,
  gisToggles,
  onToggleGisLayer,
  expanded = false,
}: WindySatelliteMapProps) {
  const [mapMode, setMapMode] = useState<'loading' | 'windy' | 'fallback'>('loading');
  const [fallbackReason, setFallbackReason] = useState<string>(
    'Awaiting Windy.com live satellite initialization'
  );
  const [externalHostUrl, setExternalHostUrl] = useState<string | null>(null);
  const [availableWindyKey, setAvailableWindyKey] = useState<string | null>(null);
  const [zoomLevel, setZoomLevel] = useState<number>(1.0);
  const [hoveredTargetId, setHoveredTargetId] = useState<string | null>(null);
  const [showLayerDrawer, setShowLayerDrawer] = useState<boolean>(false);

  const windyApiRef = useRef<WindyAPI | null>(null);
  const leafletLayerGroupRef = useRef<{ clearLayers: () => void } | null>(null);
  const initializedRef = useRef<boolean>(false);
  const bootTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const selectedTarget = useMemo(
    () => targets.find((t) => t.id === selectedTargetId) || targets[0],
    [targets, selectedTargetId]
  );

  const gisStats = useMemo(
    () => summarizeGisLayers(GIS_ROUTES, GIS_FACILITIES, POPULATION_HOTSPOTS, gisToggles),
    [gisToggles]
  );

  const launchWindyLive = (windyKey: string, isMountedCheck: () => boolean) => {
    let attempts = 0;
    const tryWindyBoot = () => {
      if (!isMountedCheck() || initializedRef.current) return;
      if (typeof window.windyInit === 'function' && window.L) {
        initializedRef.current = true;
        setMapMode('loading');
        bootTimeoutRef.current = setTimeout(() => {
          if (isMountedCheck() && !windyApiRef.current) {
            initializedRef.current = false;
            setFallbackReason(
              'Windy.com live tiles require whitelisting this domain under Allowed Domains in your Windy API dashboard. Interactive ISRO GIS satellite layers remain active below.'
            );
            setMapMode('fallback');
          }
        }, 6000);

        try {
          window.windyInit(
            {
              key: windyKey,
              lat: SCENARIO_META.center.lat,
              lon: SCENARIO_META.center.lon,
              zoom: SCENARIO_META.center.zoom,
              verbose: false,
            },
            (windyAPI) => {
              if (!isMountedCheck()) return;
              if (bootTimeoutRef.current) clearTimeout(bootTimeoutRef.current);
              windyApiRef.current = windyAPI;
              windyAPI.store.set('overlay', 'satellite');
              if (window.L) {
                const group = window.L.layerGroup();
                group.addTo(windyAPI.map);
                leafletLayerGroupRef.current = group;
              }
              setMapMode('windy');
            }
          );
        } catch {
          if (bootTimeoutRef.current) clearTimeout(bootTimeoutRef.current);
          initializedRef.current = false;
          setFallbackReason(
            'Windy.com initialization encountered sandbox restrictions. Interactive ISRO satellite + GIS overlay active.'
          );
          setMapMode('fallback');
        }
      } else if (attempts < 14) {
        attempts += 1;
        setTimeout(tryWindyBoot, 250);
      } else {
        setFallbackReason(
          'Windy.com external scripts unavailable in current sandbox. Interactive ISRO satellite + GIS overlay active.'
        );
        setMapMode('fallback');
      }
    };

    tryWindyBoot();
  };

  // Fetch session token & origin-validated /api/map-config, then boot Windy or resilient GIS fallback
  useEffect(() => {
    let cancelled = false;

    async function initMapConfig() {
      try {
        const sessionRes = await fetch('/api/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({}),
        });
        if (!sessionRes.ok) {
          throw new Error('Session handshake unavailable');
        }
        const sessionData = (await sessionRes.json()) as { token: string };

        const configRes = await fetch('/api/map-config', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${sessionData.token}`,
            'X-Requested-With': 'XMLHttpRequest',
          },
        });
        if (!configRes.ok) {
          throw new Error('Map configuration request rejected');
        }
        const config = (await configRes.json()) as MapConfigResponse;

        if (cancelled) return;

        const safeUrl = sanitizeExternalHttpUrl(
          config.appUrl || (typeof window !== 'undefined' ? window.location.origin : null)
        );
        setExternalHostUrl(safeUrl);

        if (!config.configured || !config.windyKey) {
          setFallbackReason(
            'Add WINDY_API_KEY in AI Studio Settings → Secrets and whitelist your .ai.studio host on Windy.com to stream live Windy tiles. Interactive ISRO satellite + GIS layers remain active.'
          );
          setMapMode('fallback');
          return;
        }

        setAvailableWindyKey(config.windyKey);

        // Auto-initialize live Windy tiles on published .ai.studio / .googleusercontent.com hosts.
        // On non-whitelisted dev/preview domains (localhost / *.run.app), keep interactive ISRO GIS
        // active cleanly without triggering 403 domain-whitelist errors, and let operators connect on demand.
        const hostname = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
        const isPublishedWindyHost =
          hostname.endsWith('.ai.studio') || hostname.endsWith('.googleusercontent.com');

        if (!isPublishedWindyHost) {
          setFallbackReason(
            'Interactive ISRO Satellite + GIS layer active in preview. Whitelist this host in your Windy API dashboard or open on .ai.studio, then connect live Windy tiles.'
          );
          setMapMode('fallback');
          return;
        }

        launchWindyLive(config.windyKey, () => !cancelled);
      } catch {
        if (!cancelled) {
          setFallbackReason(
            'Running photorealistic ISRO Earth Observation + GIS infrastructure layer. Configure WINDY_API_KEY in Settings → Secrets for live Windy atmospheric tiles.'
          );
          setMapMode('fallback');
        }
      }
    }

    initMapConfig();

    return () => {
      cancelled = true;
      if (bootTimeoutRef.current) clearTimeout(bootTimeoutRef.current);
    };
  }, []);

  // Sync overlay toggle to Windy store
  useEffect(() => {
    if (mapMode === 'windy' && windyApiRef.current) {
      windyApiRef.current.store.set('overlay', activeOverlay);
    }
  }, [activeOverlay, mapMode]);

  // Smooth fly-to when selected target changes
  useEffect(() => {
    if (mapMode === 'windy' && windyApiRef.current && selectedTarget) {
      windyApiRef.current.map.flyTo(
        [selectedTarget.groundTruthCoord.lat, selectedTarget.groundTruthCoord.lon],
        14,
        { duration: 1.1 }
      );
    }
  }, [selectedTarget, mapMode]);

  // Sync GIS Leaflet overlays when in live Windy mode
  useEffect(() => {
    const L = window.L;
    const group = leafletLayerGroupRef.current;
    if (mapMode !== 'windy' || !L || !group) return;

    group.clearLayers();

    if (gisToggles.populationHeatmap) {
      POPULATION_HOTSPOTS.forEach((spot) => {
        L.circle([spot.lat, spot.lon], {
          radius: spot.radiusMeters,
          color: spot.riskTier === 'high' ? '#EF4444' : '#F59E0B',
          fillColor: spot.riskTier === 'high' ? '#EF4444' : '#F59E0B',
          fillOpacity: 0.22,
          weight: 1,
        })
          .bindTooltip(`${spot.ward} — Est. ${spot.estimatedAffected.toLocaleString()} affected`)
          .addTo(group);
      });
    }

    GIS_ROUTES.forEach((route) => {
      if (route.status === 'accessible' && !gisToggles.accessibleRoutes) return;
      if (route.status === 'blocked' && !gisToggles.blockedRoutes) return;
      L.polyline(route.latLngs, {
        color: route.status === 'accessible' ? '#10B981' : '#EF4444',
        weight: 4,
        dashArray: route.status === 'blocked' ? '8, 6' : undefined,
        opacity: 0.9,
      })
        .bindTooltip(`${route.name} (${route.status.toUpperCase()})`)
        .addTo(group);
    });

    GIS_FACILITIES.forEach((fac) => {
      if (fac.kind === 'hospital' && !gisToggles.hospitals) return;
      if (fac.kind === 'shelter' && !gisToggles.shelters) return;
      L.circleMarker([fac.lat, fac.lon], {
        radius: 7,
        color: '#0B0F17',
        weight: 2,
        fillColor: fac.kind === 'hospital' ? '#38BDF8' : '#10B981',
        fillOpacity: 0.95,
      })
        .bindTooltip(`${fac.name} — ${fac.capacityStatus}`)
        .addTo(group);
    });

    if (gisToggles.detectionPins) {
      targets.forEach((target) => {
        const color =
          target.severity === 'critical'
            ? '#EF4444'
            : target.severity === 'warning'
              ? '#F59E0B'
              : '#10B981';
        L.circleMarker([target.groundTruthCoord.lat, target.groundTruthCoord.lon], {
          radius: target.id === selectedTargetId ? 9 : 6,
          color: '#FFFFFF',
          weight: target.id === selectedTargetId ? 2.5 : 1.5,
          fillColor: color,
          fillOpacity: 0.95,
        })
          .bindTooltip(`${target.code}: ${target.label}`)
          .on('click', () => onSelectTarget(target.id))
          .addTo(group);
      });
    }
  }, [mapMode, gisToggles, targets, selectedTargetId, onSelectTarget]);

  // Smooth pan transform for fallback satellite canvas centered smoothly toward selected target
  const panTransform = useMemo(() => {
    const scale = zoomLevel;
    if (scale <= 1.01) {
      return 'translate3d(0%, 0%, 0) scale(1)';
    }
    const targetX = selectedTarget ? selectedTarget.mapPos.x : 50;
    const targetY = selectedTarget ? selectedTarget.mapPos.y : 50;
    const maxShift = ((scale - 1) / (2 * scale)) * 100;
    const dx = Math.max(-maxShift, Math.min(maxShift, (50 - targetX) * 0.55));
    const dy = Math.max(-maxShift, Math.min(maxShift, (50 - targetY) * 0.55));
    return `translate3d(${dx.toFixed(2)}%, ${dy.toFixed(2)}%, 0) scale(${scale.toFixed(2)})`;
  }, [zoomLevel, selectedTarget]);

  // Map background satellite image reacts to Windy overlay selection in fallback mode
  const fallbackImageSrc = useMemo(() => {
    if (activeOverlay === 'radar') return MISSION_ASSETS.satSar;
    if (activeOverlay === 'rain') return MISSION_ASSETS.satHyperspectral;
    return MISSION_ASSETS.satAfterOptical;
  }, [activeOverlay]);

  const activeHoveredTarget = useMemo(
    () => targets.find((t) => t.id === hoveredTargetId) || null,
    [targets, hoveredTargetId]
  );

  return (
    <section
      aria-label="Live Satellite and GIS Infrastructure Map"
      className="flex flex-col liquid-glass rounded-xl overflow-hidden"
    >
      {/* Top Tactical Map Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
              Windy Live Satellite & GIS Command Map
            </h2>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 whitespace-nowrap">
              · {mapMode === 'windy' ? 'Windy Live Stream' : 'ISRO Tactical GIS Layer'}
            </span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 font-mono tabular-nums mt-0.5 truncate">
            {SCENARIO_META.regionName} · {selectedTarget.groundTruthCoord.lat.toFixed(5)}° N,{' '}
            {selectedTarget.groundTruthCoord.lon.toFixed(5)}° E · UAV {uavFrame.timecode}
          </p>
        </div>

        {/* Reactive Windy Overlay Toggles */}
        <div className="flex items-center gap-2 flex-wrap">
          <div
            role="group"
            aria-label="Atmospheric map overlay"
            className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-[#0B0F17]/80 border border-slate-300/70 dark:border-slate-800 rounded-lg"
          >
            {OVERLAY_OPTIONS.map((opt) => {
              const active = activeOverlay === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onOverlayChange(opt.id)}
                  aria-pressed={active}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-white dark:bg-amber-500/20 text-slate-900 dark:text-amber-300 border border-amber-500/50 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowLayerDrawer((prev) => !prev)}
            aria-expanded={showLayerDrawer}
            aria-label="Toggle GIS infrastructure layers"
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showLayerDrawer
                ? 'bg-slate-900 text-white dark:bg-slate-800 dark:text-slate-100 border-slate-700 dark:border-slate-600'
                : 'bg-white/75 dark:bg-[#0B0F17]/80 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-800 hover:border-slate-400 dark:hover:border-slate-700'
            }`}
          >
            <Layers className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            GIS Layers
          </button>
        </div>
      </div>

      {/* Collapsible GIS Infrastructure Filter Strip */}
      {showLayerDrawer && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5 bg-slate-100/75 dark:bg-[#0D131F]/80 border-b border-slate-200/80 dark:border-slate-800 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.accessibleRoutes}
              onChange={() => onToggleGisLayer('accessibleRoutes')}
              className="accent-emerald-500 rounded"
            />
            <span className="text-emerald-700 dark:text-emerald-400 font-medium">Accessible Routes</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">({gisStats.accessibleRouteCount})</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.blockedRoutes}
              onChange={() => onToggleGisLayer('blockedRoutes')}
              className="accent-red-500 rounded"
            />
            <span className="text-red-700 dark:text-red-400 font-medium">Flooded / Blocked</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">({gisStats.blockedRouteCount})</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.hospitals}
              onChange={() => onToggleGisLayer('hospitals')}
              className="accent-sky-500 rounded"
            />
            <span>Hospitals</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">({gisStats.visibleHospitalCount})</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.shelters}
              onChange={() => onToggleGisLayer('shelters')}
              className="accent-emerald-500 rounded"
            />
            <span>Shelters</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">({gisStats.visibleShelterCount})</span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.populationHeatmap}
              onChange={() => onToggleGisLayer('populationHeatmap')}
              className="accent-amber-500 rounded"
            />
            <span>Population Heatmap</span>
            <span className="font-mono text-slate-500 dark:text-slate-400">
              ({gisStats.totalAffectedPopulation.toLocaleString()} pax)
            </span>
          </label>
          <label className="inline-flex items-center gap-2 text-slate-800 dark:text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gisToggles.detectionPins}
              onChange={() => onToggleGisLayer('detectionPins')}
              className="accent-amber-500 rounded"
            />
            <span>Target Pins</span>
          </label>
        </div>
      )}

      {/* Map Viewport Stage */}
      <div
        data-testid="tactical-map-viewport"
        className={`relative w-full overflow-hidden bg-[#0B0F17] ${
          expanded ? 'h-[620px]' : 'h-[470px] lg:h-[520px]'
        }`}
      >
        {/* Live Windy Mount Container (visible when Windy boots cleanly) */}
        <div
          id="windy"
          className={mapMode === 'windy' ? 'w-full h-full relative z-10' : 'hidden'}
        />

        {/* Resilient Photorealistic ISRO Satellite + Interactive GIS Fallback Canvas */}
        {mapMode !== 'windy' && (
          <div className="relative w-full h-full overflow-hidden select-none">
            <div
              className="w-full h-full transition-transform duration-700 ease-out will-change-transform relative"
              style={{ transform: panTransform }}
            >
              {/* Photorealistic Satellite Base Image */}
              <img
                src={fallbackImageSrc}
                alt={`Chennai Adyar River Basin orbital ${activeOverlay} view`}
                referrerPolicy="no-referrer"
                className={`w-full h-full object-cover transition-all duration-500 ${
                  activeOverlay === 'wind'
                    ? 'brightness-90 contrast-110 saturate-75'
                    : activeOverlay === 'rain'
                      ? 'brightness-90 contrast-115'
                      : activeOverlay === 'radar'
                        ? 'brightness-95 contrast-125'
                        : 'brightness-90 contrast-105'
                }`}
              />

              {/* Atmospheric Overlay Shader Layer */}
              {activeOverlay === 'wind' && (
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full pointer-events-none opacity-65"
                >
                  <defs>
                    <linearGradient id="windFlow" x1="100%" y1="0%" x2="0%" y2="40%">
                      <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.1" />
                      <stop offset="50%" stopColor="#F59E0B" stopOpacity="0.7" />
                      <stop offset="100%" stopColor="#38BDF8" stopOpacity="0.1" />
                    </linearGradient>
                  </defs>
                  {[14, 28, 42, 56, 70, 84].map((y) => (
                    <path
                      key={y}
                      d={`M 98 ${y - 6} Q 68 ${y - 2}, 42 ${y + 3} T 2 ${y + 9}`}
                      fill="none"
                      stroke="url(#windFlow)"
                      strokeWidth="0.45"
                      strokeDasharray="3 2"
                    />
                  ))}
                </svg>
              )}

              {activeOverlay === 'rain' && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 pointer-events-none bg-gradient-to-tr from-sky-950/35 via-indigo-900/20 to-amber-500/20 mix-blend-screen"
                />
              )}

              {activeOverlay === 'radar' && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 pointer-events-none bg-[radial-gradient(circle_at_64%_42%,rgba(239,68,68,0.28),rgba(245,158,11,0.18)_32%,rgba(16,185,129,0.10)_58%,transparent_75%)]"
                />
              )}

              {/* Subtle Coordinate Grid Hairlines */}
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-hidden="true"
                className="absolute inset-0 w-full h-full pointer-events-none opacity-20"
              >
                {[20, 40, 60, 80].map((pos) => (
                  <g key={pos}>
                    <line x1={pos} y1={0} x2={pos} y2={100} stroke="#94A3B8" strokeWidth="0.12" />
                    <line x1={0} y1={pos} x2={100} y2={pos} stroke="#94A3B8" strokeWidth="0.12" />
                  </g>
                ))}
              </svg>

              {/* GIS Infrastructure SVG Layer: Population Heatmap + Accessible/Blocked Roads */}
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                aria-label="GIS Infrastructure Polylines and Population Density"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {/* Population Density Heatmap */}
                {gisToggles.populationHeatmap &&
                  POPULATION_HOTSPOTS.map((spot) => (
                    <g key={spot.id}>
                      <circle
                        cx={spot.mapPos.x}
                        cy={spot.mapPos.y}
                        r={spot.mapPos.rPct}
                        fill={
                          spot.riskTier === 'high'
                            ? 'rgba(239, 68, 68, 0.24)'
                            : 'rgba(245, 158, 11, 0.22)'
                        }
                        stroke={
                          spot.riskTier === 'high'
                            ? 'rgba(239, 68, 68, 0.65)'
                            : 'rgba(245, 158, 11, 0.65)'
                        }
                        strokeWidth="0.3"
                        strokeDasharray="1.2 0.8"
                      />
                    </g>
                  ))}

                {/* Road Network Polylines: Green Accessible vs Red Blocked */}
                {GIS_ROUTES.map((route) => {
                  if (route.status === 'accessible' && !gisToggles.accessibleRoutes) return null;
                  if (route.status === 'blocked' && !gisToggles.blockedRoutes) return null;
                  const pts = route.svgPoints.map(([x, y]) => `${x},${y}`).join(' ');
                  const isAccessible = route.status === 'accessible';
                  return (
                    <g key={route.id}>
                      <polyline
                        points={pts}
                        fill="none"
                        stroke="#0B0F17"
                        strokeWidth="1.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        opacity="0.7"
                      />
                      <polyline
                        points={pts}
                        fill="none"
                        stroke={isAccessible ? '#10B981' : '#EF4444'}
                        strokeWidth="0.85"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeDasharray={isAccessible ? undefined : '2.2 1.4'}
                      />
                    </g>
                  );
                })}
              </svg>

              {/* GIS Hospitals & Emergency Shelters */}
              {GIS_FACILITIES.map((fac) => {
                if (fac.kind === 'hospital' && !gisToggles.hospitals) return null;
                if (fac.kind === 'shelter' && !gisToggles.shelters) return null;
                return (
                  <div
                    key={fac.id}
                    style={{ left: `${fac.mapPos.x}%`, top: `${fac.mapPos.y}%` }}
                    className="absolute -translate-x-1/2 -translate-y-1/2 z-10 pointer-events-none"
                  >
                    <div className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#0B0F17]/90 border border-slate-700/90 text-[10px] font-mono text-slate-200 whitespace-nowrap">
                      <span
                        className={`font-bold ${
                          fac.kind === 'hospital' ? 'text-sky-400' : 'text-emerald-400'
                        }`}
                      >
                        {fac.kind === 'hospital' ? '+ H' : '▲ S'}
                      </span>
                      <span>{fac.name.split(' ')[0]}</span>
                    </div>
                  </div>
                );
              })}

              {/* Georeferenced Detection Target Pins with Pulsing Radar Ping */}
              {gisToggles.detectionPins &&
                targets.map((target) => {
                  const isSelected = target.id === selectedTargetId;
                  const colorClasses =
                    target.severity === 'critical'
                      ? 'bg-red-500 border-red-200 text-red-50'
                      : target.severity === 'warning'
                        ? 'bg-amber-500 border-amber-200 text-amber-950'
                        : 'bg-emerald-500 border-emerald-200 text-emerald-950';
                  const pingColor =
                    target.severity === 'critical'
                      ? 'border-red-400/80'
                      : target.severity === 'warning'
                        ? 'border-amber-400/80'
                        : 'border-emerald-400/80';

                  return (
                    <button
                      key={target.id}
                      type="button"
                      onClick={() => {
                        onSelectTarget(target.id);
                        setZoomLevel((z) => (z < 1.35 ? 1.35 : z));
                      }}
                      onMouseEnter={() => setHoveredTargetId(target.id)}
                      onMouseLeave={() => setHoveredTargetId(null)}
                      onFocus={() => setHoveredTargetId(target.id)}
                      onBlur={() => setHoveredTargetId(null)}
                      aria-label={`Focus target ${target.code} ${target.label}`}
                      style={{ left: `${target.mapPos.x}%`, top: `${target.mapPos.y}%` }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 z-20 group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-full cursor-pointer"
                    >
                      {/* Pulsing Radar Ping on Active / Critical Target */}
                      {isSelected && (
                        <span
                          aria-hidden="true"
                          className={`absolute -inset-3 rounded-full border-2 ${pingColor} animate-radar-ping pointer-events-none`}
                        />
                      )}
                      <span
                        className={`relative flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono font-semibold shadow-md transition-transform ${
                          isSelected ? 'scale-110 ring-2 ring-white/80' : 'hover:scale-105'
                        } ${colorClasses}`}
                      >
                        <MapPin className="w-3 h-3 shrink-0" aria-hidden="true" />
                        {target.code}
                      </span>
                    </button>
                  );
                })}
            </div>

            {/* Bottom Scrim & Active Target / Hover Tooltip HUD */}
            <div className="absolute bottom-3 left-3 right-3 z-30 flex flex-wrap items-end justify-between gap-3 pointer-events-none">
              {/* Target Telemetry Tooltip Card */}
              <div className="pointer-events-auto max-w-md bg-[#0B0F17]/92 backdrop-blur-sm border border-slate-700/90 rounded-md px-3 py-2.5">
                {(() => {
                  const displayTarget = activeHoveredTarget || selectedTarget;
                  const tone =
                    displayTarget.severity === 'critical'
                      ? 'text-red-400'
                      : displayTarget.severity === 'warning'
                        ? 'text-amber-400'
                        : 'text-emerald-400';
                  return (
                    <>
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span className="font-mono font-semibold text-slate-100">
                          {displayTarget.code} · {displayTarget.label}
                        </span>
                        <span className={`font-mono font-semibold shrink-0 ${tone}`}>
                          {displayTarget.statusLabel}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-slate-400 mt-1">
                        <span>
                          {displayTarget.groundTruthCoord.lat.toFixed(5)}°N,{' '}
                          {displayTarget.groundTruthCoord.lon.toFixed(5)}°E
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>Depth {displayTarget.waterDepthMeters.toFixed(1)} m</span>
                        {displayTarget.estimatedPeople > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-200">
                              Est. {displayTarget.estimatedPeople} pax
                            </span>
                          </>
                        )}
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* Map Zoom & Recenter Controls */}
              <div className="pointer-events-auto flex items-center gap-1 bg-[#0B0F17]/92 border border-slate-700/90 rounded-md p-1">
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.min(2.0, Number((z + 0.25).toFixed(2))))}
                  aria-label="Zoom in satellite map"
                  className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors cursor-pointer"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel((z) => Math.max(1.0, Number((z - 0.25).toFixed(2))))}
                  aria-label="Zoom out satellite map"
                  className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors cursor-pointer"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel(1.0)}
                  aria-label="Reset map viewport to full basin"
                  className="p-1.5 text-slate-300 hover:text-white hover:bg-slate-800 rounded transition-colors cursor-pointer"
                >
                  <Crosshair className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Top-Left Compact Active Overlay Readout */}
            <div className="absolute top-3 left-3 z-30 flex items-center gap-2 px-2.5 py-1.5 bg-[#0B0F17]/90 border border-slate-700/80 rounded text-[11px] font-mono text-slate-200 pointer-events-none">
              <Radio className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
              <span>
                Layer:{' '}
                <strong className="text-amber-300">
                  {OVERLAY_OPTIONS.find((o) => o.id === activeOverlay)?.label}
                </strong>
              </span>
              <span aria-hidden="true" className="text-slate-600">
                /
              </span>
              <span className="text-slate-400">
                {OVERLAY_OPTIONS.find((o) => o.id === activeOverlay)?.description}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Bottom GIS Route Legend & Resilient Windy Fallback Notice */}
      <div className="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45 flex flex-col gap-2.5">
        {/* Route Accessibility Summary Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
              Accessible Corridors: {gisStats.accessibleRouteCount} (Sardar Patel, Guindy Ridge)
            </span>
            <span className="inline-flex items-center gap-1.5 text-red-700 dark:text-red-400 font-medium">
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
              Flooded / Blocked: {gisStats.blockedRouteCount} (Thiru Vi Ka Bridge, Kotturpuram)
            </span>
          </div>
          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
            <Navigation className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <span>
              Zoom {zoomLevel.toFixed(2)}× · {gisStats.visibleHospitalCount} Hospitals ·{' '}
              {gisStats.visibleShelterCount} Shelters
            </span>
          </div>
        </div>

        {/* Resilient Windy.com Preview Guard Footer */}
        {mapMode === 'fallback' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80 text-xs text-slate-600 dark:text-slate-400">
            <p className="leading-relaxed">{fallbackReason}</p>
            <div className="flex items-center gap-3 shrink-0">
              {availableWindyKey && (
                <button
                  type="button"
                  onClick={() => launchWindyLive(availableWindyKey, () => true)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300 hover:bg-amber-500/20 font-medium whitespace-nowrap cursor-pointer transition-colors"
                >
                  Connect Live Windy
                </button>
              )}
              {externalHostUrl && (
                <a
                  href={externalHostUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400 hover:text-amber-600 dark:hover:text-amber-300 font-medium whitespace-nowrap shrink-0"
                >
                  Open Live Host
                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
