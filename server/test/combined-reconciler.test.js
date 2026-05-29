const test = require("node:test");
const assert = require("node:assert/strict");

const { createCombinedReconciler } = require("../services/combinedReconciler");

function createLogger() {
  const entries = [];
  return {
    entries,
    error(payload) {
      entries.push({ level: "error", ...payload });
    },
  };
}

test("combined reconciler runs search and wallet reconciliation in one cycle", async () => {
  const calls = [];
  const reconciler = createCombinedReconciler({
    searchReconcile: async () => {
      calls.push("search");
      return { dueCount: 2, enqueuedCount: 1 };
    },
    walletReconcile: async () => {
      calls.push("wallet");
      return { scanned: 1, successful: 1 };
    },
  });

  const result = await reconciler({ logger: createLogger() });

  assert.deepEqual(calls, ["search", "wallet"]);
  assert.deepEqual(result, {
    dueCount: 2,
    enqueuedCount: 1,
    wallet: {
      scanned: 1,
      successful: 1,
    },
  });
});

test("combined reconciler logs wallet errors without failing search reconciliation", async () => {
  const logger = createLogger();
  const reconciler = createCombinedReconciler({
    searchReconcile: async () => ({ dueCount: 2, enqueuedCount: 1 }),
    walletReconcile: async () => {
      throw new Error("firestore unavailable");
    },
  });

  const result = await reconciler({ logger });

  assert.equal(result.dueCount, 2);
  assert.equal(result.enqueuedCount, 1);
  assert.equal(result.wallet.errored, 1);
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_reconcile_failed"),
    true
  );
});
