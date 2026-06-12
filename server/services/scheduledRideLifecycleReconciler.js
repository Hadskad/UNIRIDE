function createScheduledRideLifecycleReconciler({ limit = 100 } = {}) {
  return async function reconcile({ stores, logger, now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const seatCapacity = Number(process.env.SHARED_RIDE_SEAT_CAPACITY || 5);
    const maxDriversPerBatch = Number(
      process.env.SHARED_SCHEDULED_MAX_DRIVERS_PER_BATCH || 10
    );
    const scheduledBatchCapacity =
      Math.max(1, Math.trunc(seatCapacity || 5)) *
      Math.max(1, Math.trunc(maxDriversPerBatch || 10));
    const scheduledDispatchLeadMinutes = Math.max(
      1,
      Math.trunc(Number(process.env.SHARED_SCHEDULED_DISPATCH_LEAD_MINUTES) || 60)
    );

    if (typeof stores?.workflow?.scheduledRideLifecycle?.advanceDue !== "function") {
      logger?.debug?.({
        event: "worker_scheduled_ride_lifecycle_reconcile_skipped",
        reason: "store_method_unavailable",
      });
      return {
        claimedCount: 0,
        enqueuedCount: 0,
      };
    }

    const result = await stores.workflow.scheduledRideLifecycle.advanceDue({
      now: currentNow,
      limit,
      scheduledBatchCapacity,
      scheduledDispatchLeadMinutes,
    });

    const claimedCount = Number(result?.claimedCount ?? 0);
    const enqueuedCount = Number(result?.enqueuedCount ?? 0);
    const duplicateCount = Number(result?.duplicateCount ?? 0);

    logger?.info?.({
      event: "worker_scheduled_ride_lifecycle_reconciled",
      claimedCount,
      enqueuedCount,
      duplicateCount,
      pickupApproaching20mCount: Number(result?.pickupApproaching20mCount ?? 0),
      pickupApproaching10mCount: Number(result?.pickupApproaching10mCount ?? 0),
      matchingFailedCount: Number(result?.matchingFailedCount ?? 0),
      driverAssignmentFailedCount: Number(result?.driverAssignmentFailedCount ?? 0),
      keepWaitingClosedCount: Number(result?.keepWaitingClosedCount ?? 0),
    });
    if (duplicateCount > 0) {
      logger?.info?.({
        event: "scheduled_ride_lifecycle_duplicate_suppressed",
        duplicateCount,
      });
    }

    return {
      claimedCount,
      enqueuedCount,
      duplicateCount,
      pickupApproaching20mCount: Number(result?.pickupApproaching20mCount ?? 0),
      pickupApproaching10mCount: Number(result?.pickupApproaching10mCount ?? 0),
      matchingFailedCount: Number(result?.matchingFailedCount ?? 0),
      driverAssignmentFailedCount: Number(result?.driverAssignmentFailedCount ?? 0),
      keepWaitingClosedCount: Number(result?.keepWaitingClosedCount ?? 0),
      rideIds: Array.isArray(result?.rideIds) ? result.rideIds : [],
    };
  };
}

module.exports = {
  createScheduledRideLifecycleReconciler,
};
