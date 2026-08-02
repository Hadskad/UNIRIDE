export type HealthStatus =
  | 'healthy'
  | 'operational'
  | 'warning'
  | 'degraded'
  | 'unhealthy'
  | 'unknown';

export interface DeepHealthSummary {
  status: HealthStatus;
  statusMessage: string;
  apiRequestCount: number;
  apiRequestChangePercent: number | null;
  activeAlertCount: number;
  alertsRequiringAttention: number;
  uptimePercent: number;
  uptimePeriodLabel: string;
}

export interface DeepHealthService {
  id: string;
  name: string;
  status: HealthStatus;
  uptimePercent: number | null;
  averageResponseMs: number | null;
  message: string | null;
}

export interface DeepHealthTrafficPoint {
  timestamp: string;
  requestCount: number;
}

export interface DeepHealthApiEndpoint {
  method: string;
  path: string;
  requestCount: number;
  averageLatencyMs: number | null;
  errorRatePercent: number | null;
  status: HealthStatus;
}

export interface DeepHealthMetric {
  value: number | null;
  changePercent: number | null;
}

export interface DeepHealthKeyMetrics {
  p95LatencyMs: DeepHealthMetric;
  errorRatePercent: DeepHealthMetric;
  queueDepth: DeepHealthMetric;
  databaseConnectionsPercent: DeepHealthMetric;
}

export interface DeepHealthInfrastructureResource {
  id: string;
  name: string;
  type: 'database' | 'queue' | 'cache' | 'storage' | 'service' | string;
  status: HealthStatus;
  detail: string | null;
}

export interface DeepHealthEvent {
  id: string;
  occurredAt: string;
  source: string;
  message: string;
  status: HealthStatus;
}

/** Full response returned by GET /health/deep. */
export interface DeepHealthResponse {
  checkedAt: string;
  summary: DeepHealthSummary;
  services: DeepHealthService[];
  traffic: DeepHealthTrafficPoint[];
  apiPerformance: DeepHealthApiEndpoint[];
  keyMetrics: DeepHealthKeyMetrics;
  infrastructure: DeepHealthInfrastructureResource[];
  recentEvents: DeepHealthEvent[];
}
