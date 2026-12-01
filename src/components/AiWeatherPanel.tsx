import { useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CloudRain,
  Compass,
  RefreshCw,
  Send,
  Wind,
} from 'lucide-react';
import type {
  AiWeatherBrief,
  AuthSession,
  WeatherQueryAnswer,
  WeatherTelemetry,
  WindyOverlay,
} from '../types/mission';

interface AiWeatherPanelProps {
  telemetry: WeatherTelemetry;
  activeOverlay: WindyOverlay;
  brief: AiWeatherBrief;
  onBriefUpdate: (next: AiWeatherBrief) => void;
  session: AuthSession | null;
  onAuditRefresh: () => void;
}

const TACTICAL_PRESET_QUERIES = [
  'Safe 30-min UAV window over T-01 rooftop?',
  'Helicopter hoist wind shear risk at Adyar Bridge?',
  'When will Kotturpuram floodwater begin receding?',
];

export default function AiWeatherPanel({
  telemetry,
  activeOverlay,
  brief,
  onBriefUpdate,
  session,
  onAuditRefresh,
}: AiWeatherPanelProps) {
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);

  const [queryInput, setQueryInput] = useState('');
  const [isQuerying, setIsQuerying] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [queryAnswers, setQueryAnswers] = useState<WeatherQueryAnswer[]>([]);
  const [activeHorizonIdx, setActiveHorizonIdx] = useState<number>(0);

  async function handleRefreshBrief() {
    setIsRefreshing(true);
    setRefreshError(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (session?.token) headers.Authorization = `Bearer ${session.token}`;

      const res = await fetch('/api/ai-weather', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: 'brief',
          lat: telemetry.lat,
          lon: telemetry.lon,
          locationName: telemetry.locationName,
          activeOverlay,
          telemetry,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Weather intelligence refresh failed.');
      }
      onBriefUpdate(data as AiWeatherBrief);
      onAuditRefresh();
    } catch (err: unknown) {
      setRefreshError(
        err instanceof Error ? err.message : 'Unable to reach Gemini AI Weather endpoint.'
      );
    } finally {
      setIsRefreshing(false);
    }
  }

  async function submitTacticalQuery(questionText: string) {
    const trimmed = questionText.trim();
    if (!trimmed) {
      setQueryError('Enter a tactical flight or flood weather query first.');
      return;
    }

    setIsQuerying(true);
    setQueryError(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (session?.token) headers.Authorization = `Bearer ${session.token}`;

      const res = await fetch('/api/ai-weather', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          mode: 'query',
          lat: telemetry.lat,
          lon: telemetry.lon,
          locationName: telemetry.locationName,
          activeOverlay,
          telemetry,
          query: trimmed,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Tactical weather query failed.');
      }
      setQueryAnswers((prev) => [
        {
          id: `wq-${Date.now()}`,
          question: data.question || trimmed,
          answer: data.answer,
          flightStatus: data.flightStatus || 'CAUTION',
          timestampUtc: data.timestampUtc || new Date().toISOString().slice(11, 19) + ' UTC',
        },
        ...prev.slice(0, 3),
      ]);
      setQueryInput('');
      onAuditRefresh();
    } catch (err: unknown) {
      setQueryError(err instanceof Error ? err.message : 'Unable to query Gemini AI Weather.');
    } finally {
      setIsQuerying(false);
    }
  }

  function handleFormSubmit(e: FormEvent) {
    e.preventDefault();
    submitTacticalQuery(queryInput);
  }

  const stageExcess = (telemetry.adyarRiverStageMeters - telemetry.dangerStageMeters).toFixed(2);

  return (
    <aside
      aria-label="AI Weather Intelligence Module"
      className="flex flex-col liquid-glass rounded-xl overflow-hidden h-full"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            AI Weather Intelligence
          </h2>
          <p className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-0.5">
            {brief.generatedBy === 'gemini' ? 'Live Gemini Synthesis' : 'Baseline Met Brief'} ·{' '}
            {brief.updatedAtUtc}
          </p>
        </div>
        <button
          type="button"
          onClick={handleRefreshBrief}
          disabled={isRefreshing}
          aria-label="Refresh AI Weather brief with Gemini"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 bg-white/75 dark:bg-[#0B0F17]/80 text-slate-800 dark:text-slate-200 hover:border-amber-500/60 hover:text-amber-700 dark:hover:text-amber-200 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <RefreshCw
            className={`w-3.5 h-3.5 text-amber-600 dark:text-amber-400 ${
              isRefreshing ? 'animate-spin' : ''
            }`}
            aria-hidden="true"
          />
          {isRefreshing ? 'Synthesizing...' : 'Sync Gemini'}
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-3.5">
        {/* Live Telemetry Strip (4 crisp tabular cells) */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="liquid-glass-cell p-2.5 rounded-lg">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Rainfall Rate</span>
              <CloudRain className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            </div>
            <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
              {telemetry.rainfallRateMmHr.toFixed(1)}
              <span className="text-[11px] text-slate-500 dark:text-slate-400 ml-1">mm/hr</span>
            </div>
            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
              Cloud Cover {telemetry.cloudDensityPct}%
            </div>
          </div>

          <div className="liquid-glass-cell p-2.5 rounded-lg">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Wind / Gusts</span>
              <Wind className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            </div>
            <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-slate-900 dark:text-slate-100">
              {telemetry.windSustainedKts}/{telemetry.windGustKts}
              <span className="text-[11px] text-slate-500 dark:text-slate-400 ml-1">kts</span>
            </div>
            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
              {telemetry.windDirection} · Vis {telemetry.visibilityKm} km
            </div>
          </div>

          <div className="liquid-glass-cell p-2.5 rounded-lg">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Adyar Stage</span>
              <AlertTriangle className="w-3.5 h-3.5 text-red-600 dark:text-red-400" aria-hidden="true" />
            </div>
            <div className="mt-1 font-mono tabular-nums text-lg font-semibold text-red-600 dark:text-red-400">
              {telemetry.adyarRiverStageMeters.toFixed(2)}
              <span className="text-[11px] text-slate-500 dark:text-slate-400 ml-1">m</span>
            </div>
            <div className="text-[11px] font-mono text-red-700 dark:text-red-300/90">
              +{stageExcess} m over danger
            </div>
          </div>

          <div className="liquid-glass-cell p-2.5 rounded-lg">
            <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400">
              <span>Storm Track</span>
              <Compass className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            </div>
            <div className="mt-1 font-mono tabular-nums text-sm font-semibold text-slate-900 dark:text-slate-100 leading-tight">
              WNW 14 km/h
            </div>
            <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 mt-0.5">
              Tide Surge +{telemetry.tideSurgeMeters.toFixed(2)} m
            </div>
          </div>
        </div>

        {/* Refresh Error Notice */}
        {refreshError && (
          <div
            role="alert"
            className="p-2.5 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-200"
          >
            {refreshError}
          </div>
        )}

        {/* Atmospheric & UAV Window Synthesis */}
        <div className="space-y-2 border-t border-slate-200/80 dark:border-slate-800/80 pt-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              Atmospheric Synthesis
            </span>
            <span className="font-mono text-amber-700 dark:text-amber-400 tabular-nums">
              Ceiling ≤ {brief.flightCeilingMeters} m AGL
            </span>
          </div>
          <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
            {brief.summary}
          </p>
          <p className="text-xs text-amber-950 dark:text-amber-200/95 bg-amber-100/75 dark:bg-amber-950/25 border border-amber-500/35 rounded-lg p-2.5 leading-relaxed">
            <span className="font-semibold text-amber-800 dark:text-amber-300">UAV Corridor: </span>
            {brief.uavWindowAssessment}
          </p>
        </div>

        {/* 6-Hour & 24-Hour Escalation Risk Forecast (Compact Segmented Switcher) */}
        <div className="space-y-2 border-t border-slate-200/80 dark:border-slate-800/80 pt-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-800 dark:text-slate-200">
              Escalation Forecast
            </h3>
            <div
              role="group"
              aria-label="Forecast horizon"
              className="flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-[#0B0F17]/80 border border-slate-300/70 dark:border-slate-800 rounded-md"
            >
              {brief.escalations.map((esc, idx) => (
                <button
                  key={esc.horizon}
                  type="button"
                  onClick={() => setActiveHorizonIdx(idx)}
                  aria-pressed={activeHorizonIdx === idx}
                  className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors whitespace-nowrap cursor-pointer ${
                    activeHorizonIdx === idx
                      ? 'bg-white dark:bg-amber-500/20 text-slate-900 dark:text-amber-300 border border-amber-500/45 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {esc.horizon.replace(' Risk', '')}
                </button>
              ))}
            </div>
          </div>

          {(() => {
            const esc = brief.escalations[activeHorizonIdx] || brief.escalations[0];
            if (!esc) return null;
            const levelTone =
              esc.level === 'Critical'
                ? 'text-red-600 dark:text-red-400'
                : esc.level === 'High'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400';
            return (
              <div className="liquid-glass-cell p-2.5 rounded-lg space-y-1.5 text-xs">
                <div className="flex items-center justify-between font-mono">
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {esc.horizon}
                  </span>
                  <span className={`font-semibold ${levelTone}`}>▲ {esc.level}</span>
                </div>
                <p className="text-slate-700 dark:text-slate-300 leading-snug">
                  <span className="text-slate-500 dark:text-slate-400">Flood: </span>
                  {esc.floodProjection}
                </p>
                <p className="text-slate-700 dark:text-slate-300 leading-snug">
                  <span className="text-slate-500 dark:text-slate-400">UAV Hazard: </span>
                  {esc.uavFlightHazard}
                </p>
                <p className="text-slate-700 dark:text-slate-300 leading-snug">
                  <span className="text-slate-500 dark:text-slate-400">Roads/Grid: </span>
                  {esc.infrastructureImpact}
                </p>
              </div>
            );
          })()}
        </div>

        {/* Interactive "Ask AI Weather" Tactical Query Bar */}
        <div className="space-y-2 border-t border-slate-200/80 dark:border-slate-800/80 pt-3">
          <label
            htmlFor="ask-ai-weather-input"
            className="block text-xs font-semibold text-slate-800 dark:text-slate-200"
          >
            Ask AI Weather — Flight & Flood Window Query
          </label>
          <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
            <input
              id="ask-ai-weather-input"
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Check safe UAV or helicopter window..."
              maxLength={400}
              className="flex-1 min-w-0 px-3 py-2 text-xs bg-white/85 dark:bg-[#0B0F17]/85 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              disabled={isQuerying}
              aria-label="Send tactical weather query"
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              {isQuerying ? 'Checking' : 'Ask'}
            </button>
          </form>

          {/* One-Click Tactical Prompts */}
          <div className="flex flex-wrap gap-1.5">
            {TACTICAL_PRESET_QUERIES.map((preset) => (
              <button
                key={preset}
                type="button"
                disabled={isQuerying}
                onClick={() => submitTacticalQuery(preset)}
                className="text-[11px] text-left px-2 py-1 rounded-md border border-slate-300/80 dark:border-slate-800 bg-white/65 dark:bg-[#0B0F17]/75 text-slate-700 dark:text-slate-400 hover:text-slate-950 dark:hover:text-slate-100 hover:border-amber-500/60 transition-colors cursor-pointer"
              >
                {preset}
              </button>
            ))}
          </div>

          {queryError && (
            <div
              role="alert"
              className="p-2 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-200"
            >
              {queryError}
            </div>
          )}

          {queryAnswers.length > 0 && (
            <div className="space-y-2 pt-1">
              {queryAnswers.map((item) => {
                const statusColor =
                  item.flightStatus === 'SAFE WINDOW'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : item.flightStatus === 'HOLD OPERATIONS'
                      ? 'text-red-600 dark:text-red-400'
                      : 'text-amber-600 dark:text-amber-400';
                return (
                  <div
                    key={item.id}
                    className="liquid-glass-cell p-2.5 rounded-lg space-y-1 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                      <span className={`font-semibold ${statusColor}`}>● {item.flightStatus}</span>
                      <span className="text-slate-500">{item.timestampUtc}</span>
                    </div>
                    <p className="text-slate-500 dark:text-slate-400 italic">“{item.question}”</p>
                    <p className="text-slate-800 dark:text-slate-200 leading-relaxed">
                      {item.answer}
                    </p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
