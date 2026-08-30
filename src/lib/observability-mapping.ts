import { ApiObservabilityRpcMetric, ApiObservabilityRouteMetric, ApiObservabilitySnapshot, DeepHealthResponse, HealthStatus, ObservabilityDashboardData, ObservabilityEvent, ObservabilityRoutePerformance, ObservabilityService } from '@/types/observability';

function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function toCount(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0; }
function toDuration(value: unknown) { const parsed = Number(value); return Number.isFinite(parsed) && parsed >= 0 ? parsed : null; }
function routeRequestCount(metric: ApiObservabilityRouteMetric) { return metric.successCount + metric.businessRejectCount + metric.retryableConflictCount + metric.serverErrorCount; }
function routeStatus(metric: ApiObservabilityRouteMetric): HealthStatus { if (metric.serverErrorCount > 0) return metric.serverErrorCount >= 5 ? 'unhealthy' : 'warning'; return metric.retryableConflictCount > 0 || metric.businessRejectCount > 0 ? 'degraded' : 'healthy'; }
function rpcStatus(metric: ApiObservabilityRpcMetric): HealthStatus { return metric.errorCount >= 5 ? 'unhealthy' : metric.errorCount > 0 ? 'warning' : 'healthy'; }

function normaliseRouteMetric(value: unknown): ApiObservabilityRouteMetric {
  const metric = isRecord(value) ? value : {}; const latency = isRecord(metric.latencyMs) ? metric.latencyMs : {};
  return { successCount: toCount(metric.successCount), businessRejectCount: toCount(metric.businessRejectCount), retryableConflictCount: toCount(metric.retryableConflictCount), serverErrorCount: toCount(metric.serverErrorCount), lastErrorAt: toDuration(metric.lastErrorAt), lastErrorReason: typeof metric.lastErrorReason === 'string' ? metric.lastErrorReason : null, latencyMs: { avg: toDuration(latency.avg), p95Approx: toDuration(latency.p95Approx), max: toDuration(latency.max) }, errorEvents: Array.isArray(metric.errorEvents) ? metric.errorEvents.filter(isRecord).map((event) => ({ at: toDuration(event.at), reason: typeof event.reason === 'string' ? event.reason : null })) : [] };
}
function normaliseRpcMetric(value: unknown): ApiObservabilityRpcMetric {
  const metric = isRecord(value) ? value : {}; const latency = isRecord(metric.latencyMs) ? metric.latencyMs : {};
  return { successCount: toCount(metric.successCount), errorCount: toCount(metric.errorCount), lastErrorAt: toDuration(metric.lastErrorAt), lastErrorCode: typeof metric.lastErrorCode === 'string' ? metric.lastErrorCode : null, latencyMs: { avg: toDuration(latency.avg), p95Approx: toDuration(latency.p95Approx), max: toDuration(latency.max) }, errorEvents: Array.isArray(metric.errorEvents) ? metric.errorEvents.filter(isRecord).map((event) => ({ at: toDuration(event.at), errorCode: typeof event.errorCode === 'string' ? event.errorCode : null })) : [] };
}

export function extractApiObservabilitySnapshot(payload: unknown): ApiObservabilitySnapshot | null {
  if (!isRecord(payload)) return null;
  const candidate = isRecord(payload.writes) ? payload : isRecord(payload.apiHealth) ? payload.apiHealth : isRecord(payload.apiObservability) ? payload.apiObservability : isRecord(payload.observability) ? payload.observability : isRecord(payload.data) ? payload.data : null;
  if (!candidate || !isRecord(candidate.writes) || !isRecord(candidate.writes.routes) || !isRecord(candidate.writes.rpc)) return null;
  return { recentWindowMs: toCount(candidate.recentWindowMs), writes: { routes: Object.fromEntries(Object.entries(candidate.writes.routes).map(([key, value]) => [key, normaliseRouteMetric(value)])), rpc: Object.fromEntries(Object.entries(candidate.writes.rpc).map(([key, value]) => [key, normaliseRpcMetric(value)])) } };
}

export function mapDeepHealthResponse(payload: DeepHealthResponse): ObservabilityDashboardData | null {
  const snapshot = extractApiObservabilitySnapshot(payload); if (!snapshot) return null;
  const services: ObservabilityService[] = []; const routePerformance: ObservabilityRoutePerformance[] = []; const recentEvents: ObservabilityEvent[] = [];
  let successCount = 0, businessRejectCount = 0, retryableConflictCount = 0, serverErrorCount = 0;
  for (const [route, metric] of Object.entries(snapshot.writes.routes)) {
    const requestCount = routeRequestCount(metric); const status = routeStatus(metric);
    successCount += metric.successCount; businessRejectCount += metric.businessRejectCount; retryableConflictCount += metric.retryableConflictCount; serverErrorCount += metric.serverErrorCount;
    services.push({ id: `route:${route}`, name: route, kind: 'Route', status, requestCount, errorCount: metric.serverErrorCount, averageLatencyMs: metric.latencyMs.avg, p95LatencyMs: metric.latencyMs.p95Approx, lastErrorAt: metric.lastErrorAt, lastErrorMessage: metric.lastErrorReason });
    routePerformance.push({ route, requestCount, successCount: metric.successCount, businessRejectCount: metric.businessRejectCount, retryableConflictCount: metric.retryableConflictCount, serverErrorCount: metric.serverErrorCount, errorRatePercent: requestCount ? (metric.serverErrorCount / requestCount) * 100 : null, averageLatencyMs: metric.latencyMs.avg, p95LatencyMs: metric.latencyMs.p95Approx, maxLatencyMs: metric.latencyMs.max, lastErrorAt: metric.lastErrorAt, lastErrorReason: metric.lastErrorReason, status });
    recentEvents.push(...metric.errorEvents.map((event, index) => ({ id: `route:${route}:${event.at ?? 'unknown'}:${index}`, occurredAt: event.at, source: route, kind: 'Route' as const, reason: event.reason, errorCode: null, status: status === 'unhealthy' ? 'unhealthy' as const : 'warning' as const })));
  }
  for (const [name, metric] of Object.entries(snapshot.writes.rpc)) {
    const requestCount = metric.successCount + metric.errorCount; successCount += metric.successCount; serverErrorCount += metric.errorCount;
    services.push({ id: `rpc:${name}`, name, kind: 'RPC', status: rpcStatus(metric), requestCount, errorCount: metric.errorCount, averageLatencyMs: metric.latencyMs.avg, p95LatencyMs: metric.latencyMs.p95Approx, lastErrorAt: metric.lastErrorAt, lastErrorMessage: metric.lastErrorCode });
    recentEvents.push(...metric.errorEvents.map((event, index) => ({ id: `rpc:${name}:${event.at ?? 'unknown'}:${index}`, occurredAt: event.at, source: name, kind: 'RPC' as const, reason: null, errorCode: event.errorCode, status: rpcStatus(metric) === 'unhealthy' ? 'unhealthy' as const : 'warning' as const })));
  }
  const totalRequestCount = successCount + businessRejectCount + retryableConflictCount + serverErrorCount;
  const overallStatus: HealthStatus = serverErrorCount >= 5 ? 'unhealthy' : serverErrorCount ? 'warning' : retryableConflictCount || businessRejectCount ? 'degraded' : 'healthy';
  return { recentWindowMs: snapshot.recentWindowMs, totalRequestCount, successCount, businessRejectCount, retryableConflictCount, serverErrorCount, overallStatus, services, routePerformance: routePerformance.sort((a, b) => b.requestCount - a.requestCount), recentEvents: recentEvents.sort((a, b) => (b.occurredAt ?? 0) - (a.occurredAt ?? 0)) };
}
