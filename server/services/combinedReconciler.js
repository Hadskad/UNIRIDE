const { toErrorLogFields } = require("../errorUtils");

function createCombinedReconciler({
  scheduledDispatchReconcile,
  scheduledLifecycleReconcile,
  scheduledGraceReconcile,
  notificationAttemptReconcile,
  searchReconcile,
  walletReconcile,
} = {}) {
  return async function reconcile(context = {}) {
    let scheduledDispatch = null;
    if (typeof scheduledDispatchReconcile === "function") {
      try {
        scheduledDispatch = await scheduledDispatchReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "scheduled_dispatch_reconcile_failed",
          ...toErrorLogFields(error),
        });
        scheduledDispatch = {
          dueCount: 0,
          dispatchedCount: 0,
          enqueuedCount: 0,
          errored: 1,
        };
      }
    }

    let scheduledLifecycle = null;
    if (typeof scheduledLifecycleReconcile === "function") {
      try {
        scheduledLifecycle = await scheduledLifecycleReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "scheduled_ride_lifecycle_reconcile_failed",
          ...toErrorLogFields(error),
        });
        scheduledLifecycle = {
          claimedCount: 0,
          enqueuedCount: 0,
          errored: 1,
        };
      }
    }

    let scheduledGrace = null;
    if (typeof scheduledGraceReconcile === "function") {
      try {
        scheduledGrace = await scheduledGraceReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "scheduled_grace_window_reconcile_failed",
          ...toErrorLogFields(error),
        });
        scheduledGrace = {
          claimedCount: 0,
          missedCount: 0,
          errored: 1,
        };
      }
    }

    let notificationAttempts = null;
    if (typeof notificationAttemptReconcile === "function") {
      try {
        notificationAttempts = await notificationAttemptReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "notification_attempt_reconcile_failed",
          ...toErrorLogFields(error),
        });
        notificationAttempts = {
          claimed: 0,
          sent: 0,
          retried: 0,
          failed: 0,
          errored: 1,
        };
      }
    }

    let search = {};
    if (typeof searchReconcile === "function") {
      try {
        search = await searchReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "search_reconcile_failed",
          ...toErrorLogFields(error),
        });
        search = {
          dueCount: 0,
          enqueuedCount: 0,
          errored: 1,
        };
      }
    }

    let wallet = null;

    if (typeof walletReconcile === "function") {
      try {
        wallet = await walletReconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: "wallet_deposit_reconcile_failed",
          ...toErrorLogFields(error),
        });
        wallet = {
          scanned: 0,
          successful: 0,
          pending: 0,
          failed: 0,
          reviewRequired: 0,
          abandoned: 0,
          errored: 1,
        };
      }
    }

    return {
      ...search,
      ...(scheduledDispatch === null ? {} : { scheduledDispatch }),
      ...(scheduledLifecycle === null ? {} : { scheduledLifecycle }),
      ...(scheduledGrace === null ? {} : { scheduledGrace }),
      ...(notificationAttempts === null ? {} : { notificationAttempts }),
      wallet,
    };
  };
}

module.exports = {
  createCombinedReconciler,
};
