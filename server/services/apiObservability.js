function toCount(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.trunc(parsed));
}

function toDurationMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.trunc(parsed));
}

function pushSample(samples, value, limit) {
  samples.push(value);
  if (samples.length > limit) {
    samples.shift();
  }
}

function pruneRecent(values, now, windowMs) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const threshold = now - windowMs;
  return values.filter((entry) => Number(entry?.at ?? 0) >= threshold);
}

function percentileApprox(samples, percentile) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const sorted = samples.slice().sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
  );
  return sorted[index];
}

function classifyHttpOutcome({ outcome, httpStatus }) {
  if (outcome) return outcome;
  if (httpStatus >= 500) return "server_error";
  if (httpStatus >= 400) return "business_reject";
  return "success";
}

function createApiObservability({
  recentWindowMs = 15 * 60_000,
  latencySampleLimit = 200,
} = {}) {
  const routeMetrics = new Map();
  const rpcMetrics = new Map();

  function getRouteMetric(route) {
    const key = (route ?? "unknown").toString();
    let metric = routeMetrics.get(key);
    if (!metric) {
      metric = {
        route: key,
        successCount: 0,
        businessRejectCount: 0,
        retryableConflictCount: 0,
        serverErrorCount: 0,
        lastErrorAt: null,
        lastErrorReason: null,
        latencySamples: [],
        latencyTotalMs: 0,
        latencyCount: 0,
        errorEvents: [],
      };
      routeMetrics.set(key, metric);
    }
    return metric;
  }

  function getRpcMetric(name) {
    const key = (name ?? "unknown").toString();
    let metric = rpcMetrics.get(key);
    if (!metric) {
      metric = {
        name: key,
        successCount: 0,
        errorCount: 0,
        lastErrorAt: null,
        lastErrorCode: null,
        latencySamples: [],
        latencyTotalMs: 0,
        latencyCount: 0,
        errorEvents: [],
      };
      rpcMetrics.set(key, metric);
    }
    return metric;
  }

  function recordRouteResult({
    route,
    outcome,
    httpStatus,
    durationMs,
    reason = null,
    recordedAt = Date.now(),
  } = {}) {
    const metric = getRouteMetric(route);
    const normalizedOutcome = classifyHttpOutcome({ outcome, httpStatus });
    const safeDurationMs = toDurationMs(durationMs);

    switch (normalizedOutcome) {
      case "success":
        metric.successCount += 1;
        break;
      case "retryable_conflict":
        metric.retryableConflictCount += 1;
        break;
      case "server_error":
        metric.serverErrorCount += 1;
        metric.lastErrorAt = recordedAt;
        metric.lastErrorReason = reason ?? null;
        metric.errorEvents.push({
          at: recordedAt,
          reason: reason ?? null,
        });
        break;
      default:
        metric.businessRejectCount += 1;
        break;
    }

    metric.latencyTotalMs += safeDurationMs;
    metric.latencyCount += 1;
    pushSample(metric.latencySamples, safeDurationMs, latencySampleLimit);
    metric.errorEvents = pruneRecent(metric.errorEvents, recordedAt, recentWindowMs);
  }

  function recordRpcResult({
    rpcName,
    ok,
    durationMs,
    errorCode = null,
    recordedAt = Date.now(),
  } = {}) {
    const metric = getRpcMetric(rpcName);
    const safeDurationMs = toDurationMs(durationMs);

    if (ok) {
      metric.successCount += 1;
    } else {
      metric.errorCount += 1;
      metric.lastErrorAt = recordedAt;
      metric.lastErrorCode = errorCode ?? null;
      metric.errorEvents.push({
        at: recordedAt,
        errorCode: errorCode ?? null,
      });
    }

    metric.latencyTotalMs += safeDurationMs;
    metric.latencyCount += 1;
    pushSample(metric.latencySamples, safeDurationMs, latencySampleLimit);
    metric.errorEvents = pruneRecent(metric.errorEvents, recordedAt, recentWindowMs);
  }

  function summarizeLatency(metric) {
    const latencyCount = toCount(metric?.latencyCount);
    return {
      avg:
        latencyCount > 0
          ? Math.round((Number(metric.latencyTotalMs ?? 0) / latencyCount) * 100) / 100
          : null,
      p95Approx: percentileApprox(metric?.latencySamples ?? [], 95),
      max:
        Array.isArray(metric?.latencySamples) && metric.latencySamples.length > 0
          ? Math.max(...metric.latencySamples)
          : null,
    };
  }

  function buildApiWritesCheck(snapshot, now = Date.now()) {
    const routes = snapshot?.writes?.routes ?? {};
    let recentServerErrors = 0;

    for (const routeMetric of Object.values(routes)) {
      const recentErrors = pruneRecent(routeMetric?.errorEvents ?? [], now, recentWindowMs);
      recentServerErrors += recentErrors.length;
    }

    if (recentServerErrors >= 5) return "critical";
    if (recentServerErrors > 0) return "warning";
    return "ok";
  }

  function getSnapshot(now = Date.now()) {
    const routes = {};
    for (const [route, metric] of routeMetrics.entries()) {
      routes[route] = {
        successCount: metric.successCount,
        businessRejectCount: metric.businessRejectCount,
        retryableConflictCount: metric.retryableConflictCount,
        serverErrorCount: metric.serverErrorCount,
        lastErrorAt: metric.lastErrorAt,
        lastErrorReason: metric.lastErrorReason,
        latencyMs: summarizeLatency(metric),
        errorEvents: pruneRecent(metric.errorEvents, now, recentWindowMs),
      };
    }

    const rpc = {};
    for (const [name, metric] of rpcMetrics.entries()) {
      rpc[name] = {
        successCount: metric.successCount,
        errorCount: metric.errorCount,
        lastErrorAt: metric.lastErrorAt,
        lastErrorCode: metric.lastErrorCode,
        latencyMs: summarizeLatency(metric),
        errorEvents: pruneRecent(metric.errorEvents, now, recentWindowMs),
      };
    }

    return {
      recentWindowMs,
      writes: {
        routes,
        rpc,
      },
    };
  }

  function reset() {
    routeMetrics.clear();
    rpcMetrics.clear();
  }

  return {
    buildApiWritesCheck,
    getSnapshot,
    recordRouteResult,
    recordRpcResult,
    reset,
  };
}

const apiObservability = createApiObservability();

module.exports = {
  apiObservability,
  createApiObservability,
};
