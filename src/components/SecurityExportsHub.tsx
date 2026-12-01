import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCode2,
  FileSpreadsheet,
  Lock,
  Shield,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import type {
  AuditLogEntry,
  AuthSession,
  DetectionTarget,
  OperatorRole,
} from '../types/mission';
import {
  buildDetectionsCsv,
  buildGeoJsonFeatureCollection,
} from '../utils/exportsAndValidation';

interface SecurityExportsHubProps {
  targets: DetectionTarget[];
  session: AuthSession | null;
  onSwitchRole: (role: OperatorRole, operatorName?: string, passcode?: string) => Promise<{
    ok: boolean;
    error?: string;
  }>;
  auditLogs: AuditLogEntry[];
  auditChainValid: boolean;
  onAuditRefresh: () => void;
}

type SchemaKind = 'uav-telemetry' | 'video-metadata' | 'geojson-layer';

const VALID_SAMPLES: Record<SchemaKind, string> = {
  'uav-telemetry': JSON.stringify(
    {
      callsign: 'GARUDA-UAV-04',
      sensorModel: 'ISRO-EO-GIMBAL-V2',
      frames: [
        {
          timestampSec: 12,
          lat: 13.01141,
          lon: 80.24487,
          altitudeMeters: 118,
          headingDeg: 295,
          groundSpeedKts: 11.2,
          rtkFixQuality: 'RTK-FIXED',
        },
      ],
    },
    null,
    2
  ),
  'video-metadata': JSON.stringify(
    {
      filename: 'garuda_adyar_pass_04.mp4',
      codec: 'H.265/HEVC',
      fps: 30,
      resolutionWidth: 1920,
      resolutionHeight: 1080,
      durationSec: 60,
      capturedAtIso: '2026-11-30T06:15:00.000Z',
    },
    null,
    2
  ),
  'geojson-layer': JSON.stringify(
    {
      type: 'FeatureCollection',
      name: 'Adyar_Evacuation_Waypoint',
      features: [
        {
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [80.24487, 13.01141] },
          properties: { Detection_ID: 'T-01', Severity: 'Critical' },
        },
      ],
    },
    null,
    2
  ),
};

const INVALID_SAMPLE = JSON.stringify(
  {
    callsign: 'X',
    sensorModel: 'U',
    frames: [
      {
        timestampSec: -10,
        lat: 214.5,
        lon: 80.2,
        altitudeMeters: 9200,
        headingDeg: 490,
        groundSpeedKts: 11,
        rtkFixQuality: 'UNKNOWN',
      },
    ],
  },
  null,
  2
);

const ROLES: {
  role: OperatorRole;
  summary: string;
}[] = [
  { role: 'Commander', summary: 'Full dispatch approval, GeoJSON/CSV export & ingest' },
  { role: 'Field Responder', summary: 'GeoJSON/CSV export & telemetry ingest (no P1 approval)' },
  { role: 'Analyst', summary: 'Read-only maps, AI Weather & 4-agent simulation' },
];

export default function SecurityExportsHub({
  targets,
  session,
  onSwitchRole,
  auditLogs,
  auditChainValid,
  onAuditRefresh,
}: SecurityExportsHubProps) {
  const [roleSwitching, setRoleSwitching] = useState(false);
  const [roleStatus, setRoleStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [passcodeInput, setPasscodeInput] = useState('');

  const [exportStatus, setExportStatus] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null
  );
  const [previewFormat, setPreviewFormat] = useState<'none' | 'geojson' | 'csv'>('none');

  const [schemaKind, setSchemaKind] = useState<SchemaKind>('uav-telemetry');
  const [jsonInput, setJsonInput] = useState<string>(VALID_SAMPLES['uav-telemetry']);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    message: string;
    issues?: { path: string; message: string }[];
  } | null>(null);

  const geoJsonString = useMemo(
    () => JSON.stringify(buildGeoJsonFeatureCollection(targets), null, 2),
    [targets]
  );

  const csvString = useMemo(() => buildDetectionsCsv(targets), [targets]);

  async function handleRoleClick(targetRole: OperatorRole) {
    setRoleSwitching(true);
    setRoleStatus(null);
    const result = await onSwitchRole(
      targetRole,
      undefined,
      targetRole === 'Commander' ? passcodeInput : undefined
    );
    if (result.ok) {
      setRoleStatus({ tone: 'ok', text: `Active RBAC clearance switched to ${targetRole}.` });
      setPasscodeInput('');
    } else {
      setRoleStatus({ tone: 'err', text: result.error || 'Role elevation failed.' });
    }
    setRoleSwitching(false);
  }

  function triggerBrowserDownload(filename: string, content: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function handleStructuredExport(format: 'geojson' | 'csv') {
    if (!session?.token) {
      setExportStatus({ tone: 'err', text: 'Active RBAC session required.' });
      return;
    }
    setExportStatus(null);
    try {
      const recordCount = format === 'geojson' ? targets.length * 2 : targets.length;
      const res = await fetch('/api/exports/authorize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({ format, recordCount }),
      });
      const data = await res.json();
      if (!res.ok) {
        onAuditRefresh();
        throw new Error(data.error || 'Export blocked by RBAC policy.');
      }

      if (format === 'geojson') {
        triggerBrowserDownload(
          'aegiseo-chennai-detections.geojson',
          geoJsonString,
          'application/geo+json;charset=utf-8'
        );
      } else {
        triggerBrowserDownload(
          'aegiseo-chennai-detections.csv',
          csvString,
          'text/csv;charset=utf-8'
        );
      }
      setExportStatus({
        tone: 'ok',
        text: `Downloaded ${format.toUpperCase()} (${recordCount} records) and logged SHA-256 audit entry ${data.auditEntry?.id || ''}.`,
      });
      onAuditRefresh();
    } catch (err: unknown) {
      setExportStatus({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Export failed.',
      });
    }
  }

  async function handleValidatePayload() {
    if (!session?.token) {
      setValidationResult({ valid: false, message: 'Active RBAC session required.' });
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(jsonInput);
    } catch {
      setValidationResult({
        valid: false,
        message: 'Invalid JSON syntax. Please check braces, quotes, and commas.',
      });
      return;
    }

    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch('/api/telemetry/validate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${session.token}`,
        },
        body: JSON.stringify({
          schemaType: schemaKind,
          payload: parsedJson,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setValidationResult({
          valid: false,
          message: data.error || 'Validation failed.',
          issues: Array.isArray(data.issues) ? data.issues : undefined,
        });
        return;
      }
      setValidationResult({
        valid: true,
        message: data.summary || 'Payload passed strict Zod validation.',
      });
      onAuditRefresh();
    } catch (err: unknown) {
      setValidationResult({
        valid: false,
        message: err instanceof Error ? err.message : 'Validation request failed.',
      });
    } finally {
      setValidating(false);
    }
  }

  const canExport = Boolean(session?.permissions.canExportData);
  const canUpload = Boolean(session?.permissions.canUploadTelemetry);

  return (
    <section
      aria-label="Structured Exports, RBAC Security Hardening, and Immutable Audit Logs"
      className="space-y-5"
    >
      {/* Top 2-Column Split: RBAC & Exports (Left) + Zod Telemetry Validator (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Left: RBAC Control + Structured GeoJSON/CSV Exports */}
        <div className="lg:col-span-6 liquid-glass rounded-xl overflow-hidden flex flex-col">
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
            <div className="flex items-center gap-2">
              <Shield className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                RBAC Access Control & Structured Data Exports
              </h2>
            </div>
            <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
              CSP + Rate-Limit Active
            </span>
          </div>

          <div className="p-4 space-y-4 flex-1">
            {/* RBAC Role Switcher */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  Operator Clearance Role
                </span>
                <span className="font-mono text-slate-600 dark:text-slate-400">
                  {session ? `${session.operatorName} · ${session.role}` : 'Authenticating...'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                {ROLES.map((item) => {
                  const active = session?.role === item.role;
                  return (
                    <button
                      key={item.role}
                      type="button"
                      disabled={roleSwitching}
                      onClick={() => handleRoleClick(item.role)}
                      aria-pressed={active}
                      className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                        active
                          ? 'bg-amber-500/15 border-amber-500/60 text-slate-900 dark:text-amber-200'
                          : 'liquid-glass-cell text-slate-700 dark:text-slate-300 hover:border-slate-400 dark:hover:border-slate-600'
                      }`}
                    >
                      <div className="text-xs font-semibold">{item.role}</div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                        {item.summary}
                      </div>
                    </button>
                  );
                })}
              </div>

              {session?.passcodeRequiredForCommander && session.role !== 'Commander' && (
                <div className="flex items-center gap-2">
                  <label htmlFor="commander-passcode-input" className="sr-only">
                    Commander elevation passcode
                  </label>
                  <input
                    id="commander-passcode-input"
                    type="password"
                    value={passcodeInput}
                    onChange={(e) => setPasscodeInput(e.target.value)}
                    placeholder="Enter Commander passcode before selecting Commander..."
                    className="flex-1 px-3 py-1.5 text-xs bg-white/80 dark:bg-[#0B0F17]/80 border border-slate-300 dark:border-slate-700 rounded-md text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}

              {roleStatus && (
                <div
                  role="status"
                  className={`p-2 rounded-md text-xs border ${
                    roleStatus.tone === 'ok'
                      ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                      : 'border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-200'
                  }`}
                >
                  {roleStatus.text}
                </div>
              )}
            </div>

            {/* Structured GeoJSON & CSV Export Controls */}
            <div className="space-y-2.5 border-t border-slate-200/80 dark:border-slate-800/80 pt-4">
              <div className="flex items-center justify-between text-xs">
                <h3 className="font-semibold text-slate-800 dark:text-slate-200">
                  One-Click Structured Telemetry Export
                </h3>
                <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                  {targets.length} Detections · Point + Polygon
                </span>
              </div>

              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                Generates RFC 7946 GeoJSON (<code className="font-mono">FeatureCollection</code>) and
                10-column CSV (<code className="font-mono">Detection_ID</code>,{' '}
                <code className="font-mono">Bounding_Box_Pixels</code>,{' '}
                <code className="font-mono">Positional_Error_m</code>,{' '}
                <code className="font-mono">ISO_Timestamp</code>).
              </p>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleStructuredExport('geojson')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    canExport
                      ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                      : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {canExport ? (
                    <FileCode2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Export GeoJSON
                </button>

                <button
                  type="button"
                  onClick={() => handleStructuredExport('csv')}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                    canExport
                      ? 'bg-white/80 dark:bg-slate-900/80 border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 hover:border-amber-500/60'
                      : 'bg-slate-200 dark:bg-slate-800 border-transparent text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {canExport ? (
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  Export CSV
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setPreviewFormat((prev) =>
                      prev === 'none' ? 'csv' : prev === 'csv' ? 'geojson' : 'none'
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:text-slate-950 dark:hover:text-white transition-colors whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {previewFormat === 'none'
                    ? 'Inspect Schema'
                    : previewFormat === 'csv'
                      ? 'Preview GeoJSON'
                      : 'Hide Preview'}
                </button>
              </div>

              {exportStatus && (
                <div
                  role="status"
                  className={`p-2.5 rounded-md text-xs border ${
                    exportStatus.tone === 'ok'
                      ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                      : 'border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-200'
                  }`}
                >
                  {exportStatus.text}
                </div>
              )}

              {previewFormat !== 'none' && (
                <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-44 border border-slate-700">
                  {previewFormat === 'csv' ? csvString : geoJsonString}
                </pre>
              )}
            </div>
          </div>
        </div>

        {/* Right: Strict Zod Telemetry & GeoJSON Upload Validator */}
        <div className="lg:col-span-6 liquid-glass rounded-xl overflow-hidden flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
            <div className="flex items-center gap-2">
              <Upload className="w-4 h-4 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Strict Zod Telemetry & GeoJSON Validator
              </h2>
            </div>

            <div
              role="group"
              aria-label="Validation schema type"
              className="flex items-center gap-1 p-0.5 bg-slate-200/70 dark:bg-[#0B0F17]/80 border border-slate-300/70 dark:border-slate-800 rounded-md"
            >
              {(
                [
                  { id: 'uav-telemetry', label: 'UAV JSON' },
                  { id: 'video-metadata', label: 'Video Meta' },
                  { id: 'geojson-layer', label: 'GeoJSON' },
                ] as { id: SchemaKind; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setSchemaKind(tab.id);
                    setJsonInput(VALID_SAMPLES[tab.id]);
                    setValidationResult(null);
                  }}
                  aria-pressed={schemaKind === tab.id}
                  className={`px-2 py-1 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                    schemaKind === tab.id
                      ? 'bg-white dark:bg-amber-500/20 text-slate-900 dark:text-amber-300 shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="p-4 space-y-3 flex-1 flex flex-col">
            <div className="flex items-center justify-between gap-2 text-xs">
              <label
                htmlFor="zod-payload-textarea"
                className="font-medium text-slate-700 dark:text-slate-300"
              >
                Payload JSON (Validated Server-Side via Zod)
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setJsonInput(VALID_SAMPLES[schemaKind]);
                    setValidationResult(null);
                  }}
                  className="text-[11px] text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                >
                  Load Valid
                </button>
                <span aria-hidden="true" className="text-slate-400">
                  ·
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setSchemaKind('uav-telemetry');
                    setJsonInput(INVALID_SAMPLE);
                    setValidationResult(null);
                  }}
                  className="text-[11px] text-red-600 dark:text-red-400 hover:underline cursor-pointer"
                >
                  Test Invalid
                </button>
              </div>
            </div>

            <textarea
              id="zod-payload-textarea"
              value={jsonInput}
              onChange={(e) => setJsonInput(e.target.value)}
              rows={7}
              spellCheck={false}
              className="w-full flex-1 px-3 py-2 text-xs font-mono bg-white/85 dark:bg-[#0B0F17]/85 border border-slate-300 dark:border-slate-700 rounded-lg text-slate-900 dark:text-slate-100 focus:outline-none focus:border-amber-500"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                CSP Whitelist: unpkg.com · api.windy.com · *.windy.com
              </span>
              <button
                type="button"
                onClick={handleValidatePayload}
                disabled={validating}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  canUpload
                    ? 'bg-slate-900 dark:bg-amber-500 text-white dark:text-slate-950 hover:bg-slate-800 dark:hover:bg-amber-400'
                    : 'bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                {canUpload ? (
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                ) : (
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                {validating ? 'Validating...' : 'Validate & Ingest'}
              </button>
            </div>

            {validationResult && (
              <div
                role="status"
                className={`p-2.5 rounded-lg border text-xs space-y-1 ${
                  validationResult.valid
                    ? 'border-emerald-500/40 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
                    : 'border-red-500/40 bg-red-50 dark:bg-red-950/30 text-red-700 dark:text-red-200'
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {validationResult.valid ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )}
                  <span>{validationResult.message}</span>
                </div>
                {validationResult.issues && validationResult.issues.length > 0 && (
                  <ul className="pl-5 list-disc font-mono text-[11px] space-y-0.5">
                    {validationResult.issues.slice(0, 4).map((iss, idx) => (
                      <li key={idx}>
                        {iss.path}: {iss.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Full-Width Tamper-Evident Immutable Audit Log */}
      <div className="liquid-glass rounded-xl overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/40 dark:bg-slate-900/45">
          <div>
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Immutable Tamper-Evident Audit Log (SHA-256 Hash Chain)
            </h2>
            <p className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-0.5">
              Records every AI dispatch approval, AI Weather alert, telemetry ingest, and GeoJSON/CSV export
            </p>
          </div>
          <div className="font-mono text-xs font-semibold tabular-nums">
            {auditChainValid ? (
              <span className="text-emerald-600 dark:text-emerald-400">
                ● Chain Verified ({auditLogs.length} entries)
              </span>
            ) : (
              <span className="text-red-600 dark:text-red-400">✖ Chain Integrity Alert</span>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200/80 dark:border-slate-800/80 bg-slate-100/60 dark:bg-slate-900/60 text-slate-600 dark:text-slate-400 font-mono text-[11px]">
                <th className="py-2.5 px-4 font-medium">Audit ID</th>
                <th className="py-2.5 px-4 font-medium">UTC Timestamp</th>
                <th className="py-2.5 px-4 font-medium">Operator Role</th>
                <th className="py-2.5 px-4 font-medium">Category</th>
                <th className="py-2.5 px-4 font-medium">Action & Details</th>
                <th className="py-2.5 px-4 font-medium">SHA-256 Digest</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-slate-800/70">
              {auditLogs.slice(0, 12).map((entry) => (
                <tr
                  key={entry.id}
                  className="hover:bg-white/50 dark:hover:bg-slate-800/35 transition-colors"
                >
                  <td className="py-2.5 px-4 font-mono tabular-nums font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {entry.id}
                  </td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    {entry.timestampIso.replace('T', ' ').slice(0, 19)}Z
                  </td>
                  <td className="py-2.5 px-4 whitespace-nowrap text-slate-800 dark:text-slate-200">
                    {entry.operatorRole} ·{' '}
                    <span className="text-slate-500 dark:text-slate-400">{entry.operatorName}</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] whitespace-nowrap text-amber-700 dark:text-amber-300">
                    {entry.category}
                  </td>
                  <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 max-w-md">
                    <div className="font-medium text-slate-900 dark:text-slate-100">
                      {entry.action}
                    </div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {entry.details}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 dark:text-slate-400 whitespace-nowrap">
                    {entry.entryHash.slice(0, 14)}…
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
