export type WindyOverlay = 'satellite' | 'rain' | 'wind' | 'radar';

export type SensorLayer = 'optical' | 'sar' | 'hyperspectral';

export type WorkspaceSection =
  | 'overview'
  | 'earth-obs'
  | 'uav-georef'
  | 'agent-dispatch'
  | 'security-exports';

export type TargetSeverity = 'critical' | 'warning' | 'verified';

export type DamageSeverityLabel = 'Critical' | 'Severe' | 'Moderate';

export type OperatorRole = 'Commander' | 'Field Responder' | 'Analyst';

export interface RolePermissions {
  canApproveDispatch: boolean;
  canExportData: boolean;
  canUploadTelemetry: boolean;
  canRunAi: boolean;
}

export interface AuthSession {
  token: string;
  role: OperatorRole;
  operatorName: string;
  expiresAt: number;
  permissions: RolePermissions;
  passcodeRequiredForCommander?: boolean;
}

export interface GeoPoint {
  lat: number;
  lon: number;
  elevMeters: number;
}

export interface DetectionTarget {
  id: string;
  code: string;
  label: string;
  objectClass: string;
  sector: string;
  severity: TargetSeverity;
  damageSeverity: DamageSeverityLabel;
  statusLabel: string;
  estimatedPeople: number;
  submergedVehicles: number;
  waterDepthMeters: number;
  timestampSec: number;
  isoTimestamp: string;
  /** Bounding box on the UAV optical frame (percentage 0-100) */
  bbox: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  /** Map position on the satellite tactical canvas (percentage 0-100) */
  mapPos: {
    x: number;
    y: number;
  };
  /** Estimated UAV photogrammetry coordinate */
  estimatedCoord: GeoPoint;
  /** Verified ISRO Cartosat / DGPS ground-truth coordinate */
  groundTruthCoord: GeoPoint;
  /** WGS84 GeoJSON Polygon footprint ring [lon, lat][] */
  polygonRing: [number, number][];
  confidencePct: number;
  notes: string;
  recommendedAsset: string;
}

export interface UavTelemetryFrame {
  timestampSec: number;
  timecode: string;
  lat: number;
  lon: number;
  altitudeMeters: number;
  groundSpeedKts: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  gimbalPitchDeg: number;
  windHeadwindKts: number;
  rtkFixQuality: 'RTK-FIXED' | 'RTK-FLOAT';
  activeTargetId: string;
  telemetryNote: string;
}

export interface GisRoute {
  id: string;
  name: string;
  status: 'accessible' | 'blocked';
  clearanceNote: string;
  lengthKm: number;
  latLngs: [number, number][];
  svgPoints: [number, number][];
}

export interface GisFacility {
  id: string;
  name: string;
  kind: 'hospital' | 'shelter';
  capacityStatus: string;
  availableBedsOrSlots: number;
  lat: number;
  lon: number;
  mapPos: { x: number; y: number };
}

export interface PopulationHotspot {
  id: string;
  ward: string;
  estimatedAffected: number;
  riskTier: 'high' | 'elevated';
  lat: number;
  lon: number;
  radiusMeters: number;
  mapPos: { x: number; y: number; rPct: number };
}

export interface GisLayerToggles {
  accessibleRoutes: boolean;
  blockedRoutes: boolean;
  hospitals: boolean;
  shelters: boolean;
  populationHeatmap: boolean;
  detectionPins: boolean;
}

export interface WeatherTelemetry {
  locationName: string;
  lat: number;
  lon: number;
  observedAtUtc: string;
  cloudDensityPct: number;
  rainfallRateMmHr: number;
  windSustainedKts: number;
  windGustKts: number;
  windDirection: string;
  stormTrack: string;
  visibilityKm: number;
  barometricHpa: number;
  tideSurgeMeters: number;
  adyarRiverStageMeters: number;
  dangerStageMeters: number;
}

export interface EscalationWindow {
  horizon: '6-Hour Risk' | '24-Hour Risk';
  level: 'Critical' | 'High' | 'Moderate';
  floodProjection: string;
  uavFlightHazard: string;
  infrastructureImpact: string;
}

export interface AiWeatherBrief {
  summary: string;
  uavWindowAssessment: string;
  flightCeilingMeters: number;
  recommendedAltitudeBand: string;
  escalations: EscalationWindow[];
  generatedBy: 'seed' | 'gemini';
  updatedAtUtc: string;
}

export interface WeatherQueryAnswer {
  id: string;
  question: string;
  answer: string;
  flightStatus: 'SAFE WINDOW' | 'CAUTION' | 'HOLD OPERATIONS';
  timestampUtc: string;
}

export type AgentRoleId =
  | 'vision-perception'
  | 'damage-assessment'
  | 'spatial-weather'
  | 'response-logistics';

export interface AgentLogEntry {
  id: string;
  agentId: AgentRoleId;
  agentName: string;
  step: number;
  status: 'running' | 'complete' | 'warning';
  message: string;
  metrics?: string;
  timestampUtc: string;
}

export interface DispatchOrder {
  orderId: string;
  rank: number;
  targetCode: string;
  priority: 'P1 Critical' | 'P2 Severe' | 'P3 Moderate';
  deploymentZone: string;
  assignedUnit: string;
  requiredResources: string[];
  corridor: string;
  etaMinutes: number;
  rationale: string;
  approved?: boolean;
  approvedBy?: string;
  approvedAtUtc?: string;
}

export type AuditCategory =
  | 'DISPATCH_DECISION'
  | 'WEATHER_ALERT'
  | 'DATA_EXPORT'
  | 'TELEMETRY_INGEST'
  | 'AUTH_ROLE';

export interface AuditLogEntry {
  seq: number;
  id: string;
  timestampIso: string;
  operatorRole: OperatorRole;
  operatorName: string;
  category: AuditCategory;
  action: string;
  details: string;
  prevHash: string;
  entryHash: string;
}

export interface MapConfigResponse {
  configured: boolean;
  windyKey: string | null;
  appUrl: string | null;
}

export interface BotChatMessage {
  id: string;
  sender: 'user' | 'assistant';
  text: string;
  timestampUtc: string;
}
