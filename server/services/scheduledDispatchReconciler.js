const { readMatchingConfigFromEnv } = require("../matchingService");
const { isScheduledDispatchEnabled, readHybridFlags } = require("../hybridFlags");

function createScheduledDispatchReconciler({ limit = 100 } = {}) {
  return async function reconcile({ stores, logger, now, hybridFlags } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const matching = readMatchingConfigFromEnv();
    const resolvedFlags = hybridFlags ?? readHybridFlags({});

    if (!isScheduledDispatchEnabled(resolvedFlags)) {
      logger?.debug?.({
        event: "worker_scheduled_dispatch_reconcile_skipped",
        reason: "rollout_flag_disabled",
        scheduledDispatchEnabled: resolvedFlags.scheduledDispatchEnabled === true,
        workerRideRequestsEnabled: resolvedFlags.workerRideRequestsEnabled === true,
      });
      return {
        dueCount: 0,
        dispatchedCount: 0,
        enqueuedCount: 0,
      };
    }

    if (typeof stores?.workflow?.scheduledDispatch?.claimDue !== "function") {
      logger?.debug?.({
        event: "worker_scheduled_dispatch_reconcile_skipped",
        reason: "store_method_unavailable",
      });
      return {
        dueCount: 0,
        dispatchedCount: 0,
        enqueuedCount: 0,
      };
    }

    const result = await stores.workflow.scheduledDispatch.claimDue({
      now: currentNow,
      limit,
      stepMeters: matching.stepMeters,
      maxMeters: matching.maxMeters,
      stepIntervalMs: matching.stepIntervalMs,
    });

    const dueCount = Number(result?.claimedCount ?? 0);
    const dispatchedCount = Number(result?.dispatchedCount ?? 0);
    const enqueuedCount = Number(result?.enqueuedCount ?? 0);

    logger?.info?.({
      event: "worker_scheduled_dispatch_reconciled",
      dueCount,
      dispatchedCount,
      enqueuedCount,
    });

    return {
      dueCount,
      dispatchedCount,
      enqueuedCount,
      rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
    };
  };
}

module.exports = {
  createScheduledDispatchReconciler,
};
