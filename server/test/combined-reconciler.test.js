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

test("combined reconciler runs scheduled dispatch before search reconciliation", async () => {
  const calls = [];
  const reconciler = createCombinedReconciler({
    scheduledDispatchReconcile: async () => {
      calls.push("scheduled");
      return { dueCount: 1, dispatchedCount: 1, enqueuedCount: 1 };
    },
    searchReconcile: async () => {
      calls.push("search");
      return { dueCount: 2, enqueuedCount: 1 };
    },
  });

  const result = await reconciler({ logger: createLogger() });

  assert.deepEqual(calls, ["scheduled", "search"]);
  assert.deepEqual(result, {
    dueCount: 2,
    enqueuedCount: 1,
    scheduledDispatch: {
      dueCount: 1,
      dispatchedCount: 1,
      enqueuedCount: 1,
    },
    wallet: null,
  });
});

test("combined reconciler logs scheduled dispatch errors without blocking search", async () => {
  const logger = createLogger();
  const calls = [];
  const reconciler = createCombinedReconciler({
    scheduledDispatchReconcile: async () => {
      calls.push("scheduled");
      throw new Error("scheduled dispatch unavailable");
    },
    searchReconcile: async () => {
      calls.push("search");
      return { dueCount: 2, enqueuedCount: 1 };
    },
  });

  const result = await reconciler({ logger });

  assert.deepEqual(calls, ["scheduled", "search"]);
  assert.equal(result.dueCount, 2);
  assert.equal(result.enqueuedCount, 1);
  assert.equal(result.scheduledDispatch.errored, 1);
  assert.equal(
    logger.entries.some((entry) => entry.event === "scheduled_dispatch_reconcile_failed"),
    true
  );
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

test("combined reconciler logs search errors without blocking wallet reconciliation", async () => {
  const logger = createLogger();
  const calls = [];
  const reconciler = createCombinedReconciler({
    searchReconcile: async () => {
      calls.push("search");
      throw new Error("search unavailable");
    },
    walletReconcile: async () => {
      calls.push("wallet");
      return { scanned: 1, successful: 1 };
    },
  });

  const result = await reconciler({ logger });

  assert.deepEqual(calls, ["search", "wallet"]);
  assert.equal(result.dueCount, 0);
  assert.equal(result.enqueuedCount, 0);
  assert.equal(result.errored, 1);
  assert.deepEqual(result.wallet, {
    scanned: 1,
    successful: 1,
  });
  assert.equal(
    logger.entries.some((entry) => entry.event === "search_reconcile_failed"),
    true
  );
});

test("combined reconciler returns structured fallbacks when both reconcilers fail", async () => {
  const logger = createLogger();
  const reconciler = createCombinedReconciler({
    searchReconcile: async () => {
      throw new Error("search unavailable");
    },
    walletReconcile: async () => {
      throw new Error("firestore unavailable");
    },
  });

  const result = await reconciler({ logger });

  assert.equal(result.dueCount, 0);
  assert.equal(result.enqueuedCount, 0);
  assert.equal(result.errored, 1);
  assert.deepEqual(result.wallet, {
    scanned: 0,
    successful: 0,
    pending: 0,
    failed: 0,
    reviewRequired: 0,
    abandoned: 0,
    errored: 1,
  });
  assert.equal(
    logger.entries.some((entry) => entry.event === "search_reconcile_failed"),
    true
  );
  assert.equal(
    logger.entries.some((entry) => entry.event === "wallet_deposit_reconcile_failed"),
    true
  );
});
