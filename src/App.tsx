import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import WindySatelliteMap from './components/WindySatelliteMap';
import AiWeatherPanel from './components/AiWeatherPanel';
import IsroMultiTemporal from './components/IsroMultiTemporal';
import UavTelemetryGeoref from './components/UavTelemetryGeoref';
import AgentDispatchConsole from './components/AgentDispatchConsole';
import SecurityExportsHub from './components/SecurityExportsHub';
import FloatingGeminiBot from './components/FloatingGeminiBot';
import {
  DETECTION_TARGETS,
  INITIAL_AGENT_LOGS,
  INITIAL_AI_WEATHER_BRIEF,
  INITIAL_DISPATCH_ORDERS,
  INITIAL_WEATHER_TELEMETRY,
  SCENARIO_META,
  UAV_TELEMETRY_FRAMES,
} from './data/chennaiScenario';
import type {
  AgentLogEntry,
  AiWeatherBrief,
  AuditLogEntry,
  AuthSession,
  DispatchOrder,
  GisLayerToggles,
  OperatorRole,
  SensorLayer,
  WindyOverlay,
  WorkspaceSection,
} from './types/mission';
import { interpolateUavState } from './utils/geospatial';

const NAV_ITEMS: { id: WorkspaceSection; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'earth-obs', label: 'Earth Obs' },
  { id: 'uav-georef', label: 'UAV & Georef' },
  { id: 'agent-dispatch', label: '4-Agent AI' },
  { id: 'security-exports', label: 'Security & Data' },
];

export default function App() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [activeSection, setActiveSection] = useState<WorkspaceSection>('overview');
  const [activeOverlay, setActiveOverlay] = useState<WindyOverlay>('satellite');
  const [activeSensor, setActiveSensor] = useState<SensorLayer>('sar');
  const [selectedTargetId, setSelectedTargetId] = useState<string>(DETECTION_TARGETS[0].id);
  const [uavTimeSec, setUavTimeSec] = useState<number>(DETECTION_TARGETS[0].timestampSec);
  const [isPlayingUav, setIsPlayingUav] = useState<boolean>(false);

  const [gisToggles, setGisToggles] = useState<GisLayerToggles>({
    accessibleRoutes: true,
    blockedRoutes: true,
    hospitals: true,
    shelters: true,
    populationHeatmap: true,
    detectionPins: true,
  });

  const [weatherBrief, setWeatherBrief] = useState<AiWeatherBrief>(INITIAL_AI_WEATHER_BRIEF);
  const [agentLogs, setAgentLogs] = useState<AgentLogEntry[]>(INITIAL_AGENT_LOGS);
  const [dispatchOrders, setDispatchOrders] = useState<DispatchOrder[]>(INITIAL_DISPATCH_ORDERS);
  const [dispatchTriggerCount, setDispatchTriggerCount] = useState<number>(0);

  // Server-verified RBAC session (held strictly in JS memory, never localStorage)
  const [session, setSession] = useState<AuthSession | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [auditChainValid, setAuditChainValid] = useState<boolean>(true);

  const dispatchSectionRef = useRef<HTMLDivElement | null>(null);

  // Sync Tailwind v4 `.dark` class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  const sessionTokenRef = useRef<string | null>(null);
  useEffect(() => {
    sessionTokenRef.current = session?.token ?? null;
  }, [session?.token]);

  const fetchAuditLogs = useCallback(async (tokenOverride?: string) => {
    const activeToken = tokenOverride || sessionTokenRef.current;
    if (!activeToken) return;
    try {
      const res = await fetch('/api/audit-logs', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          'X-Requested-With': 'XMLHttpRequest',
        },
      });
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.logs)) {
        setAuditLogs(data.logs as AuditLogEntry[]);
        setAuditChainValid(Boolean(data.chainValid));
      }
    } catch {
      // Non-fatal background audit refresh error
    }
  }, []);

  const switchRoleSession = useCallback(
    async (
      role: OperatorRole,
      operatorName?: string,
      passcode?: string
    ): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({ role, operatorName, passcode }),
        });
        const data = await res.json();
        if (!res.ok) {
          return { ok: false, error: data.error || 'Role switch denied.' };
        }
        const nextSession = data as AuthSession;
        sessionTokenRef.current = nextSession.token;
        setSession(nextSession);
        await fetchAuditLogs(nextSession.token);
        return { ok: true };
      } catch (err: unknown) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Unable to authenticate RBAC role.',
        };
      }
    },
    [fetchAuditLogs]
  );

  // Boot initial RBAC session + audit log feed strictly once on mount
  useEffect(() => {
    let active = true;
    async function bootSession() {
      try {
        const res = await fetch('/api/session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({}),
        });
        if (!res.ok || !active) return;
        const data = (await res.json()) as AuthSession;
        if (!active) return;
        sessionTokenRef.current = data.token;
        setSession(data);
        await fetchAuditLogs(data.token);
      } catch {
        // Keep UI interactive if server temporarily unavailable
      }
    }
    bootSession();
    return () => {
      active = false;
    };
  }, [fetchAuditLogs]);

  // Playback loop for synchronized UAV telemetry timeline -> map target fly-to
  useEffect(() => {
    if (!isPlayingUav) return;
    const timer = setInterval(() => {
      setUavTimeSec((prev) => (prev >= SCENARIO_META.uavDurationSec ? 0 : prev + 1));
    }, 650);
    return () => clearInterval(timer);
  }, [isPlayingUav]);

  const currentUavFrame = useMemo(
    () => interpolateUavState(UAV_TELEMETRY_FRAMES, uavTimeSec),
    [uavTimeSec]
  );

  useEffect(() => {
    if (!isPlayingUav) return;
    if (currentUavFrame.activeTargetId && currentUavFrame.activeTargetId !== selectedTargetId) {
      setSelectedTargetId(currentUavFrame.activeTargetId);
    }
  }, [isPlayingUav, currentUavFrame.activeTargetId, selectedTargetId]);

  const selectedTarget = useMemo(
    () => DETECTION_TARGETS.find((t) => t.id === selectedTargetId) || DETECTION_TARGETS[0],
    [selectedTargetId]
  );

  function handleToggleGisLayer(key: keyof GisLayerToggles) {
    setGisToggles((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function handleHeaderPrimaryDispatch() {
    setDispatchTriggerCount((c) => c + 1);
    if (activeSection !== 'overview' && activeSection !== 'agent-dispatch') {
      setActiveSection('agent-dispatch');
    } else if (activeSection === 'overview') {
      dispatchSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  return (
    <div className="min-h-screen text-slate-900 dark:text-slate-100 flex flex-col transition-colors">
      {/* Strict 3-Zone Liquid Glass Top Bar Contract */}
      <header className="sticky top-0 z-40 liquid-glass-header border-b border-slate-200/80 dark:border-slate-800/80">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('overview');
            }}
            className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            AegisEO
          </a>

          {/* Zone 2: 5 Clean Single-Line Navigation Links */}
          <nav
            aria-label="Mission control sections"
            className="flex items-center gap-4 sm:gap-6 overflow-x-auto"
          >
            {NAV_ITEMS.map((item) => {
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveSection(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`text-xs sm:text-sm font-medium pb-0.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'text-amber-600 dark:text-amber-400 border-amber-500 dark:border-amber-400'
                      : 'text-slate-600 dark:text-slate-400 border-transparent hover:text-slate-950 dark:hover:text-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary Action CTA */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={handleHeaderPrimaryDispatch}
              className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-500 text-slate-950 hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              Dispatch Analysis
            </button>
          </div>
        </div>
      </header>

      {/* Main Mission-Control Workspace */}
      <main id="top" className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-6">
        {/* Contextual Operation Ribbon + Theme Switcher (Cleanly Below Header) */}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-slate-300/70 dark:border-slate-800/80 pb-3.5">
          <div>
            <h1 className="text-lg sm:text-xl font-semibold text-slate-900 dark:text-slate-100 tracking-tight">
              {SCENARIO_META.regionName} — Coastal Flood Command
            </h1>
            <p className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-1">
              {SCENARIO_META.operationName} · {SCENARIO_META.satellitePass} · Role:{' '}
              <span className="text-slate-900 dark:text-slate-200 font-semibold">
                {session?.role || 'Authenticating'}
              </span>{' '}
              · Active Target:{' '}
              <span className="text-amber-700 dark:text-amber-300 font-semibold">
                {selectedTarget.code} ({selectedTarget.damageSeverity})
              </span>
            </p>
          </div>

          {/* Dark / Light Theme Switcher Control */}
          <div
            role="group"
            aria-label="Color theme mode"
            className="liquid-glass-cell inline-flex items-center gap-1 p-1 rounded-lg shrink-0"
          >
            <button
              type="button"
              onClick={() => setTheme('light')}
              aria-pressed={theme === 'light'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                theme === 'light'
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Sun className="w-3.5 h-3.5" aria-hidden="true" />
              Light
            </button>
            <button
              type="button"
              onClick={() => setTheme('dark')}
              aria-pressed={theme === 'dark'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                theme === 'dark'
                  ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              <Moon className="w-3.5 h-3.5" aria-hidden="true" />
              Dark
            </button>
          </div>
        </div>

        {/* OVERVIEW WORKSPACE */}
        {activeSection === 'overview' && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
              <div className="lg:col-span-8 flex flex-col">
                <WindySatelliteMap
                  activeOverlay={activeOverlay}
                  onOverlayChange={setActiveOverlay}
                  targets={DETECTION_TARGETS}
                  selectedTargetId={selectedTargetId}
                  onSelectTarget={setSelectedTargetId}
                  uavFrame={currentUavFrame}
                  gisToggles={gisToggles}
                  onToggleGisLayer={handleToggleGisLayer}
                />
              </div>
              <div className="lg:col-span-4 flex flex-col">
                <AiWeatherPanel
                  telemetry={INITIAL_WEATHER_TELEMETRY}
                  activeOverlay={activeOverlay}
                  brief={weatherBrief}
                  onBriefUpdate={setWeatherBrief}
                  session={session}
                  onAuditRefresh={() => fetchAuditLogs()}
                />
              </div>
            </div>

            <IsroMultiTemporal activeSensor={activeSensor} onSensorChange={setActiveSensor} />

            <UavTelemetryGeoref
              targets={DETECTION_TARGETS}
              selectedTargetId={selectedTargetId}
              onSelectTarget={setSelectedTargetId}
              uavFrame={currentUavFrame}
              uavTimeSec={uavTimeSec}
              isPlaying={isPlayingUav}
              onTogglePlay={() => setIsPlayingUav((p) => !p)}
              onSeekTime={(sec) => {
                setIsPlayingUav(false);
                setUavTimeSec(sec);
              }}
            />

            <div ref={dispatchSectionRef}>
              <AgentDispatchConsole
                selectedTarget={selectedTarget}
                weatherTelemetry={INITIAL_WEATHER_TELEMETRY}
                logs={agentLogs}
                orders={dispatchOrders}
                onLogsUpdate={setAgentLogs}
                onOrdersUpdate={setDispatchOrders}
                externalTriggerCount={dispatchTriggerCount}
                session={session}
                onAuditRefresh={() => fetchAuditLogs()}
              />
            </div>

            <SecurityExportsHub
              targets={DETECTION_TARGETS}
              session={session}
              onSwitchRole={switchRoleSession}
              auditLogs={auditLogs}
              auditChainValid={auditChainValid}
              onAuditRefresh={() => fetchAuditLogs()}
            />
          </>
        )}

        {/* FOCUSED VIEWS */}
        {activeSection === 'earth-obs' && (
          <IsroMultiTemporal
            activeSensor={activeSensor}
            onSensorChange={setActiveSensor}
            expanded
          />
        )}

        {activeSection === 'uav-georef' && (
          <UavTelemetryGeoref
            targets={DETECTION_TARGETS}
            selectedTargetId={selectedTargetId}
            onSelectTarget={setSelectedTargetId}
            uavFrame={currentUavFrame}
            uavTimeSec={uavTimeSec}
            isPlaying={isPlayingUav}
            onTogglePlay={() => setIsPlayingUav((p) => !p)}
            onSeekTime={(sec) => {
              setIsPlayingUav(false);
              setUavTimeSec(sec);
            }}
            expanded
          />
        )}

        {activeSection === 'agent-dispatch' && (
          <AgentDispatchConsole
            selectedTarget={selectedTarget}
            weatherTelemetry={INITIAL_WEATHER_TELEMETRY}
            logs={agentLogs}
            orders={dispatchOrders}
            onLogsUpdate={setAgentLogs}
            onOrdersUpdate={setDispatchOrders}
            externalTriggerCount={dispatchTriggerCount}
            session={session}
            onAuditRefresh={() => fetchAuditLogs()}
          />
        )}

        {activeSection === 'security-exports' && (
          <SecurityExportsHub
            targets={DETECTION_TARGETS}
            session={session}
            onSwitchRole={switchRoleSession}
            auditLogs={auditLogs}
            auditChainValid={auditChainValid}
            onAuditRefresh={() => fetchAuditLogs()}
          />
        )}
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-300/70 dark:border-slate-800/80 py-4 px-4 sm:px-6 text-xs text-slate-600 dark:text-slate-500">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2 pr-32">
          <span>AegisEO Tactical Earth Observation & Flood Response Console</span>
          <span className="font-mono">
            Scenario: Chennai Adyar River Basin · WGS84 / UTM Zone 44N
          </span>
        </div>
      </footer>

      {/* Floating Liquid Glass Gemini AI Bot */}
      <FloatingGeminiBot
        selectedTarget={selectedTarget}
        activeOverlay={activeOverlay}
        weatherTelemetry={INITIAL_WEATHER_TELEMETRY}
        session={session}
      />
    </div>
  );
}
