const { readDispatchPolicyFromEnv } = require("../matchingService");

function createSearchReconciler({ limit = 100 } = {}) {
  return async function reconcile({ stores, logger, now }) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const dispatchPolicy = readDispatchPolicyFromEnv();
    const dueStates = await stores.workflow?.rideSearchState?.listDue?.({
      now: currentNow,
      limit,
    });

    let enqueuedCount = 0;
    for (const state of dueStates ?? []) {
      const result = await stores.workflow.outbox.enqueueEvent({
        aggregateType: "ride",
        aggregateId: state.rideId,
        eventType: "search.expansion_due",
        payloadJson: {
          rideId: state.rideId,
          expectedStep: 1,
          nowMs: currentNow,
          fallbackOnly: true,
        },
        dedupeKey: 
          "search.expansion_due:" + state.rideId + ":fallback",
        availableAt: currentNow,
        createdAt: currentNow,
      });
      if (result?.ok) {
        enqueuedCount += 1;
      }
    }

    const offerDeliveryResult =
      await stores.workflow?.driverOffers?.enqueueMissingCreatedEvents?.({
        now: currentNow,
        limit,
      });
    const offerDeliveryDueCount = Number(offerDeliveryResult?.dueCount ?? 0);
    const offerDeliveryEnqueuedCount = Number(offerDeliveryResult?.enqueuedCount ?? 0);

    logger?.info?.({
      event: "worker_search_reconciled",
      dueCount: dueStates?.length ?? 0,
      enqueuedCount,
      offerDeliveryDueCount,
      offerDeliveryEnqueuedCount,
      dispatchMode: dispatchPolicy.enableIterativeRadiusDispatch ? "iterative" : "single_pass",
    });

    return {
      dueCount: dueStates?.length ?? 0,
      enqueuedCount,
      offerDeliveryDueCount,
      offerDeliveryEnqueuedCount,
    };
  };
}

module.exports = {
  createSearchReconciler,
};
