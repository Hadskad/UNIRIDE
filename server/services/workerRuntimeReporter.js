const { formatError } = require("../worker/loop");

const DEFAULT_STATUS_PERSIST_INTERVAL_MS = 60_000;
const RECONCILE_DUE_COUNT_KEYS = new Set(["dueCount", "claimedCount", "claimed"]);
const RECONCILE_ENQUEUED_COUNT_KEYS = new Set(["enqueuedCount"]);

function createNoopRuntimeReporter() {
  return {
    async markStarting() {},
    async markRunning() {},
    async markDisabled() {},
    async markHeartbeat() {},
    async markBatchClaimed() {},
    async markReconciled() {},
    async markProcessed() {},
    async markRetried() {},
    async markLostClaim() {},
    async markError() {},
    async markStopRequested() {},
    async markStopped() {},
  };
}

function sumReconcileMetric(result, metricKeys) {
  if (!result || typeof result !== "object") return 0;

  let total = 0;
  for (const [key, value] of Object.entries(result)) {
    if (metricKeys.has(key) && Number.isFinite(Number(value))) {
      total += Number(value);
      continue;
    }

    if (value && typeof value === "object" && !Array.isArray(value)) {
      total += sumReconcileMetric(value, metricKeys);
    }
  }

  return total;
}

function createWorkerRuntimeReporter({
  stores,
  workerId,
  releaseEnv,
  processingEnabled,
  logger,
  now = () => Date.now(),
  statusPersistIntervalMs = DEFAULT_STATUS_PERSIST_INTERVAL_MS,
} = {}) {
  if (!stores?.runtime?.upsertWorkerStatus || !workerId) {
    return createNoopRuntimeReporter();
  }

  const persistIntervalMs = Math.max(
    0,
    Number.isFinite(Number(statusPersistIntervalMs))
      ? Math.trunc(Number(statusPersistIntervalMs))
      : DEFAULT_STATUS_PERSIST_INTERVAL_MS
  );
  const supportsHealthSnapshot = typeof stores?.runtime?.upsertWorkerHealthSnapshot === "function";
  const supportsEventTypeMetrics = typeof stores?.runtime?.recordWorkerEventTypeMetric === "function";
  const supportsClaimConflicts = typeof stores?.runtime?.recordWorkerClaimConflict === "function";
  let lastPersistedAt = null;

  const state = {
    workerId,
    releaseEnv: (releaseEnv ?? "unknown").toString().trim() || "unknown",
    processingEnabled: processingEnabled === true,
    status: processingEnabled === true ? "starting" : "disabled",
    startedAt: null,
    lastHeartbeatAt: null,
    lastClaimAt: null,
    lastClaimedCount: null,
    lastProcessedEventAt: null,
    lastProcessedEventId: null,
    lastProcessedEventType: null,
    lastReconcileAt: null,
    lastReconcileDueCount: null,
    lastReconcileEnqueuedCount: null,
    lastErrorAt: null,
    lastError: null,
    stopRequestedAt: null,
    stoppedAt: null,
    updatedAt: null,
  };

  async function persist(patch, { force = false } = {}) {
    const currentNow = now();
    Object.assign(state, patch, {
      updatedAt: currentNow,
    });
    if (state.startedAt == null) {
      state.startedAt = currentNow;
    }

    const shouldPersist =
      force ||
      persistIntervalMs <= 0 ||
      lastPersistedAt == null ||
      currentNow - lastPersistedAt >= persistIntervalMs;

    if (!shouldPersist) {
      logger?.debug?.({
        event: "worker_runtime_status_persist_deferred",
        workerId,
        status: state.status,
        nextAllowedAt: lastPersistedAt + persistIntervalMs,
      });
      return false;
    }

    await stores.runtime.upsertWorkerStatus(state);
    lastPersistedAt = currentNow;
    return true;
  }

  async function markWithHeartbeat(patch, options) {
    const heartbeatAt = now();
    await persist(
      {
        ...patch,
        lastHeartbeatAt: heartbeatAt,
      },
      options
    );
  }

  async function updateEventTypeMetric({
    eventType,
    processedDelta = 0,
    failedDelta = 0,
    retriedDelta = 0,
    lostClaimDelta = 0,
    lastFailureAt = null,
    lastFailureMessage = null,
  } = {}) {
    if (!supportsEventTypeMetrics || !eventType) return;

    await stores.runtime.recordWorkerEventTypeMetric({
      eventType,
      processedDelta,
      failedDelta,
      retriedDelta,
      lostClaimDelta,
      lastFailureAt,
      lastFailureMessage,
      updatedAt: now(),
    });
  }

  async function updateClaimConflict(event) {
    if (!supportsClaimConflicts) return;

    await stores.runtime.recordWorkerClaimConflict({
      workerId,
      eventType: event?.eventType ?? null,
      createdAt: now(),
    });
  }

  async function updateHealthSnapshot({
    lastReconcileAt = null,
    lastReconcileDurationMs = null,
    lastReconcileDueCount = null,
    lastReconcileEnqueuedCount = null,
  } = {}) {
    if (!supportsHealthSnapshot) return;

    await stores.runtime.upsertWorkerHealthSnapshot({
      lastReconcileAt,
      lastReconcileDurationMs,
      lastReconcileDueCount,
      lastReconcileEnqueuedCount,
      updatedAt: now(),
    });
  }

  return {
    async markStarting() {
      await persist(
        {
          status: processingEnabled === true ? "starting" : "disabled",
          startedAt: state.startedAt ?? now(),
        },
        { force: true }
      );
    },
    async markRunning() {
      await markWithHeartbeat({
        status: "running",
      });
    },
    async markDisabled() {
      await markWithHeartbeat(
        {
          status: "disabled",
        },
        { force: true }
      );
    },
    async markHeartbeat() {
      await markWithHeartbeat({});
    },
    async markBatchClaimed({ count }) {
      await markWithHeartbeat({
        status: "running",
        lastClaimAt: now(),
        lastClaimedCount: Number.isFinite(Number(count)) ? Math.trunc(Number(count)) : 0,
      });
    },
    async markReconciled(payload) {
      const reconcileResult = payload?.result ?? payload ?? {};
      const finishedAt =
        typeof payload?.finishedAt === "number" && Number.isFinite(payload.finishedAt)
          ? Math.trunc(payload.finishedAt)
          : now();
      const elapsedMs =
        typeof payload?.elapsedMs === "number" && Number.isFinite(payload.elapsedMs)
          ? Math.max(0, Math.trunc(payload.elapsedMs))
          : null;
      const dueCount = sumReconcileMetric(reconcileResult, RECONCILE_DUE_COUNT_KEYS);
      const enqueuedCount = sumReconcileMetric(reconcileResult, RECONCILE_ENQUEUED_COUNT_KEYS);

      await markWithHeartbeat({
        status: "running",
        lastReconcileAt: finishedAt,
        lastReconcileDueCount: dueCount,
        lastReconcileEnqueuedCount: enqueuedCount,
      });
      await updateHealthSnapshot({
        lastReconcileAt: finishedAt,
        lastReconcileDurationMs: elapsedMs,
        lastReconcileDueCount: dueCount,
        lastReconcileEnqueuedCount: enqueuedCount,
      });
    },
    async markProcessed(event) {
      await markWithHeartbeat({
        status: "running",
        lastProcessedEventAt: now(),
        lastProcessedEventId: event?.id ?? null,
        lastProcessedEventType: event?.eventType ?? null,
      });
      await updateEventTypeMetric({
        eventType: event?.eventType ?? null,
        processedDelta: 1,
      });
    },
    async markRetried(event, error) {
      const failureAt = now();
      const formattedError = formatError(error);

      await markWithHeartbeat(
        {
          status: processingEnabled === true ? "running" : "disabled",
          lastErrorAt: failureAt,
          lastError: formattedError,
        },
        { force: true }
      );
      await updateEventTypeMetric({
        eventType: event?.eventType ?? null,
        failedDelta: 1,
        retriedDelta: 1,
        lastFailureAt: failureAt,
        lastFailureMessage: formattedError,
      });
    },
    async markLostClaim(event) {
      await markWithHeartbeat({
        status: "running",
      });
      await updateClaimConflict(event);
      await updateEventTypeMetric({
        eventType: event?.eventType ?? null,
        lostClaimDelta: 1,
      });
    },
    async markError(error) {
      await markWithHeartbeat(
        {
          status: processingEnabled === true ? "running" : "disabled",
          lastErrorAt: now(),
          lastError: formatError(error),
        },
        { force: true }
      );
    },
    async markStopRequested() {
      await persist(
        {
          status: "stopping",
          stopRequestedAt: now(),
        },
        { force: true }
      );
    },
    async markStopped() {
      await persist(
        {
          status: "stopped",
          stoppedAt: now(),
        },
        { force: true }
      );
    },
  };
}

module.exports = {
  createWorkerRuntimeReporter,
  DEFAULT_STATUS_PERSIST_INTERVAL_MS,
};
