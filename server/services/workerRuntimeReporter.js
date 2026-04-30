const { formatError } = require("../worker/loop");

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
} = {}) {
  if (!stores?.runtime?.upsertWorkerStatus || !workerId) {
    return createNoopRuntimeReporter();
  }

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

  async function persist(patch) {
    const currentNow = now();
    Object.assign(state, patch, {
      updatedAt: currentNow,
    });
    if (state.startedAt == null) {
      state.startedAt = currentNow;
    }

    await stores.runtime.upsertWorkerStatus(state);
  }

  async function markWithHeartbeat(patch) {
    const heartbeatAt = now();
    await persist({
      ...patch,
      lastHeartbeatAt: heartbeatAt,
    });
  }

  return {
    async markStarting() {
      await persist({
        status: processingEnabled === true ? "starting" : "disabled",
        startedAt: state.startedAt ?? now(),
      });
    },
    async markRunning() {
      await markWithHeartbeat({
        status: "running",
      });
    },
    async markDisabled() {
      await markWithHeartbeat({
        status: "disabled",
      });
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
      });
    },
    async markStopRequested() {
      await persist({
        status: "stopping",
        stopRequestedAt: now(),
      });
    },
    async markStopped() {
      await persist({
        status: "stopped",
        stoppedAt: now(),
      });
    },
  };
}

module.exports = {
  createWorkerRuntimeReporter,
};
