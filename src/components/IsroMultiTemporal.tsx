import { useRef, useState } from 'react';
import { MoveHorizontal, Satellite } from 'lucide-react';
import { MISSION_ASSETS, SCENARIO_META } from '../data/chennaiScenario';
import type { SensorLayer } from '../types/mission';

interface IsroMultiTemporalProps {
  activeSensor: SensorLayer;
  onSensorChange: (sensor: SensorLayer) => void;
  expanded?: boolean;
}

const SENSOR_METADATA: Record<
  SensorLayer,
  {
    label: string;
    shortLabel: string;
    satellite: string;
    resolution: string;
    bandInfo: string;
    imageSrc: string;
    summary: string;
  }
> = {
  optical: {
    label: 'High-Res Optical RGB',
    shortLabel: 'Optical RGB',
    satellite: 'ISRO Cartosat-3 (PAN + MX)',
    resolution: '0.28 m GSD',
    bandInfo: '450–860 nm True Color',
    imageSrc: MISSION_ASSETS.satAfterOptical,
    summary:
      'True-color post-surge capture confirming brown silt outflow plume into the Bay of Bengal and bridge deck submergence.',
  },
  sar: {
    label: 'SAR (Synthetic Aperture Radar)',
    shortLabel: 'SAR Radar',
    satellite: 'ISRO RISAT-2B (X-Band)',
    resolution: '1.00 m Spotlight',
    bandInfo: '9.65 GHz · 100% Cloud/Night Penetration',
    imageSrc: MISSION_ASSETS.satSar,
    summary:
      'Specular dark radar returns map standing floodwater beneath dense monsoon cloud cover while bright double-bounce returns isolate intact rooftops.',
  },
  hyperspectral: {
    label: 'Hyperspectral Surface/Damage Mask',
    shortLabel: 'Hyperspectral Mask',
    satellite: 'ISRO HySIS / EOS-06 Fusion',
    resolution: '3.20 m Spectral',
    bandInfo: 'VNIR/SWIR 55-Band Classification',
    imageSrc: MISSION_ASSETS.satHyperspectral,
    summary:
      'Spectral damage mask separates deep standing water (cobalt), waterlogged structural damage (amber-crimson), and elevated dry corridors (emerald).',
  },
};

export default function IsroMultiTemporal({
  activeSensor,
  onSensorChange,
  expanded = false,
}: IsroMultiTemporalProps) {
  const [splitPct, setSplitPct] = useState<number>(52);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const sensor = SENSOR_METADATA[activeSensor];

  function updateSplitFromClientX(clientX: number) {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(5, Math.min(95, Number(pct.toFixed(1)))));
  }

  return (
    <section
      aria-label="ISRO Earth Observation Multi-Temporal Switcher"
      className="liquid-glass rounded-xl overflow-hidden flex flex-col"
    >
      {/* Header & Sensor Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
        <div>
          <div className="flex items-center gap-2">
            <Satellite className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              ISRO Earth Observation & Multi-Temporal Comparison
            </h2>
          </div>
          <p className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-0.5">
            {sensor.satellite} · {sensor.resolution} · {sensor.bandInfo}
          </p>
        </div>

        {/* Sensor Layer Toggles */}
        <div
          role="group"
          aria-label="Satellite sensor layer"
          className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-[#0B0F17]/80 border border-slate-300/70 dark:border-slate-800 rounded-lg"
        >
          {(Object.keys(SENSOR_METADATA) as SensorLayer[]).map((key) => {
            const active = activeSensor === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onSensorChange(key)}
                aria-pressed={active}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-amber-500/20 text-slate-900 dark:text-amber-300 border border-amber-500/45 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 border border-transparent'
                }`}
              >
                {SENSOR_METADATA[key].shortLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Interactive Split-Screen Before vs. After Viewport */}
      <div
        ref={containerRef}
        data-testid="isro-comparison-stage"
        onPointerDown={(e) => {
          setIsDragging(true);
          updateSplitFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (isDragging) updateSplitFromClientX(e.clientX);
        }}
        onPointerUp={() => setIsDragging(false)}
        onPointerLeave={() => setIsDragging(false)}
        className={`relative w-full overflow-hidden bg-[#0B0F17] select-none cursor-ew-resize ${
          expanded ? 'h-[500px]' : 'h-[320px] md:h-[360px]'
        }`}
      >
        {/* Base Layer (After Disaster / Active Sensor Layer) */}
        <img
          src={sensor.imageSrc}
          alt={`Post-disaster ${sensor.label} imagery of Chennai Adyar Basin`}
          referrerPolicy="no-referrer"
          draggable={false}
          className="absolute inset-0 w-full h-full object-cover"
        />

        {/* Clipped Left Layer (Before Disaster Baseline Optical) */}
        <div
          style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
          className="absolute inset-0 w-full h-full"
        >
          <img
            src={MISSION_ASSETS.satBeforeOptical}
            alt="Pre-disaster dry baseline optical satellite imagery of Chennai Adyar Basin"
            referrerPolicy="no-referrer"
            draggable={false}
            className="w-full h-full object-cover"
          />
        </div>

        {/* Vertical Split Divider Line & Handle */}
        <div
          style={{ left: `${splitPct}%` }}
          aria-hidden="true"
          className="absolute top-0 bottom-0 w-0.5 bg-amber-400 shadow-[0_0_12px_rgba(245,158,11,0.65)] pointer-events-none"
        >
          <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-8 h-8 rounded-full bg-[#0B0F17] border border-amber-400 flex items-center justify-center text-amber-300 shadow-lg">
            <MoveHorizontal className="w-4 h-4" />
          </div>
        </div>

        {/* Left & Right Corner Acquisition Labels */}
        <div className="absolute top-3 left-3 px-2.5 py-1 bg-[#0B0F17]/90 border border-slate-700/80 rounded text-[11px] font-mono text-slate-200 pointer-events-none">
          BEFORE · {SCENARIO_META.beforeTimestamp}
        </div>
        <div className="absolute top-3 right-3 px-2.5 py-1 bg-[#0B0F17]/90 border border-amber-500/40 rounded text-[11px] font-mono text-amber-200 pointer-events-none">
          AFTER ({sensor.shortLabel}) · {SCENARIO_META.afterTimestamp}
        </div>
      </div>

      {/* Accessible Range Scrubber + Scientific Telemetry Footer */}
      <div className="px-4 py-3 border-t border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45 space-y-2.5">
        <div className="flex items-center gap-3">
          <label
            htmlFor="isro-split-slider"
            className="text-xs font-mono text-slate-600 dark:text-slate-400 whitespace-nowrap"
          >
            Before / After Split
          </label>
          <input
            id="isro-split-slider"
            type="range"
            min={5}
            max={95}
            step={1}
            value={Math.round(splitPct)}
            onChange={(e) => setSplitPct(Number(e.target.value))}
            aria-label="Before versus After disaster satellite comparison slider"
            className="flex-1 accent-amber-500 cursor-pointer"
          />
          <span className="text-xs font-mono tabular-nums text-amber-700 dark:text-amber-300 w-12 text-right font-semibold">
            {Math.round(splitPct)}%
          </span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-700 dark:text-slate-300">
          <p className="leading-relaxed max-w-3xl">{sensor.summary}</p>
          <div className="font-mono tabular-nums text-[11px] text-slate-600 dark:text-slate-400 whitespace-nowrap">
            Inundated Extent:{' '}
            <span className="text-red-600 dark:text-red-400 font-semibold">
              {SCENARIO_META.inundatedAreaSqKm} km²
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
