const { toErrorLogFields } = require("../errorUtils");

function createReconcilerGroup({ name, reconcilers = [] } = {}) {
  const groupName = (name ?? "").toString().trim();
  if (!groupName) {
    throw new Error("name is required for createReconcilerGroup.");
  }

  const normalizedReconcilers = reconcilers
    .filter(Boolean)
    .map((entry) => ({
      key: entry.key,
      reconcile: entry.reconcile,
      errorEvent: entry.errorEvent,
      fallbackResult: entry.fallbackResult ?? { errored: 1 },
    }))
    .filter((entry) => typeof entry.reconcile === "function");

  return async function reconcileGroup(context = {}) {
    const result = {};

    for (const entry of normalizedReconcilers) {
      try {
        result[entry.key] = await entry.reconcile(context);
      } catch (error) {
        context.logger?.error?.({
          event: entry.errorEvent ?? `${entry.key}_reconcile_failed`,
          reconcileGroup: groupName,
          ...toErrorLogFields(error),
        });
        result[entry.key] = entry.fallbackResult;
      }
    }

    return result;
  };
}

module.exports = {
  createReconcilerGroup,
};
