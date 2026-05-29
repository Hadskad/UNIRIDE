const { toErrorLogFields } = require("../errorUtils");

function createCombinedReconciler({ searchReconcile, walletReconcile } = {}) {
  return async function reconcile(context = {}) {
    const search =
      typeof searchReconcile === "function"
        ? await searchReconcile(context)
        : {};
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
      wallet,
    };
  };
}

module.exports = {
  createCombinedReconciler,
};
