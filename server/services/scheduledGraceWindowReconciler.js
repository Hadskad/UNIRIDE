function createScheduledGraceWindowReconciler({ limit = 100 } = {}) {
  return async function reconcile({ stores, logger, now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();

    if (typeof stores?.workflow?.scheduledGraceWindows?.claimExpired !== "function") {
      logger?.debug?.({
        event: "worker_scheduled_grace_window_reconcile_skipped",
        reason: "store_method_unavailable",
      });
      return {
        claimedCount: 0,
        missedCount: 0,
      };
    }

    const result = await stores.workflow.scheduledGraceWindows.claimExpired({
      now: currentNow,
      limit,
    });

    const claimedCount = Number(result?.claimedCount ?? 0);
    const missedCount = Number(result?.missedCount ?? 0);

    logger?.info?.({
      event: "worker_scheduled_grace_window_reconciled",
      claimedCount,
      missedCount,
    });

    return {
      claimedCount,
      missedCount,
      rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
    };
  };
}

module.exports = {
  createScheduledGraceWindowReconciler,
};
