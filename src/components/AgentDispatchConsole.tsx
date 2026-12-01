import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Loader2,
  Lock,
  Play,
  Route,
  ShieldCheck,
} from 'lucide-react';
import type {
  AgentLogEntry,
  AuthSession,
  DetectionTarget,
  DispatchOrder,
  WeatherTelemetry,
} from '../types/mission';
import { computeGeorefError } from '../utils/geospatial';

interface AgentDispatchConsoleProps {
  selectedTarget: DetectionTarget;
  weatherTelemetry: WeatherTelemetry;
  logs: AgentLogEntry[];
  orders: DispatchOrder[];
  onLogsUpdate: (updater: (prev: AgentLogEntry[]) => AgentLogEntry[]) => void;
  onOrdersUpdate: (updater: (prev: DispatchOrder[]) => DispatchOrder[]) => void;
  externalTriggerCount: number;
  session: AuthSession | null;
  onAuditRefresh: () => void;
}

const AGENT_DIRECTORY = [
  {
    id: 'vision-perception',
    index: '01',
    name: 'Vision & Perception Agent',
    role: 'Object Counts, Bounding Boxes & Anomaly Classes',
  },
  {
    id: 'damage-assessment',
    index: '02',
    name: 'Damage Assessment Agent',
    role: 'Critical / Severe / Moderate Scoring & Stranded Civilians',
  },
  {
    id: 'spatial-weather',
    index: '03',
    name: 'Spatial & AI Weather Reasoning Agent',
    role: 'Hospitals, Road Access, Elevation & Live AI Weather',
  },
  {
    id: 'response-logistics',
    index: '04',
    name: 'Emergency Response & Logistics Agent',
    role: 'Ranked Explainable Action Plan & Resource Allocation',
  },
] as const;

export default function AgentDispatchConsole({
  selectedTarget,
  weatherTelemetry,
  logs,
  orders,
  onLogsUpdate,
  onOrdersUpdate,
  externalTriggerCount,
  session,
  onAuditRefresh,
}: AgentDispatchConsoleProps) {
  const [commanderNote, setCommanderNote] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [approvalMessage, setApprovalMessage] = useState<{
    tone: 'success' | 'error';
    text: string;
  } | null>(null);
  const [approvingOrderId, setApprovingOrderId] = useState<string | null>(null);
  const lastTriggerRef = useRef<number>(externalTriggerCount);

  const georef = computeGeorefError(
    selectedTarget.estimatedCoord,
    selectedTarget.groundTruthCoord
  );

  async function runFourAgentAnalysis() {
    if (isStreaming) return;
    setIsStreaming(true);
    setStreamError(null);
    onLogsUpdate(() => []);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (session?.token) {
        headers.Authorization = `Bearer ${session.token}`;
      }

      const res = await fetch('/api/agents/analyze', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          targetCode: selectedTarget.code,
          targetLabel: selectedTarget.label,
          sector: selectedTarget.sector,
          estimatedPeople: selectedTarget.estimatedPeople,
          submergedVehicles: selectedTarget.submergedVehicles,
          waterDepthMeters: selectedTarget.waterDepthMeters,
          rmseMeters: georef.rmse3dMeters,
          rainfallRateMmHr: weatherTelemetry.rainfallRateMmHr,
          windGustKts: weatherTelemetry.windGustKts,
          commanderNote: commanderNote.trim(),
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        const errJson = contentType.includes('application/json')
          ? await res.json()
          : { error: '4-Agent analysis endpoint returned an error.' };
        throw new Error(errJson.error || 'Unable to execute 4-agent reasoning.');
      }

      if (!res.body) {
        throw new Error('Streaming response body unavailable.');
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split('\n\n');
        buffer = frames.pop() || '';

        for (const frame of frames) {
          const lines = frame.split('\n');
          let eventType = 'message';
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;

          const payload = JSON.parse(dataLine);
          if (eventType === 'agent-step') {
            onLogsUpdate((prev) => [...prev, payload as AgentLogEntry]);
          } else if (eventType === 'dispatch-orders' && Array.isArray(payload.orders)) {
            onOrdersUpdate(() =>
              (payload.orders as DispatchOrder[]).map((o, idx) => ({
                ...o,
                rank: o.rank || idx + 1,
                approved: false,
              }))
            );
          } else if (eventType === 'error') {
            setStreamError(payload.error || 'Agent reasoning stream interrupted.');
          }
        }
      }
      onAuditRefresh();
    } catch (err: unknown) {
      setStreamError(
        err instanceof Error ? err.message : 'Unable to stream 4-agent Gemini analysis.'
      );
    } finally {
      setIsStreaming(false);
    }
  }

  async function handleApproveDispatch(order: DispatchOrder) {
    if (!session?.token) {
      setApprovalMessage({ tone: 'error', text: 'Active RBAC session required.' });
      return;
    }
    setApprovingOrderId(order.orderId);
    setApprovalMessage(null);
    try {
      const res = await fetch('/api/dispatch/approve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          orderId: order.orderId,
          targetCode: order.targetCode,
          priority: order.priority,
          assignedUnit: order.assignedUnit,
          corridor: order.corridor,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        onAuditRefresh();
        throw new Error(data.error || 'Dispatch approval denied.');
      }

      onOrdersUpdate((prev) =>
        prev.map((item) =>
          item.orderId === order.orderId
            ? {
                ...item,
                approved: true,
                approvedBy: data.approvedBy,
                approvedAtUtc: data.approvedAtUtc,
              }
            : item
        )
      );
      setApprovalMessage({
        tone: 'success',
        text: `${order.orderId} authorized by ${data.approvedBy} and sealed in immutable audit log.`,
      });
      onAuditRefresh();
    } catch (err: unknown) {
      setApprovalMessage({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to approve dispatch order.',
      });
    } finally {
      setApprovingOrderId(null);
    }
  }

  useEffect(() => {
    if (externalTriggerCount > lastTriggerRef.current) {
      lastTriggerRef.current = externalTriggerCount;
      runFourAgentAnalysis();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalTriggerCount]);

  const canApprove = Boolean(session?.permissions.canApproveDispatch);

  return (
    <section
      aria-label="Multi-Agent Orchestration and Explainable Action Plan Console"
      className="liquid-glass rounded-xl overflow-hidden"
    >
      {/* Header & Commander Directive Trigger */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
        <div>
          <div className="flex items-center gap-2">
            <Bot className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              4-Agent Orchestration & Explainable Dispatch Console
            </h2>
          </div>
          <p className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-0.5">
            Focus: {selectedTarget.code} ({selectedTarget.damageSeverity}) · Gemini Flash Structured JSON · Role:{' '}
            <span className="font-semibold text-slate-800 dark:text-slate-200">
              {session?.role || 'Initializing'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="commander-directive-input" className="sr-only">
            Commander priority directive
          </label>
          <input
            id="commander-directive-input"
            type="text"
            value={commanderNote}
            onChange={(e) => setCommanderNote(e.target.value)}
            placeholder="Optional commander priority directive..."
            maxLength={240}
            className="w-56 sm:w-72 px-3 py-1.5 text-xs bg-white/80 dark:bg-[#0B0F17]/80 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-500"
          />
          <button
            type="button"
            onClick={runFourAgentAnalysis}
            disabled={isStreaming}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-amber-500 text-slate-950 hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isStreaming ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {isStreaming ? 'Streaming Agents...' : 'Run 4-Agent Analysis'}
          </button>
        </div>
      </div>

      {/* Stream Error / RBAC Approval Status Banner */}
      {streamError && (
        <div
          role="alert"
          className="mx-4 mt-4 p-3 rounded-lg border border-red-500/40 bg-red-50 dark:bg-red-950/35 text-xs text-red-700 dark:text-red-200 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{streamError}</span>
        </div>
      )}

      {approvalMessage && (
        <div
          role="status"
          className={`mx-4 mt-4 p-3 rounded-lg border text-xs flex items-start gap-2 ${
            approvalMessage.tone === 'success'
              ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-200'
              : 'border-red-500/40 bg-red-50 dark:bg-red-950/35 text-red-700 dark:text-red-200'
          }`}
        >
          {approvalMessage.tone === 'success' ? (
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
          ) : (
            <Lock className="w-4 h-4 text-red-600 dark:text-red-400 shrink-0 mt-0.5" aria-hidden="true" />
          )}
          <span>{approvalMessage.text}</span>
        </div>
      )}

      {/* Two-Column Body: 4-Agent Collaboration Pipeline + Ranked Explainable Action Plan */}
      <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200/80 dark:divide-slate-800/80">
        {/* Left: Step-by-Step 4-Agent Pipeline */}
        <div className="lg:col-span-6 p-4 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-semibold text-slate-800 dark:text-slate-200">
              Step-by-Step Agent Collaboration
            </h3>
            <span className="font-mono text-slate-600 dark:text-slate-400 tabular-nums">
              {logs.length} / 4 Agents Reported
            </span>
          </div>

          <div className="space-y-2.5">
            {AGENT_DIRECTORY.map((agent) => {
              const entry = logs.find((l) => l.agentId === agent.id);
              const isWaiting = isStreaming && !entry;
              return (
                <div
                  key={agent.id}
                  className="liquid-glass-cell p-3 rounded-lg space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-amber-600 dark:text-amber-400 font-semibold">
                        {agent.index}.
                      </span>
                      <span className="font-semibold text-slate-900 dark:text-slate-100">
                        {agent.name}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono text-[11px]">
                      {isWaiting ? (
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300">
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          Evaluating...
                        </span>
                      ) : entry ? (
                        <span
                          className={
                            entry.status === 'warning'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {entry.status === 'warning' ? '▲ Alert' : '● Verified'} ·{' '}
                          {entry.timestampUtc}
                        </span>
                      ) : (
                        <span className="text-slate-500">Standby</span>
                      )}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{agent.role}</div>

                  {entry ? (
                    <>
                      <p className="text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                        {entry.message}
                      </p>
                      {entry.metrics && (
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 pt-0.5">
                          {entry.metrics}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-slate-500">
                      {isWaiting
                        ? 'Awaiting structured handoff from upstream agent...'
                        : 'Ready for next mission-control orchestration run.'}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Ranked Explainable Action Plan with Commander Approval RBAC */}
        <div className="lg:col-span-6 p-4 bg-slate-50/40 dark:bg-slate-950/35 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <h3 className="font-semibold text-slate-800 dark:text-slate-200">
              Ranked Explainable Action Plan
            </h3>
            <span className="font-mono text-emerald-600 dark:text-emerald-400 tabular-nums">
              {orders.filter((o) => o.approved).length} / {orders.length} Approved
            </span>
          </div>

          <div className="space-y-3">
            {orders.map((order) => {
              const priorityTone =
                order.priority === 'P1 Critical'
                  ? 'text-red-600 dark:text-red-400'
                  : order.priority === 'P2 Severe'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400';

              return (
                <div
                  key={order.orderId}
                  className="liquid-glass-cell p-3 rounded-lg space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                    <span className="font-semibold text-slate-900 dark:text-slate-100">
                      #{order.rank} · {order.orderId} · Target {order.targetCode}
                    </span>
                    <span className={`font-semibold ${priorityTone}`}>{order.priority}</span>
                  </div>

                  <div className="text-slate-800 dark:text-slate-200 font-medium">
                    {order.assignedUnit}
                  </div>

                  <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                    Zone: {order.deploymentZone}
                  </div>

                  <div className="flex items-start gap-1.5 text-emerald-700 dark:text-emerald-300/95 text-[11px]">
                    <Route className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{order.corridor}</span>
                  </div>

                  <div className="text-[11px] text-slate-700 dark:text-slate-300">
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      Resources:{' '}
                    </span>
                    {order.requiredResources.join(' · ')}
                  </div>

                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed text-[11px]">
                    <span className="font-semibold text-slate-700 dark:text-slate-300">
                      Justification:{' '}
                    </span>
                    {order.rationale}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-800/80">
                    <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-400">
                      ETA{' '}
                      <strong className="text-slate-900 dark:text-slate-100">
                        {order.etaMinutes} min
                      </strong>
                    </span>

                    {order.approved ? (
                      <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        Approved · {order.approvedBy} ({order.approvedAtUtc})
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleApproveDispatch(order)}
                        disabled={approvingOrderId === order.orderId}
                        aria-label={`Approve dispatch order ${order.orderId} for target ${order.targetCode}`}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          canApprove
                            ? 'bg-emerald-600 text-white hover:bg-emerald-500'
                            : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-300 dark:hover:bg-slate-700'
                        }`}
                      >
                        {approvingOrderId === order.orderId ? (
                          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                        ) : canApprove ? (
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Lock className="w-3 h-3" aria-hidden="true" />
                        )}
                        {canApprove ? 'Approve Dispatch' : 'Commander Required'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
