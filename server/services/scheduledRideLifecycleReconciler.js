const {
  normalizeSharedScheduledPolicy,
} = require("./sharedScheduledPolicy");

function createScheduledRideLifecycleReconciler({ limit = 100, policyReader } = {}) {
  const readPolicy =
    policyReader ?? (() => Promise.resolve(normalizeSharedScheduledPolicy()));

  return async function reconcile({ stores, logger, now, workerId } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const policy = normalizeSharedScheduledPolicy(await readPolicy());
    const scheduledBatchCapacity =
      policy.sharedRideSeatCapacity * policy.maxDriversPerDeparture;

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

    const durableReminderResult =
      typeof stores.workflow.scheduledRideLifecycle.processDueReminderJobs === 'function'
        ? await stores.workflow.scheduledRideLifecycle.processDueReminderJobs({
            workerId: workerId ?? 'scheduled-lifecycle-reconciler',
            now: currentNow,
            limit,
            processingLeaseMs: 120000,
          })
        : null;
    const result = await stores.workflow.scheduledRideLifecycle.advanceDue({
      now: currentNow,
      limit,
      scheduledBatchCapacity,
      scheduledDispatchLeadMinutes: policy.dispatchLeadMinutes,
      scheduledPickupReminderLeadMinutes: policy.pickupReminderLeadMinutes,
      scheduledFinalReminderLeadMinutes: policy.finalReminderLeadMinutes,
      scheduledMatchingFailureLeadMinutes: policy.matchingFailureLeadMinutes,
      scheduledDriverAssignmentFailureLeadMinutes:
        policy.driverAssignmentFailureLeadMinutes,
      scheduledKeepWaitingEndLeadMinutes: policy.keepWaitingEndLeadMinutes,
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
      durableReminderEnqueuedCount: Number(durableReminderResult?.enqueuedCount ?? 0),
      durableReminderExpiredCount: Number(durableReminderResult?.expiredCount ?? 0),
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
