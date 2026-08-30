export type HealthStatus = 'healthy' | 'operational' | 'warning' | 'degraded' | 'unhealthy' | 'unknown';

export interface ApiObservabilityLatency { avg: number | null; p95Approx: number | null; max: number | null; }
export interface ApiObservabilityRouteErrorEvent { at: number | null; reason: string | null; }
export interface ApiObservabilityRpcErrorEvent { at: number | null; errorCode: string | null; }
export interface ApiObservabilityRouteMetric {
  successCount: number; businessRejectCount: number; retryableConflictCount: number; serverErrorCount: number;
  lastErrorAt: number | null; lastErrorReason: string | null; latencyMs: ApiObservabilityLatency; errorEvents: ApiObservabilityRouteErrorEvent[];
}
export interface ApiObservabilityRpcMetric {
  successCount: number; errorCount: number; lastErrorAt: number | null; lastErrorCode: string | null;
  latencyMs: ApiObservabilityLatency; errorEvents: ApiObservabilityRpcErrorEvent[];
}
/** Exact snapshot produced by apiObservability.getSnapshot() in the backend. */
export interface ApiObservabilitySnapshot { recentWindowMs: number; writes: { routes: Record<string, ApiObservabilityRouteMetric>; rpc: Record<string, ApiObservabilityRpcMetric>; }; }
/** The deep-health endpoint may return the snapshot directly or wrap it under one of these keys. */
export type DeepHealthResponse = ApiObservabilitySnapshot | { apiHealth: ApiObservabilitySnapshot } | { apiObservability: ApiObservabilitySnapshot } | { observability: ApiObservabilitySnapshot } | { data: ApiObservabilitySnapshot };

export interface ObservabilityService { id: string; name: string; kind: 'Route' | 'RPC'; status: HealthStatus; requestCount: number; errorCount: number; averageLatencyMs: number | null; p95LatencyMs: number | null; lastErrorAt: number | null; lastErrorMessage: string | null; }
export interface ObservabilityRoutePerformance { route: string; requestCount: number; successCount: number; businessRejectCount: number; retryableConflictCount: number; serverErrorCount: number; errorRatePercent: number | null; averageLatencyMs: number | null; p95LatencyMs: number | null; maxLatencyMs: number | null; lastErrorAt: number | null; lastErrorReason: string | null; status: HealthStatus; }
export interface ObservabilityEvent { id: string; occurredAt: number | null; source: string; kind: 'Route' | 'RPC'; reason: string | null; errorCode: string | null; status: HealthStatus; }
export interface ObservabilityDashboardData {
  recentWindowMs: number; totalRequestCount: number; successCount: number; businessRejectCount: number; retryableConflictCount: number; serverErrorCount: number; overallStatus: HealthStatus;
  services: ObservabilityService[]; routePerformance: ObservabilityRoutePerformance[]; recentEvents: ObservabilityEvent[];
}
