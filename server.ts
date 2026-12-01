import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import { z } from 'zod';
import {
  getRolePermissions,
  telemetryIngestPayloadSchema,
} from './src/utils/exportsAndValidation.ts';
import type { AuditCategory, AuditLogEntry, OperatorRole } from './src/types/mission.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// Ephemeral server-side HMAC signing key (or env override)
const SESSION_SIGNING_SECRET =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

const SESSION_TTL_MS = 1000 * 60 * 60 * 4; // 4 hours

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getEffectiveHost(req: Request): string {
  const forwardedHost = req.headers['x-forwarded-host'];
  if (typeof forwardedHost === 'string' && forwardedHost.trim()) {
    return forwardedHost.split(',')[0].trim().toLowerCase();
  }
  return (req.headers.host || '').trim().toLowerCase();
}

function isOriginTrusted(req: Request): boolean {
  const effectiveHost = getEffectiveHost(req);
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : '';
  const refererHeader = typeof req.headers.referer === 'string' ? req.headers.referer : '';
  const appUrl = process.env.APP_URL?.trim();

  const allowedHosts = new Set<string>();
  if (effectiveHost) allowedHosts.add(effectiveHost);
  if (appUrl && appUrl !== 'MY_APP_URL') {
    try {
      allowedHosts.add(new URL(appUrl).host.toLowerCase());
    } catch {
      // Ignore malformed APP_URL
    }
  }

  const checkHeaderUrl = (rawUrl: string): boolean => {
    try {
      const parsed = new URL(rawUrl);
      const host = parsed.host.toLowerCase();
      if (allowedHosts.has(host)) return true;
      if (
        host.endsWith('.ai.studio') ||
        host.endsWith('.googleusercontent.com') ||
        host.endsWith('.run.app') ||
        host.endsWith('.google.com')
      ) {
        return true;
      }
      if (host.startsWith('localhost:') || host === 'localhost' || host.startsWith('127.0.0.1:')) {
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  if (originHeader) return checkHeaderUrl(originHeader);
  if (refererHeader) return checkHeaderUrl(refererHeader);
  return req.headers['x-requested-with'] === 'XMLHttpRequest';
}

interface VerifiedSessionPayload {
  host: string;
  role: OperatorRole;
  operatorName: string;
  expiresAt: number;
}

function issueSessionToken(
  host: string,
  role: OperatorRole,
  operatorName: string
): { token: string; role: OperatorRole; operatorName: string; expiresAt: number } {
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const nonce = crypto.randomBytes(12).toString('hex');
  const cleanName = operatorName.trim().slice(0, 48) || `OP-${role.toUpperCase()}`;
  const payloadObj = { host, role, operatorName: cleanName, expiresAt, nonce };
  const encodedPayload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('hex');
  return {
    token: `${encodedPayload}.${sig}`,
    role,
    operatorName: cleanName,
    expiresAt,
  };
}

function verifySessionToken(token: string, currentHost: string): VerifiedSessionPayload | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encodedPayload, providedSig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SIGNING_SECRET)
    .update(encodedPayload)
    .digest('hex');

  const sigBuf = Buffer.from(providedSig, 'hex');
  const expectedBuf = Buffer.from(expectedSig, 'hex');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')) as {
      host?: string;
      role?: OperatorRole;
      operatorName?: string;
      expiresAt?: number;
    };
    if (!parsed.expiresAt || Date.now() > parsed.expiresAt) return null;
    if (parsed.host && currentHost && parsed.host !== currentHost) return null;
    if (
      parsed.role !== 'Commander' &&
      parsed.role !== 'Field Responder' &&
      parsed.role !== 'Analyst'
    ) {
      return null;
    }
    return {
      host: parsed.host || currentHost,
      role: parsed.role,
      operatorName: parsed.operatorName || 'Operator',
      expiresAt: parsed.expiresAt,
    };
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim() || null;
}

function getAuthenticatedSession(req: Request): VerifiedSessionPayload | null {
  const token = extractBearerToken(req);
  if (!token) return null;
  return verifySessionToken(token, getEffectiveHost(req));
}

// --- Tamper-Evident SHA-256 Hash-Chained Immutable Audit Log ---
const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
const auditLogs: AuditLogEntry[] = [];

function computeAuditHash(
  seq: number,
  timestampIso: string,
  operatorRole: OperatorRole,
  operatorName: string,
  category: AuditCategory,
  action: string,
  details: string,
  prevHash: string
): string {
  return crypto
    .createHash('sha256')
    .update(
      `${seq}|${timestampIso}|${operatorRole}|${operatorName}|${category}|${action}|${details}|${prevHash}`
    )
    .digest('hex');
}

function appendAuditEntry(
  operatorRole: OperatorRole,
  operatorName: string,
  category: AuditCategory,
  action: string,
  details: string
): AuditLogEntry {
  const seq = auditLogs.length + 1;
  const prevHash = auditLogs.length > 0 ? auditLogs[auditLogs.length - 1].entryHash : GENESIS_HASH;
  const timestampIso = new Date().toISOString();
  const entryHash = computeAuditHash(
    seq,
    timestampIso,
    operatorRole,
    operatorName,
    category,
    action,
    details,
    prevHash
  );
  const entry: AuditLogEntry = {
    seq,
    id: `AUD-${String(seq).padStart(4, '0')}`,
    timestampIso,
    operatorRole,
    operatorName,
    category,
    action,
    details,
    prevHash,
    entryHash,
  };
  auditLogs.push(entry);
  return entry;
}

function verifyAuditChain(): boolean {
  let prev = GENESIS_HASH;
  for (const entry of auditLogs) {
    if (entry.prevHash !== prev) return false;
    const expected = computeAuditHash(
      entry.seq,
      entry.timestampIso,
      entry.operatorRole,
      entry.operatorName,
      entry.category,
      entry.action,
      entry.details,
      entry.prevHash
    );
    if (entry.entryHash !== expected) return false;
    prev = entry.entryHash;
  }
  return true;
}

// Seed initial scenario audit trail on boot
appendAuditEntry(
  'Commander',
  'ISRO-NDRF Ops Desk',
  'WEATHER_ALERT',
  'Initial Adyar Estuary Met Synthesis Logged',
  'Rainfall 42.5 mm/hr, wind gusts 31 kts, Adyar stage 4.82 m (+0.32 m over danger). 35-min rotary-UAV ceiling window flagged.'
);
appendAuditEntry(
  'Commander',
  'ISRO-NDRF Ops Desk',
  'DISPATCH_DECISION',
  '4-Agent Baseline Action Plan Queued',
  'Ranked 3 tactical plans (DSP-401 T-01 Critical, DSP-402 T-05 Critical, DSP-403 T-02 Severe) awaiting Commander approval.'
);

// --- Sliding-Window Rate Limiter for AI Endpoints ---
interface RateBucket {
  timestamps: number[];
}

function createRateLimiter(options: { windowMs: number; maxRequests: number; label: string }) {
  const buckets = new Map<string, RateBucket>();

  return (req: Request, res: Response, next: NextFunction) => {
    const key = `${options.label}:${req.ip || 'local'}`;
    const now = Date.now();
    const bucket = buckets.get(key) || { timestamps: [] };
    bucket.timestamps = bucket.timestamps.filter((ts) => now - ts < options.windowMs);

    const remaining = Math.max(0, options.maxRequests - bucket.timestamps.length);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (bucket.timestamps.length >= options.maxRequests) {
      const oldest = bucket.timestamps[0];
      const retryAfterSec = Math.max(1, Math.ceil((options.windowMs - (now - oldest)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Rate limit exceeded on ${options.label}. Please retry in ${retryAfterSec}s.`,
        retryAfterSec,
      });
      return;
    }

    bucket.timestamps.push(now);
    buckets.set(key, bucket);
    next();
  };
}

const aiWeatherLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 20,
  label: '/api/ai-weather',
});

const agentsAnalyzeLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 12,
  label: '/api/agents/analyze',
});

const assistantChatLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 25,
  label: '/api/assistant/chat',
});

// Request validation schemas
const roleAuthSchema = z.object({
  role: z.enum(['Commander', 'Field Responder', 'Analyst']).default('Commander'),
  operatorName: z.string().trim().min(2).max(48).optional(),
  passcode: z.string().max(128).optional(),
});

const dispatchApprovalSchema = z.object({
  orderId: z.string().trim().min(2).max(32),
  targetCode: z.string().trim().min(2).max(16),
  priority: z.string().trim().min(2).max(32),
  assignedUnit: z.string().trim().min(2).max(140),
  corridor: z.string().trim().min(2).max(180),
});

const exportAuthorizeSchema = z.object({
  format: z.enum(['geojson', 'csv']),
  recordCount: z.number().int().min(1).max(10000),
});

const assistantChatSchema = z.object({
  message: z.string().trim().min(1).max(800),
  history: z
    .array(
      z.object({
        sender: z.enum(['user', 'assistant']),
        text: z.string().max(1200),
      })
    )
    .max(10)
    .optional(),
  missionContext: z
    .object({
      activeTargetCode: z.string().max(24).optional(),
      activeTargetLabel: z.string().max(160).optional(),
      activeOverlay: z.string().max(32).optional(),
      operatorRole: z.string().max(32).optional(),
      rainfallRateMmHr: z.number().optional(),
      windGustKts: z.number().optional(),
      adyarRiverStageMeters: z.number().optional(),
    })
    .optional(),
});

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '128kb' }));

  // Enterprise Security Headers + Strict CSP Whitelisting unpkg.com & windy.com
  app.use((_req: Request, res: Response, next: NextFunction) => {
    const cspDirectives = [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://unpkg.com https://api.windy.com https://*.windy.com",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.windy.com https://*.windy.com",
      "font-src 'self' https://fonts.gstatic.com https://api.windy.com https://*.windy.com data:",
      "img-src 'self' data: blob: https://api.windy.com https://*.windy.com https://unpkg.com https://*.tile.openstreetmap.org",
      "connect-src 'self' ws: wss: https://api.windy.com https://*.windy.com https://unpkg.com",
      "worker-src 'self' blob:",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'self' https://aistudio.google.com https://*.google.com https://*.ai.studio https://*.googleusercontent.com https://*.run.app http://localhost:* https://localhost:*",
    ].join('; ');

    res.setHeader('Content-Security-Policy', cspDirectives);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(self)');
    next();
  });

  // 1. Issue ephemeral RBAC-scoped Bearer session token
  app.post('/api/session', (req: Request, res: Response) => {
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }
    const parsed = roleAuthSchema.safeParse(req.body || {});
    const role: OperatorRole = parsed.success ? parsed.data.role : 'Commander';
    const operatorName =
      (parsed.success && parsed.data.operatorName) ||
      (role === 'Commander'
        ? 'Cmdr. A. Raghavan'
        : role === 'Field Responder'
          ? 'NDRF Lead S. Karthik'
          : 'EO Analyst M. Nair');

    const envCommanderPass = process.env.COMMANDER_PASSCODE?.trim();
    const passcodeRequiredForCommander = Boolean(envCommanderPass && envCommanderPass.length > 0);

    // If COMMANDER_PASSCODE is configured in env and caller requests Commander, verify via timingSafeEqual
    if (role === 'Commander' && passcodeRequiredForCommander) {
      const provided = parsed.success ? parsed.data.passcode || '' : '';
      const a = crypto.createHash('sha256').update(provided).digest();
      const b = crypto.createHash('sha256').update(envCommanderPass!).digest();
      if (!crypto.timingSafeEqual(a, b)) {
        // Initial boot without passcode falls back cleanly to Analyst; explicit elevation returns 403
        if (req.body && typeof req.body.role === 'string') {
          res.status(403).json({
            error: 'Valid Commander passcode required to elevate to Commander role.',
            passcodeRequiredForCommander: true,
          });
          return;
        }
        const fallbackSession = issueSessionToken(
          getEffectiveHost(req),
          'Analyst',
          'EO Analyst M. Nair'
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          ...fallbackSession,
          permissions: getRolePermissions('Analyst'),
          passcodeRequiredForCommander: true,
        });
        return;
      }
    }

    const session = issueSessionToken(getEffectiveHost(req), role, operatorName);
    if (req.body && typeof req.body.role === 'string') {
      appendAuditEntry(
        role,
        session.operatorName,
        'AUTH_ROLE',
        `RBAC Session Activated (${role})`,
        `Operator ${session.operatorName} authenticated with ${role} privileges.`
      );
    }

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...session,
      permissions: getRolePermissions(role),
      passcodeRequiredForCommander,
    });
  });

  // 2. Session- and origin-validated Windy map configuration endpoint
  app.get('/api/map-config', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req) || req.headers['x-requested-with'] !== 'XMLHttpRequest') {
      res.status(403).json({ error: 'Origin validation failed for map configuration.' });
      return;
    }

    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Valid tactical session token required.' });
      return;
    }

    const rawWindyKey = process.env.WINDY_API_KEY?.trim() || '';
    const configured = rawWindyKey.length >= 16 && rawWindyKey !== 'MY_WINDY_API_KEY';
    const rawAppUrl = process.env.APP_URL?.trim();
    const appUrl = rawAppUrl && rawAppUrl !== 'MY_APP_URL' ? rawAppUrl : null;

    res.json({
      configured,
      windyKey: configured ? rawWindyKey : null,
      appUrl,
    });
  });

  // 3. Immutable Audit Logs + Security Posture Status
  app.get('/api/audit-logs', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Valid session required to inspect audit logs.' });
      return;
    }

    res.json({
      chainValid: verifyAuditChain(),
      entryCount: auditLogs.length,
      cspPolicyActive: true,
      rateLimits: {
        aiWeatherPerMin: 20,
        agentsAnalyzePerMin: 12,
        assistantChatPerMin: 25,
      },
      logs: [...auditLogs].reverse(),
    });
  });

  // 4. RBAC-Protected Dispatch Order Approval (Commander Only)
  app.post('/api/dispatch/approve', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const perms = getRolePermissions(session.role);
    if (!perms.canApproveDispatch) {
      appendAuditEntry(
        session.role,
        session.operatorName,
        'DISPATCH_DECISION',
        'Dispatch Approval Blocked (RBAC 403)',
        `${session.role} attempted to approve dispatch order without Commander clearance.`
      );
      res.status(403).json({
        error: `Access denied: ${session.role} role cannot approve emergency dispatch orders. Switch to Commander role.`,
      });
      return;
    }

    const parsed = dispatchApprovalSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid dispatch approval payload.',
        issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      });
      return;
    }

    const { orderId, targetCode, priority, assignedUnit, corridor } = parsed.data;
    const auditEntry = appendAuditEntry(
      session.role,
      session.operatorName,
      'DISPATCH_DECISION',
      `Approved ${orderId} (${targetCode} · ${priority})`,
      `Dispatched ${assignedUnit} along ${corridor}.`
    );

    res.json({
      approved: true,
      orderId,
      approvedBy: `${session.operatorName} (${session.role})`,
      approvedAtUtc: new Date().toISOString().slice(11, 19) + ' UTC',
      auditEntry,
    });
  });

  // 5. RBAC-Protected Structured Data Export Authorization (Commander & Field Responder)
  app.post('/api/exports/authorize', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const perms = getRolePermissions(session.role);
    if (!perms.canExportData) {
      appendAuditEntry(
        session.role,
        session.operatorName,
        'DATA_EXPORT',
        'Structured Data Export Blocked (RBAC 403)',
        `${session.role} attempted restricted GeoJSON/CSV export.`
      );
      res.status(403).json({
        error: `Access denied: ${session.role} role has read-only access. Elevate to Field Responder or Commander to export GeoJSON/CSV.`,
      });
      return;
    }

    const parsed = exportAuthorizeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid export authorization request.' });
      return;
    }

    const auditEntry = appendAuditEntry(
      session.role,
      session.operatorName,
      'DATA_EXPORT',
      `Exported ${parsed.data.format.toUpperCase()} Dataset (${parsed.data.recordCount} records)`,
      `Generated verified RFC-compliant ${parsed.data.format.toUpperCase()} mission telemetry file.`
    );

    res.json({ authorized: true, auditEntry });
  });

  // 6. Strict Zod Input Validation for Uploaded UAV Telemetry, Video Metadata & GeoJSON Layers
  app.post('/api/telemetry/validate', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }
    const session = getAuthenticatedSession(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const perms = getRolePermissions(session.role);
    if (!perms.canUploadTelemetry) {
      res.status(403).json({
        error: `Access denied: ${session.role} role cannot ingest external telemetry or GeoJSON layers.`,
      });
      return;
    }

    const parsed = telemetryIngestPayloadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        valid: false,
        error: 'Strict Zod schema validation failed.',
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join('.') || 'root',
          message: issue.message,
        })),
      });
      return;
    }

    let summary = '';
    if (parsed.data.schemaType === 'uav-telemetry') {
      summary = `Validated UAV telemetry (${parsed.data.payload.callsign}) with ${parsed.data.payload.frames.length} RTK frame(s).`;
    } else if (parsed.data.schemaType === 'video-metadata') {
      summary = `Validated video stream ${parsed.data.payload.filename} (${parsed.data.payload.codec}, ${parsed.data.payload.resolutionWidth}×${parsed.data.payload.resolutionHeight} @ ${parsed.data.payload.fps} fps).`;
    } else {
      summary = `Validated GeoJSON FeatureCollection with ${parsed.data.payload.features.length} spatial feature(s).`;
    }

    const auditEntry = appendAuditEntry(
      session.role,
      session.operatorName,
      'TELEMETRY_INGEST',
      `Zod Schema Verified: ${parsed.data.schemaType}`,
      summary
    );

    res.json({
      valid: true,
      schemaType: parsed.data.schemaType,
      summary,
      auditEntry,
    });
  });

  // 7. Rate-Limited Gemini-Powered AI Weather Endpoint
  app.post('/api/ai-weather', aiWeatherLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }

    const session = getAuthenticatedSession(req);
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured in server secrets. Configure it in AI Studio Settings → Secrets to run live Gemini AI Weather analysis.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const mode = body.mode === 'query' ? 'query' : 'brief';
    const lat = clampNumber(body.lat, -90, 90, 13.0067);
    const lon = clampNumber(body.lon, -180, 180, 80.2565);
    const locationName = clampString(body.locationName, 140, 'Adyar River Basin, Chennai');
    const activeOverlay = clampString(body.activeOverlay, 32, 'satellite');
    const query = clampString(body.query, 500, '');
    const telemetry = body.telemetry && typeof body.telemetry === 'object' ? body.telemetry : {};

    const telemetryContext = JSON.stringify({
      locationName,
      coordinates: { lat, lon },
      activeOverlay,
      cloudDensityPct: clampNumber(telemetry.cloudDensityPct, 0, 100, 86),
      rainfallRateMmHr: clampNumber(telemetry.rainfallRateMmHr, 0, 300, 42.5),
      windSustainedKts: clampNumber(telemetry.windSustainedKts, 0, 150, 21),
      windGustKts: clampNumber(telemetry.windGustKts, 0, 200, 31),
      windDirection: clampString(telemetry.windDirection, 40, 'ENE 065°'),
      stormTrack: clampString(telemetry.stormTrack, 120, 'WNW at 14 km/h'),
      visibilityKm: clampNumber(telemetry.visibilityKm, 0, 50, 2.8),
      tideSurgeMeters: clampNumber(telemetry.tideSurgeMeters, -5, 15, 1.35),
      adyarRiverStageMeters: clampNumber(telemetry.adyarRiverStageMeters, 0, 20, 4.82),
    });

    try {
      if (mode === 'query') {
        if (!query) {
          res.status(400).json({ error: 'Please enter a tactical weather question.' });
          return;
        }

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Active Disaster Telemetry:\n${telemetryContext}\n\nCommander Tactical Query:\n${query}`,
          config: {
            systemInstruction:
              'You are an ISRO/NDRF Meteorological & Aviation Intelligence Officer. Give a concise, precise, operationally actionable answer (3-4 sentences max) addressing drone/helicopter flight safety, wind shear, visibility, and flood escalation. Classify flight status as SAFE WINDOW, CAUTION, or HOLD OPERATIONS.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                answer: { type: Type.STRING },
                flightStatus: { type: Type.STRING },
              },
              required: ['answer', 'flightStatus'],
            },
          },
        });

        const parsed = JSON.parse((response.text || '{}').trim());
        const normalizedStatus =
          parsed.flightStatus === 'SAFE WINDOW' || parsed.flightStatus === 'HOLD OPERATIONS'
            ? parsed.flightStatus
            : 'CAUTION';

        appendAuditEntry(
          session?.role || 'Analyst',
          session?.operatorName || 'Mission Operator',
          'WEATHER_ALERT',
          `AI Weather Query (${normalizedStatus})`,
          `Query: "${query.slice(0, 90)}"`
        );

        res.json({
          question: query,
          answer: typeof parsed.answer === 'string' ? parsed.answer : 'Analysis returned empty.',
          flightStatus: normalizedStatus,
          timestampUtc: new Date().toISOString().slice(11, 19) + ' UTC',
        });
        return;
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Synthesize current satellite atmospheric conditions and produce 6-hour and 24-hour flood & UAV escalation risk forecasts for:\n${telemetryContext}`,
        config: {
          systemInstruction:
            'You are an ISRO Earth Observation & Coastal Hydro-Meteorology Intelligence system. Produce concise, empirical, telemetry-grounded forecasts for disaster rescue commanders.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: { type: Type.STRING },
              uavWindowAssessment: { type: Type.STRING },
              flightCeilingMeters: { type: Type.INTEGER },
              recommendedAltitudeBand: { type: Type.STRING },
              escalations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    horizon: { type: Type.STRING },
                    level: { type: Type.STRING },
                    floodProjection: { type: Type.STRING },
                    uavFlightHazard: { type: Type.STRING },
                    infrastructureImpact: { type: Type.STRING },
                  },
                  required: [
                    'horizon',
                    'level',
                    'floodProjection',
                    'uavFlightHazard',
                    'infrastructureImpact',
                  ],
                },
              },
            },
            required: [
              'summary',
              'uavWindowAssessment',
              'flightCeilingMeters',
              'recommendedAltitudeBand',
              'escalations',
            ],
          },
        },
      });

      const parsed = JSON.parse((response.text || '{}').trim());
      appendAuditEntry(
        session?.role || 'Analyst',
        session?.operatorName || 'Mission Operator',
        'WEATHER_ALERT',
        'Gemini AI Weather Synthesis Refreshed',
        `Updated 6h/24h flood & UAV escalation forecast (Ceiling ≤ ${parsed.flightCeilingMeters} m AGL).`
      );

      res.json({
        ...parsed,
        generatedBy: 'gemini',
        updatedAtUtc: new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gemini AI Weather request failed.';
      console.error('[/api/ai-weather] error:', msg);
      res.status(502).json({ error: `Live Gemini weather synthesis unavailable: ${msg}` });
    }
  });

  // 8. Rate-Limited 4-Agent Orchestration Console (SSE Streaming + Structured JSON)
  app.post('/api/agents/analyze', agentsAnalyzeLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }

    const session = getAuthenticatedSession(req);
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured in server secrets. Configure it in AI Studio Settings → Secrets to execute live 4-agent reasoning.',
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const targetCode = clampString(body.targetCode, 20, 'T-01');
    const targetLabel = clampString(body.targetLabel, 140, 'Stranded Civilians — Rooftop Cluster');
    const sector = clampString(body.sector, 140, 'Adyar River Basin');
    const estimatedPeople = clampNumber(body.estimatedPeople, 0, 10000, 34);
    const submergedVehicles = clampNumber(body.submergedVehicles, 0, 500, 9);
    const waterDepthMeters = clampNumber(body.waterDepthMeters, 0, 20, 2.1);
    const rmseMeters = clampNumber(body.rmseMeters, 0, 50, 1.58);
    const rainfallRateMmHr = clampNumber(body.rainfallRateMmHr, 0, 300, 42.5);
    const windGustKts = clampNumber(body.windGustKts, 0, 200, 31);
    const commanderNote = clampString(body.commanderNote, 300, '');

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Run the 4-Agent Orchestration pipeline for:
- Focus Target: ${targetCode} (${targetLabel}) in ${sector}
- Stranded Civilians: ${estimatedPeople} | Submerged Vehicles: ${submergedVehicles} | Water Depth: ${waterDepthMeters} m
- Georeferencing 3D RMSE: ${rmseMeters} m
- Live AI Weather: Rainfall ${rainfallRateMmHr} mm/hr, Wind Gusts ${windGustKts} kts, Onshore Squall in 35 min
- Nearby Hospitals: Fortis Malar Trauma (42 beds, 1.4 km E), VHS Multi-Specialty (78 beds)
- Accessible Green Corridors: Sardar Patel–OMR Elevated Spine, Guindy Ridge Relief Link
- Flooded/Blocked Red Corridors: Thiru Vi Ka Bridge (scoured), Kotturpuram Riverfront Arterial
- Commander Directive: ${commanderNote || 'Maximize lives saved within the 35-min low-wind UAV window'}`,
        config: {
          systemInstruction:
            'You are the AegisEO 4-Agent Disaster Orchestrator. Output structured JSON containing exactly 4 sequential agent steps in order: 1) vision-perception (Vision & Perception Agent: object counts, bounding boxes, anomaly classes), 2) damage-assessment (Damage Assessment Agent: Critical/Severe/Moderate severity scores, stranded civilians, submerged vehicles), 3) spatial-weather (Spatial & AI Weather Reasoning Agent: cross-reference hospitals, road accessibility, terrain elevation, live AI Weather), 4) response-logistics (Emergency Response & Logistics Agent: ranked Explainable Action Plan). Also output 3 ranked dispatch orders with deploymentZone, requiredResources, corridor, etaMinutes, and transparent justification.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              steps: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    agentId: {
                      type: Type.STRING,
                      description:
                        'One of: vision-perception, damage-assessment, spatial-weather, response-logistics',
                    },
                    agentName: { type: Type.STRING },
                    status: { type: Type.STRING, description: 'complete or warning' },
                    message: { type: Type.STRING },
                    metrics: { type: Type.STRING },
                  },
                  required: ['agentId', 'agentName', 'status', 'message', 'metrics'],
                },
              },
              orders: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    orderId: { type: Type.STRING },
                    rank: { type: Type.INTEGER },
                    targetCode: { type: Type.STRING },
                    priority: {
                      type: Type.STRING,
                      description: 'One of: P1 Critical, P2 Severe, P3 Moderate',
                    },
                    deploymentZone: { type: Type.STRING },
                    assignedUnit: { type: Type.STRING },
                    requiredResources: {
                      type: Type.ARRAY,
                      items: { type: Type.STRING },
                    },
                    corridor: { type: Type.STRING },
                    etaMinutes: { type: Type.INTEGER },
                    rationale: { type: Type.STRING },
                  },
                  required: [
                    'orderId',
                    'rank',
                    'targetCode',
                    'priority',
                    'deploymentZone',
                    'assignedUnit',
                    'requiredResources',
                    'corridor',
                    'etaMinutes',
                    'rationale',
                  ],
                },
              },
            },
            required: ['steps', 'orders'],
          },
        },
      });

      const parsed = JSON.parse((response.text || '{}').trim());
      const steps = Array.isArray(parsed.steps) ? parsed.steps : [];
      const orders = Array.isArray(parsed.orders) ? parsed.orders : [];

      for (let i = 0; i < steps.length; i++) {
        const s = steps[i];
        sendEvent('agent-step', {
          id: `live-${Date.now()}-${i}`,
          agentId: s.agentId,
          agentName: s.agentName,
          step: i + 1,
          status: s.status === 'warning' ? 'warning' : 'complete',
          message: s.message,
          metrics: s.metrics,
          timestampUtc: new Date().toISOString().slice(11, 19) + ' UTC',
        });
        await new Promise((r) => setTimeout(r, 220));
      }

      appendAuditEntry(
        session?.role || 'Analyst',
        session?.operatorName || 'Mission Operator',
        'DISPATCH_DECISION',
        `4-Agent Action Plan Generated (${targetCode})`,
        `Produced ${orders.length} ranked explainable dispatch orders via Gemini Flash.`
      );

      sendEvent('dispatch-orders', { orders });
      sendEvent('done', { completedAtUtc: new Date().toISOString().slice(11, 19) + ' UTC' });
      res.end();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : '4-Agent Gemini analysis failed.';
      console.error('[/api/agents/analyze] error:', msg);
      sendEvent('error', { error: `Live 4-agent synthesis error: ${msg}` });
      res.end();
    }
  });

  // 9. Floating Gemini Command Assistant Multi-Turn Chat Endpoint
  app.post('/api/assistant/chat', assistantChatLimiter, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isOriginTrusted(req)) {
      res.status(403).json({ error: 'Untrusted origin.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY is not configured in server secrets. Add it in AI Studio Settings → Secrets to chat with the Gemini Command Bot.',
      });
      return;
    }

    const parsed = assistantChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid chat message payload.' });
      return;
    }

    const { message, history = [], missionContext } = parsed.data;
    const contextBlock = JSON.stringify({
      scenario: 'Chennai — Adyar River Basin Coastal Flood (Operation Cauvery-Delta Shield)',
      activeTarget: missionContext?.activeTargetCode || 'T-01',
      activeTargetLabel: missionContext?.activeTargetLabel || 'Stranded Civilians — Rooftop Cluster',
      activeOverlay: missionContext?.activeOverlay || 'satellite',
      operatorRole: missionContext?.operatorRole || 'Commander',
      rainfallRateMmHr: missionContext?.rainfallRateMmHr ?? 42.5,
      windGustKts: missionContext?.windGustKts ?? 31,
      adyarRiverStageMeters: missionContext?.adyarRiverStageMeters ?? 4.82,
      accessibleRoutes: ['Sardar Patel — OMR Elevated Spine', 'Guindy Ridge — IIT Madras Relief Link'],
      blockedRoutes: ['Thiru Vi Ka Bridge (scoured)', 'Kotturpuram Riverfront Arterial (submerged 2.1m)'],
      hospitals: ['Fortis Malar Emergency Trauma (42 beds)', 'VHS Multi-Specialty Triage Hub (78 beds)'],
    });

    const transcript = history
      .slice(-6)
      .map((m) => `${m.sender === 'user' ? 'Operator' : 'Gemini Ops Bot'}: ${m.text}`)
      .join('\n');

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Live Mission Telemetry Context:\n${contextBlock}\n\n${
          transcript ? `Recent Conversation:\n${transcript}\n\n` : ''
        }Operator Message:\n${message}`,
        config: {
          systemInstruction:
            'You are AegisEO Gemini Ops Bot, an embedded tactical mission-control assistant for ISRO/NDRF coastal flood operations. Answer concisely (3-5 sentences max) with empirical telemetry, route recommendations, weather ceilings, or RBAC/export guidance. Be direct, calm, and clear.',
        },
      });

      res.json({
        reply: (response.text || 'Unable to generate response.').trim(),
        timestampUtc: new Date().toISOString().slice(11, 19) + ' UTC',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gemini chat request failed.';
      console.error('[/api/assistant/chat] error:', msg);
      res.status(502).json({ error: `Gemini Assistant unavailable: ${msg}` });
    }
  });

  // Frontend delivery: Vite middleware in development, built static files in production
  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distPath, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Production build not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AegisEO Mission Control server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start AegisEO server:', err);
  process.exit(1);
});
