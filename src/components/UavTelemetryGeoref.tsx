import { useMemo, useState } from 'react';
import {
  Crosshair,
  Pause,
  Play,
  Radar,
  Target,
} from 'lucide-react';
import { MISSION_ASSETS, SCENARIO_META } from '../data/chennaiScenario';
import type { DetectionTarget, UavTelemetryFrame } from '../types/mission';
import { computeGeorefError, formatTimecode } from '../utils/geospatial';

interface UavTelemetryGeorefProps {
  targets: DetectionTarget[];
  selectedTargetId: string;
  onSelectTarget: (targetId: string) => void;
  uavFrame: UavTelemetryFrame;
  uavTimeSec: number;
  isPlaying: boolean;
  onTogglePlay: () => void;
  onSeekTime: (sec: number) => void;
  expanded?: boolean;
}

export default function UavTelemetryGeoref({
  targets,
  selectedTargetId,
  onSelectTarget,
  uavFrame,
  uavTimeSec,
  isPlaying,
  onTogglePlay,
  onSeekTime,
  expanded = false,
}: UavTelemetryGeorefProps) {
  const [hoveredBoxId, setHoveredBoxId] = useState<string | null>(null);

  const selectedTarget = useMemo(
    () => targets.find((t) => t.id === selectedTargetId) || targets[0],
    [targets, selectedTargetId]
  );

  const hoveredTarget = useMemo(
    () => targets.find((t) => t.id === hoveredBoxId) || null,
    [targets, hoveredBoxId]
  );

  const georef = useMemo(
    () => computeGeorefError(selectedTarget.estimatedCoord, selectedTarget.groundTruthCoord),
    [selectedTarget]
  );

  // Subtle camera pan effect synced to UAV timecode so scrubbing feels alive
  const cameraPanX = useMemo(() => {
    const normalized = (uavTimeSec / SCENARIO_META.uavDurationSec) * 2 - 1;
    return Number((normalized * -1.4).toFixed(2));
  }, [uavTimeSec]);

  const gradeTone =
    georef.accuracyGrade === 'NOMINAL'
      ? { text: 'text-emerald-600 dark:text-emerald-400', stroke: '#10B981', label: '● Nominal Lock' }
      : georef.accuracyGrade === 'CAUTION'
        ? { text: 'text-amber-600 dark:text-amber-400', stroke: '#F59E0B', label: '▲ Marginal Drift' }
        : { text: 'text-red-600 dark:text-red-400', stroke: '#EF4444', label: '✖ High Drift' };

  // SVG semicircular arc math (radius 64, circumference half = pi * 64 ≈ 201.06)
  const arcLength = 201.06;
  const dashOffset = arcLength * (1 - georef.gaugePct / 100);

  return (
    <section
      aria-label="UAV Aerial Feed and Georeferencing Error Gauge"
      className="liquid-glass rounded-xl overflow-hidden flex flex-col"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
        <div>
          <div className="flex items-center gap-2">
            <Radar className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              UAV Optical Detection Feed & Georeferencing Error Gauge
            </h2>
          </div>
          <p className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-400 mt-0.5">
            {SCENARIO_META.uavCallsign} · ALT {uavFrame.altitudeMeters} m AGL · HDG{' '}
            {String(uavFrame.headingDeg).padStart(3, '0')}° · {uavFrame.rtkFixQuality}
          </p>
        </div>

        <div className="flex items-center gap-2 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300">
          <span>Gimbal {uavFrame.gimbalPitchDeg.toFixed(1)}°</span>
          <span aria-hidden="true" className="text-slate-400 dark:text-slate-600">
            ·
          </span>
          <span>GS {uavFrame.groundSpeedKts.toFixed(1)} kts</span>
        </div>
      </div>

      {/* Main Split: UAV Feed + Georef Gauge */}
      <div
        className={`grid grid-cols-1 ${
          expanded ? 'lg:grid-cols-12' : 'xl:grid-cols-12'
        } divide-y xl:divide-y-0 xl:divide-x divide-slate-200/80 dark:divide-slate-800/80`}
      >
        {/* Left: Photorealistic UAV Aerial Camera Viewport with Interactive Bounding Boxes */}
        <div className="xl:col-span-8 flex flex-col">
          <div
            data-testid="uav-feed-viewport"
            className={`relative w-full overflow-hidden bg-[#0B0F17] ${
              expanded ? 'h-[430px]' : 'h-[320px] md:h-[360px]'
            }`}
          >
            {/* Photorealistic UAV Camera Frame */}
            <div
              className="w-full h-full relative transition-transform duration-300 ease-out"
              style={{ transform: `translate3d(${cameraPanX}%, 0, 0) scale(1.04)` }}
            >
              <img
                src={MISSION_ASSETS.uavAerialFeed}
                alt="Photorealistic tactical UAV aerial feed of flooded Chennai Adyar river bridge and stranded rooftop civilians"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover brightness-95 contrast-105"
              />

              {/* Subtle Optical Reticle Crosshair */}
              <div
                aria-hidden="true"
                className="absolute inset-0 pointer-events-none flex items-center justify-center opacity-35"
              >
                <div className="w-16 h-16 border border-slate-200/40 rounded-full flex items-center justify-center">
                  <div className="w-1.5 h-1.5 bg-amber-400 rounded-full" />
                </div>
              </div>

              {/* Interactive Detection Bounding Boxes */}
              {targets.map((target) => {
                const isSelected = target.id === selectedTargetId;
                const isHovered = target.id === hoveredBoxId;
                const borderStyle =
                  target.severity === 'critical'
                    ? isSelected || isHovered
                      ? 'border-red-400 bg-red-500/15'
                      : 'border-red-500/75 bg-red-500/5'
                    : target.severity === 'warning'
                      ? isSelected || isHovered
                        ? 'border-amber-300 bg-amber-500/15'
                        : 'border-amber-400/75 bg-amber-500/5'
                      : isSelected || isHovered
                        ? 'border-emerald-300 bg-emerald-500/15'
                        : 'border-emerald-400/75 bg-emerald-500/5';

                const tagBg =
                  target.severity === 'critical'
                    ? 'bg-red-600 text-white'
                    : target.severity === 'warning'
                      ? 'bg-amber-500 text-slate-950'
                      : 'bg-emerald-500 text-slate-950';

                return (
                  <button
                    key={target.id}
                    type="button"
                    onClick={() => {
                      onSelectTarget(target.id);
                      onSeekTime(target.timestampSec);
                    }}
                    onMouseEnter={() => setHoveredBoxId(target.id)}
                    onMouseLeave={() => setHoveredBoxId(null)}
                    onFocus={() => setHoveredBoxId(target.id)}
                    onBlur={() => setHoveredBoxId(null)}
                    aria-label={`Inspect UAV detection ${target.code} ${target.label}`}
                    style={{
                      left: `${target.bbox.x}%`,
                      top: `${target.bbox.y}%`,
                      width: `${target.bbox.w}%`,
                      height: `${target.bbox.h}%`,
                    }}
                    className={`absolute border-2 transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white cursor-pointer ${borderStyle} ${
                      isSelected ? 'z-20 shadow-[0_0_0_1px_rgba(255,255,255,0.65)]' : 'z-10'
                    }`}
                  >
                    <span
                      className={`absolute -top-5 left-0 px-1.5 py-0.5 text-[10px] font-mono font-bold whitespace-nowrap ${tagBg}`}
                    >
                      {target.code} · {target.confidencePct.toFixed(1)}%
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Top-Left HUD Telemetry Overlay */}
            <div className="absolute top-3 left-3 z-30 bg-[#0B0F17]/85 border border-slate-700/80 rounded px-2.5 py-1.5 text-[11px] font-mono tabular-nums text-slate-200 pointer-events-none space-y-0.5">
              <div>
                UAV POS {uavFrame.lat.toFixed(5)}°N · {uavFrame.lon.toFixed(5)}°E
              </div>
              <div className="text-slate-400">
                PITCH {uavFrame.pitchDeg.toFixed(1)}° / ROLL {uavFrame.rollDeg.toFixed(1)}° · WIND{' '}
                {uavFrame.windHeadwindKts.toFixed(1)} kts
              </div>
            </div>

            {/* Hover / Active Bounding Box Tooltip Overlay */}
            <div className="absolute bottom-3 left-3 right-3 z-30 pointer-events-none flex justify-between items-end gap-3">
              <div className="bg-[#0B0F17]/92 backdrop-blur-sm border border-slate-700/90 rounded px-3 py-2 max-w-lg">
                {(() => {
                  const active = hoveredTarget || selectedTarget;
                  return (
                    <>
                      <div className="flex items-center gap-2 text-xs font-mono">
                        <span className="font-semibold text-amber-300">{active.code}</span>
                        <span className="text-slate-100 font-sans font-medium">
                          {active.label}
                        </span>
                        <span className="text-slate-400">· {active.confidencePct}% conf</span>
                      </div>
                      <p className="text-[11px] text-slate-300 mt-0.5 leading-snug">
                        {active.notes}
                      </p>
                    </>
                  );
                })()}
              </div>
              <div className="hidden sm:block bg-[#0B0F17]/90 border border-slate-700/80 rounded px-2.5 py-1.5 text-[11px] font-mono tabular-nums text-amber-300 whitespace-nowrap">
                REC {formatTimecode(uavTimeSec)} / {formatTimecode(SCENARIO_META.uavDurationSec)}
              </div>
            </div>
          </div>

          {/* Synchronized Timeline Scrubber & Play/Pause Bar */}
          <div className="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45 space-y-2.5">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? 'Pause UAV telemetry playback' : 'Play UAV telemetry playback'}
                className="inline-flex items-center justify-center w-8 h-8 rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 transition-colors shrink-0 cursor-pointer"
              >
                {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>

              <div className="flex-1 min-w-0">
                <input
                  type="range"
                  min={0}
                  max={SCENARIO_META.uavDurationSec}
                  step={1}
                  value={Math.round(uavTimeSec)}
                  onChange={(e) => onSeekTime(Number(e.target.value))}
                  aria-label="UAV mission timeline scrubber synced to satellite map"
                  className="w-full accent-amber-500 cursor-pointer"
                />
                <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400 mt-0.5">
                  <span>{uavFrame.telemetryNote}</span>
                  <span>
                    {formatTimecode(uavTimeSec)} / {formatTimecode(SCENARIO_META.uavDurationSec)}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Target Jump Buttons (Single-Row Compact Controls) */}
            <div className="flex flex-wrap items-center gap-1.5">
              {targets.map((target) => {
                const active = target.id === selectedTargetId;
                const dotColor =
                  target.severity === 'critical'
                    ? 'text-red-600 dark:text-red-400'
                    : target.severity === 'warning'
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400';
                const shortName =
                  target.code === 'T-01'
                    ? 'Rooftop'
                    : target.code === 'T-02'
                      ? 'Bridge'
                      : target.code === 'T-03'
                        ? 'Boats'
                        : target.code === 'T-04'
                          ? 'Flyover'
                          : 'Kotturpuram';
                return (
                  <button
                    key={target.id}
                    type="button"
                    onClick={() => {
                      onSelectTarget(target.id);
                      onSeekTime(target.timestampSec);
                    }}
                    aria-pressed={active}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white dark:bg-slate-800 border-amber-500/60 text-slate-900 dark:text-slate-100 font-medium shadow-xs'
                        : 'bg-white/60 dark:bg-[#0B0F17]/80 border-slate-300/80 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:border-slate-400 dark:hover:border-slate-700'
                    }`}
                  >
                    <Target className={`w-3 h-3 ${dotColor}`} aria-hidden="true" />
                    <span className="font-mono">{target.code}</span>
                    <span className="hidden sm:inline">{shortName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Precision Georeferencing Error Gauge */}
        <div className="xl:col-span-4 p-4 bg-slate-50/45 dark:bg-slate-950/35 flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                Georeferencing Error Gauge
              </h3>
              <span className={`text-xs font-mono font-semibold ${gradeTone.text}`}>
                {gradeTone.label}
              </span>
            </div>
            <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 mt-0.5">
              Target {selectedTarget.code} · UAV Photogrammetry vs. ISRO DGPS
            </p>

            {/* Calibrated Semicircular Error Arc SVG */}
            <div className="mt-4 flex flex-col items-center">
              <svg
                viewBox="0 0 180 112"
                className="w-56 h-32 overflow-visible"
                role="img"
                aria-label={`Georeferencing 3D RMSE error ${georef.rmse3dMeters} meters (${georef.accuracyGrade})`}
              >
                {/* Background Track Arc */}
                <path
                  d="M 26 82 A 64 64 0 0 1 154 82"
                  fill="none"
                  className="stroke-slate-300 dark:stroke-slate-800"
                  strokeWidth="10"
                  strokeLinecap="round"
                />
                {/* Threshold Tick Marks (2m and 4m) */}
                <line x1="58" y1="26" x2="62" y2="33" stroke="#64748B" strokeWidth="1.5" />
                <line x1="122" y1="26" x2="118" y2="33" stroke="#64748B" strokeWidth="1.5" />
                {/* Active Value Arc */}
                <path
                  d="M 26 82 A 64 64 0 0 1 154 82"
                  fill="none"
                  stroke={gradeTone.stroke}
                  strokeWidth="10"
                  strokeLinecap="round"
                  strokeDasharray={arcLength}
                  strokeDashoffset={dashOffset}
                  className="transition-all duration-500 ease-out"
                />
                {/* Scale Bounds */}
                <text x="16" y="96" textAnchor="middle" className="fill-slate-500 font-mono text-[9px]">
                  0m
                </text>
                <text x="164" y="96" textAnchor="middle" className="fill-slate-500 font-mono text-[9px]">
                  6m
                </text>
                {/* Center Metric Value */}
                <text
                  x="90"
                  y="70"
                  textAnchor="middle"
                  className="fill-slate-900 dark:fill-slate-100 font-mono text-[24px] font-bold"
                >
                  {georef.rmse3dMeters.toFixed(2)}m
                </text>
                <text
                  x="90"
                  y="102"
                  textAnchor="middle"
                  className="fill-slate-600 dark:fill-slate-400 font-mono text-[9.5px]"
                >
                  3D RMSE DELTA
                </text>
              </svg>
            </div>

            {/* Component Deltas Grid */}
            <div className="grid grid-cols-3 gap-2 mt-2">
              <div className="liquid-glass-cell p-2 rounded-lg text-center">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Horiz Δ</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {georef.horizontalErrorMeters.toFixed(2)}m
                </div>
              </div>
              <div className="liquid-glass-cell p-2 rounded-lg text-center">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Vert ΔZ</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  ±{georef.verticalErrorMeters.toFixed(2)}m
                </div>
              </div>
              <div className="liquid-glass-cell p-2 rounded-lg text-center">
                <div className="text-[10px] text-slate-500 dark:text-slate-400">Azimuth</div>
                <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                  {String(georef.bearingDeg).padStart(3, '0')}°
                </div>
              </div>
            </div>
          </div>

          {/* Ground-Truth vs Photogrammetry Coordinate Table */}
          <div className="space-y-2 border-t border-slate-200/80 dark:border-slate-800/80 pt-3 text-xs">
            <div className="flex items-center gap-1.5 text-slate-800 dark:text-slate-300 font-medium">
              <Crosshair className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              Coordinate Verification ({selectedTarget.code})
            </div>
            <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
              <div className="liquid-glass-cell flex items-center justify-between px-2.5 py-1.5 rounded-lg">
                <span className="text-slate-500 dark:text-slate-400">UAV Est.</span>
                <span className="text-slate-900 dark:text-slate-200">
                  {selectedTarget.estimatedCoord.lat.toFixed(5)}°N,{' '}
                  {selectedTarget.estimatedCoord.lon.toFixed(5)}°E
                </span>
              </div>
              <div className="liquid-glass-cell flex items-center justify-between px-2.5 py-1.5 rounded-lg">
                <span className="text-emerald-700 dark:text-emerald-400">Ground Truth</span>
                <span className="text-emerald-800 dark:text-emerald-300 font-medium">
                  {selectedTarget.groundTruthCoord.lat.toFixed(5)}°N,{' '}
                  {selectedTarget.groundTruthCoord.lon.toFixed(5)}°E
                </span>
              </div>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
              Recommended Asset:{' '}
              <span className="text-slate-900 dark:text-slate-200 font-medium">
                {selectedTarget.recommendedAsset}
              </span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
