const { formatError } = require("../worker/loop");

const DEFAULT_STATUS_PERSIST_INTERVAL_MS = 60_000;

function createNoopRuntimeReporter() {
  return {
    async markStarting() {},
    async markRunning() {},
    async markDisabled() {},
    async markHeartbeat() {},
    async markBatchClaimed() {},
    async markReconciled() {},
    async markProcessed() {},
    async markError() {},
    async markStopRequested() {},
    async markStopped() {},
  };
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
    await persist({
      ...patch,
      lastHeartbeatAt: heartbeatAt,
    }, options);
  }

  return {
    async markStarting() {
      await persist({
        status: processingEnabled === true ? "starting" : "disabled",
        startedAt: state.startedAt ?? now(),
      }, { force: true });
    },
    async markRunning() {
      await markWithHeartbeat({
        status: "running",
      });
    },
    async markDisabled() {
      await markWithHeartbeat({
        status: "disabled",
      }, { force: true });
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
    async markReconciled(result) {
      await markWithHeartbeat({
        status: "running",
        lastReconcileAt: now(),
        lastReconcileDueCount: Number(result?.dueCount ?? 0),
        lastReconcileEnqueuedCount: Number(result?.enqueuedCount ?? 0),
      });
    },
    async markProcessed(event) {
      await markWithHeartbeat({
        status: "running",
        lastProcessedEventAt: now(),
        lastProcessedEventId: event?.id ?? null,
        lastProcessedEventType: event?.eventType ?? null,
      });
    },
    async markError(error) {
      await markWithHeartbeat({
        status: processingEnabled === true ? "running" : "disabled",
        lastErrorAt: now(),
        lastError: formatError(error),
      }, { force: true });
    },
    async markStopRequested() {
      await persist({
        status: "stopping",
        stopRequestedAt: now(),
      }, { force: true });
    },
    async markStopped() {
      await persist({
        status: "stopped",
        stoppedAt: now(),
      }, { force: true });
    },
  };
}

module.exports = {
  createWorkerRuntimeReporter,
  DEFAULT_STATUS_PERSIST_INTERVAL_MS,
};
