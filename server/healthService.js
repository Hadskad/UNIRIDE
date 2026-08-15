const DEFAULT_WORKER_HEARTBEAT_STALE_MS = 120_000;
const DEFAULT_CLAIM_CONFLICT_WINDOW_MS = 300_000;
const DEFAULT_OUTBOX_WARNING_READY_AGE_MS = 120_000;
const DEFAULT_OUTBOX_CRITICAL_READY_AGE_MS = 300_000;
const DEFAULT_OUTBOX_WARNING_READY_COUNT = 100;
const DEFAULT_OUTBOX_CRITICAL_READY_COUNT = 300;
const DEFAULT_RECONCILE_INTERVAL_MS = 60_000;
const DEFAULT_HANDLER_RECENT_FAILURE_WINDOW_MS = 900_000;

const { formatError, toErrorLogFields } = require("./errorUtils");
const { apiObservability: defaultApiObservability } = require("./services/apiObservability");

function buildProcessHealthSnapshot({
  mode,
  releaseEnv = process.env.RELEASE_ENV,
  now = () => Date.now(),
  uptimeSeconds = () => process.uptime(),
} = {}) {
  return {
    ok: true,
    status: "ok",
    storage: mode,
    releaseEnv: (releaseEnv ?? "unknown").toString().trim() || "unknown",
    now: now(),
    uptimeSeconds: Math.trunc(Number(uptimeSeconds()) || 0),
    checks: {
      process: "ok",
    },
  };
}

function summarizeWorkers(statuses, nowMs, staleAfterMs) {
  const safeStatuses = Array.isArray(statuses) ? statuses : [];
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const safeStaleAfterMs =
    Number.isFinite(staleAfterMs) && staleAfterMs > 0
      ? Math.trunc(staleAfterMs)
      : DEFAULT_WORKER_HEARTBEAT_STALE_MS;

  let activeCount = 0;
  let staleCount = 0;
  let mostRecentHeartbeatAt = null;

  for (const status of safeStatuses) {
    if (!status) continue;

    const normalizedStatus = (status.status ?? "").toString().trim().toLowerCase();
    const heartbeatAt = Number(status.lastHeartbeatAt ?? null);
    const active =
      normalizedStatus === "starting" ||
      normalizedStatus === "running" ||
      normalizedStatus === "disabled" ||
      normalizedStatus === "stopping";

    if (active) {
      activeCount += 1;
      if (Number.isFinite(heartbeatAt)) {
        if (mostRecentHeartbeatAt == null || heartbeatAt > mostRecentHeartbeatAt) {
          mostRecentHeartbeatAt = heartbeatAt;
        }
        if (heartbeatAt < safeNow - safeStaleAfterMs) {
          staleCount += 1;
        }
      } else {
        staleCount += 1;
      }
    }
  }

  return {
    activeCount,
    staleCount,
    mostRecentHeartbeatAt,
    statuses: safeStatuses,
  };
}

function toSafeInteger(value, fallback = null) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.trunc(parsed);
}

function toCount(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return 0;
  }
  return Math.max(0, Math.trunc(parsed));
}

function buildDefaultWorkerHealth(outbox) {
  return {
    outbox: {
      ...outbox,
      backlogCount:
        toCount(outbox?.pendingCount) +
        toCount(outbox?.failedCount) +
        toCount(outbox?.processingCount),
    },
    claims: {
      recentWindowMs: DEFAULT_CLAIM_CONFLICT_WINDOW_MS,
      recentLostClaimCount: 0,
      lastLostClaimAt: null,
      lostClaimByEventType: {},
    },
    reconcile: {
      lastRunAt: null,
      lastRunDurationMs: null,
      lastLagMs: null,
      lastDueCount: null,
      lastEnqueuedCount: null,
    },
    handlers: {
      totals: {
        processedCount: 0,
        failedCount: 0,
        retriedCount: 0,
        lostClaimCount: 0,
      },
      byEventType: {},
    },
  };
}

function normalizeWorkerHealth(workerHealth, outbox, nowMs) {
  const fallback = buildDefaultWorkerHealth(outbox);
  const source = workerHealth && typeof workerHealth === "object" ? workerHealth : {};
  const sourceOutbox = source.outbox && typeof source.outbox === "object" ? source.outbox : {};
  const sourceClaims = source.claims && typeof source.claims === "object" ? source.claims : {};
  const sourceReconcile =
    source.reconcile && typeof source.reconcile === "object" ? source.reconcile : {};
  const sourceHandlers = source.handlers && typeof source.handlers === "object" ? source.handlers : {};
  const sourceHandlerTotals =
    sourceHandlers.totals && typeof sourceHandlers.totals === "object"
      ? sourceHandlers.totals
      : {};
  const sourceByEventType =
    sourceHandlers.byEventType && typeof sourceHandlers.byEventType === "object"
      ? sourceHandlers.byEventType
      : {};
  const normalizedByEventType = {};

  for (const [eventType, metrics] of Object.entries(sourceByEventType)) {
    const safeMetrics = metrics && typeof metrics === "object" ? metrics : {};
    normalizedByEventType[eventType] = {
      processedCount: toCount(safeMetrics.processedCount),
      failedCount: toCount(safeMetrics.failedCount),
      retriedCount: toCount(safeMetrics.retriedCount),
      lostClaimCount: toCount(safeMetrics.lostClaimCount),
      lastFailureAt: toSafeInteger(safeMetrics.lastFailureAt),
      lastFailureMessage:
        safeMetrics.lastFailureMessage == null ? null : `${safeMetrics.lastFailureMessage}`,
      updatedAt: toSafeInteger(safeMetrics.updatedAt),
    };
  }

  return {
    outbox: {
      ...fallback.outbox,
      ...sourceOutbox,
      backlogCount:
        sourceOutbox.backlogCount == null
          ? fallback.outbox.backlogCount
          : toCount(sourceOutbox.backlogCount),
    },
    claims: {
      recentWindowMs:
        sourceClaims.recentWindowMs == null
          ? fallback.claims.recentWindowMs
          : toCount(sourceClaims.recentWindowMs),
      recentLostClaimCount: toCount(sourceClaims.recentLostClaimCount),
      lastLostClaimAt: toSafeInteger(sourceClaims.lastLostClaimAt),
      lostClaimByEventType:
        sourceClaims.lostClaimByEventType && typeof sourceClaims.lostClaimByEventType === "object"
          ? Object.fromEntries(
            Object.entries(sourceClaims.lostClaimByEventType).map(([eventType, count]) => [
              eventType,
              toCount(count),
            ])
          )
          : {},
    },
    reconcile: {
      lastRunAt: toSafeInteger(sourceReconcile.lastRunAt),
      lastRunDurationMs: toSafeInteger(sourceReconcile.lastRunDurationMs),
      lastLagMs:
        sourceReconcile.lastLagMs == null && sourceReconcile.lastRunAt != null
          ? Math.max(0, nowMs - toSafeInteger(sourceReconcile.lastRunAt, nowMs))
          : toSafeInteger(sourceReconcile.lastLagMs),
      lastDueCount: toSafeInteger(sourceReconcile.lastDueCount),
      lastEnqueuedCount: toSafeInteger(sourceReconcile.lastEnqueuedCount),
    },
    handlers: {
      totals: {
        processedCount: toCount(sourceHandlerTotals.processedCount),
        failedCount: toCount(sourceHandlerTotals.failedCount),
        retriedCount: toCount(sourceHandlerTotals.retriedCount),
        lostClaimCount: toCount(sourceHandlerTotals.lostClaimCount),
      },
      byEventType: normalizedByEventType,
    },
  };
}

function buildOutboxCheck(outbox) {
  const readyCount = toCount(outbox?.readyCount);
  const oldestReadyAgeMs = toSafeInteger(outbox?.oldestReadyAgeMs, null);

  if (
    readyCount > DEFAULT_OUTBOX_CRITICAL_READY_COUNT ||
    (oldestReadyAgeMs != null && oldestReadyAgeMs > DEFAULT_OUTBOX_CRITICAL_READY_AGE_MS)
  ) {
    return "critical";
  }

  if (
    readyCount > DEFAULT_OUTBOX_WARNING_READY_COUNT ||
    (oldestReadyAgeMs != null && oldestReadyAgeMs > DEFAULT_OUTBOX_WARNING_READY_AGE_MS)
  ) {
    return "warning";
  }

  return "ok";
}

function buildClaimsCheck(claims) {
  const recentLostClaimCount = toCount(claims?.recentLostClaimCount);
  if (recentLostClaimCount >= 5) return "critical";
  if (recentLostClaimCount > 0) return "warning";
  return "ok";
}

function buildReconcileCheck(reconcile) {
  const lastLagMs = toSafeInteger(reconcile?.lastLagMs, null);
  if (lastLagMs == null) return "warning";
  if (lastLagMs > DEFAULT_RECONCILE_INTERVAL_MS * 5) return "critical";
  if (lastLagMs > DEFAULT_RECONCILE_INTERVAL_MS * 2) return "warning";
  return "ok";
}

function buildHandlersCheck(handlers, nowMs) {
  const byEventType = handlers?.byEventType && typeof handlers.byEventType === "object"
    ? handlers.byEventType
    : {};
  let hasRecentFailure = false;
  let hasCriticalRecentFailure = false;

  for (const metrics of Object.values(byEventType)) {
    if (!metrics || typeof metrics !== "object") continue;
    const lastFailureAt = toSafeInteger(metrics.lastFailureAt, null);
    if (lastFailureAt == null) continue;
    if (lastFailureAt < nowMs - DEFAULT_HANDLER_RECENT_FAILURE_WINDOW_MS) continue;

    hasRecentFailure = true;
    if (toCount(metrics.retriedCount) >= 10) {
      hasCriticalRecentFailure = true;
      break;
    }
  }

  if (hasCriticalRecentFailure) return "critical";
  if (hasRecentFailure) return "warning";
  return "ok";
}

function normalizeApiHealth(apiHealth) {
  if (!apiHealth || typeof apiHealth !== "object") return null;

  const normalizeLatency = (latency) => ({
    avg: Number.isFinite(Number(latency?.avg)) ? Number(latency.avg) : null,
    p95Approx: toSafeInteger(latency?.p95Approx),
    max: toSafeInteger(latency?.max),
  });

  return {
    recentWindowMs: toCount(apiHealth.recentWindowMs),
    writes: {
      routes: Object.fromEntries(
        Object.entries(apiHealth?.writes?.routes ?? {}).map(([route, metric]) => [
          route,
          {
            successCount: toCount(metric.successCount),
            businessRejectCount: toCount(metric.businessRejectCount),
            retryableConflictCount: toCount(metric.retryableConflictCount),
            serverErrorCount: toCount(metric.serverErrorCount),
            lastErrorAt: toSafeInteger(metric.lastErrorAt),
            lastErrorReason: metric.lastErrorReason == null ? null : `${metric.lastErrorReason}`,
            latencyMs: normalizeLatency(metric.latencyMs),
            errorEvents: Array.isArray(metric.errorEvents)
              ? metric.errorEvents.map((e) => ({
                at: toSafeInteger(e?.at),
                reason: e?.reason == null ? null : `${e.reason}`,
              }))
              : [],
          },
        ])
      ),
      rpc: Object.fromEntries(
        Object.entries(apiHealth?.writes?.rpc ?? {}).map(([name, metric]) => [
          name,
          {
            successCount: toCount(metric.successCount),
            errorCount: toCount(metric.errorCount),
            lastErrorAt: toSafeInteger(metric.lastErrorAt),
            lastErrorCode: metric.lastErrorCode == null ? null : `${metric.lastErrorCode}`,
            latencyMs: normalizeLatency(metric.latencyMs),
            errorEvents: Array.isArray(metric.errorEvents)
              ? metric.errorEvents.map((e) => ({
                at: toSafeInteger(e?.at),
                reason: e?.reason == null ? null : `${e.reason}`,
              }))
              : [],
          },
        ])
      ),
    },
  };
}

async function buildHealthSnapshot({
  stores,
  mode,
  hybridFlags,
  apiObservability = defaultApiObservability,
  now = () => Date.now(),
  workerHeartbeatStaleMs = DEFAULT_WORKER_HEARTBEAT_STALE_MS,
}) {
  const currentNow = now();
  const dbCheck = await stores.runtime.ping();
  const outboxMetrics = await stores.runtime.getOutboxMetrics({ now: currentNow });
  const notificationDelivery =
    typeof stores.runtime.getNotificationDeliveryMetrics === "function"
      ? await stores.runtime.getNotificationDeliveryMetrics({ now: currentNow })
      : null;
  const workerStatuses = await stores.runtime.listWorkerStatuses({ limit: 10 });
  const workers = summarizeWorkers(workerStatuses, currentNow, workerHeartbeatStaleMs);
  const rawWorkerHealth =
    typeof stores.runtime.getWorkerHealthMetrics === "function"
      ? await stores.runtime.getWorkerHealthMetrics({
        now: currentNow,
        claimConflictWindowMs: DEFAULT_CLAIM_CONFLICT_WINDOW_MS,
      })
      : null;
  const workerHealth = normalizeWorkerHealth(rawWorkerHealth, outboxMetrics, currentNow);
  const outbox = workerHealth.outbox;
  const apiHealth = normalizeApiHealth(
    typeof apiObservability?.getSnapshot === "function"
      ? apiObservability.getSnapshot(currentNow)
      : null
  );
  const apiWritesCheck =
    typeof apiObservability?.buildApiWritesCheck === "function"
      ? apiObservability.buildApiWritesCheck(apiHealth, currentNow)
      : "ok";

  return {
    ok: dbCheck?.ok === true,
    status: dbCheck?.ok === true ? "ok" : "error",
    storage: mode,
    now: currentNow,
    checks: {
      database: dbCheck?.ok === true ? "ok" : "error",
      workers: workers.staleCount > 0 ? "warning" : "ok",
      outbox: buildOutboxCheck(workerHealth.outbox),
      claims: buildClaimsCheck(workerHealth.claims),
      reconcile: buildReconcileCheck(workerHealth.reconcile),
      handlers: buildHandlersCheck(workerHealth.handlers, currentNow),
      notifications:
        notificationDelivery == null
          ? "unknown"
          : Number(notificationDelivery.failedCount ?? 0) > 0 ||
            Number(notificationDelivery.recentExpiredCount ?? 0) > 0 ||
            Number(notificationDelivery.oldestReadyAgeMs ?? 0) > 60_000
            ? "warning"
            : "ok",
      apiWrites: apiWritesCheck,
    },
    flags: hybridFlags,
    apiHealth,
    outbox,
    notificationDelivery,
    workerHealth,
    workers,
  };
}

function createProcessHealthHandler(options = {}) {
  return async (req, res) => {
    return res.status(200).json(buildProcessHealthSnapshot(options));
  };
}

function createHealthHandler(options) {
  return async (req, res) => {
    try {
      const snapshot = await buildHealthSnapshot(options);
      return res.status(snapshot.ok ? 200 : 503).json(snapshot);
    } catch (error) {
      options?.logger?.error?.({
        event: "health_snapshot_failed",
        ...toErrorLogFields(error),
      });
      return res.status(503).json({
        ok: false,
        status: "error",
        error: "Failed to build health snapshot.",
        detail: formatError(error),
      });
    }
  };
}

module.exports = {
  DEFAULT_WORKER_HEARTBEAT_STALE_MS,
  buildProcessHealthSnapshot,
  buildHealthSnapshot,
  createHealthHandler,
  createProcessHealthHandler,
  summarizeWorkers,
};
