const { toErrorLogFields } = require("../errorUtils");

function createCombinedReconciler({
  scheduledDispatchReconcile,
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
      wallet,
    };
  };
}

module.exports = {
  createCombinedReconciler,
};
