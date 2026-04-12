const test = require("node:test");
const assert = require("node:assert/strict");

const billingController = require("../billingController");
const {
  createTempSqliteStores,
  createTestLogger,
  invokeHandler,
} = require("../test-support/helpers");

function createRefreshHandler(stores, flutterwave) {
  return billingController.refreshSubscription({
    subscriptions: stores.subscriptions,
    entitlements: stores.entitlements,
    flutterwave,
    logger: createTestLogger(),
  });
}

async function seedPendingSubscription(stores, { updatedAt, txRef }) {
  const createdAt = updatedAt - 1000;
  await stores.subscriptions.upsert({
    userId: "student_1",
    billingEmail: "student@example.com",
    status: "pending",
    provider: "flutterwave",
    paymentPlanId: 156197,
    flutterwaveSubscriptionId: null,
    flutterwaveCustomerId: null,
    lastTxRef: txRef,
    startedAt: null,
    currentPeriodEnd: null,
    cancelledAt: null,
    createdAt,
    updatedAt,
  });
}

test("refresh resets an initial cancelled checkout back to inactive", async () => {
  const ctx = createTempSqliteStores();
  try {
    const now = Date.now();
    await seedPendingSubscription(ctx.stores, {
      updatedAt: now - 5_000,
      txRef: "tx_cancelled_initial",
    });

    const handler = createRefreshHandler(ctx.stores, {
      async listSubscriptions() {
        return [];
      },
      async verifyTransactionByReference(txRef) {
        return {
          tx_ref: txRef,
          status: "cancelled",
        };
      },
    });

    const response = await invokeHandler(handler, {
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.status, "inactive");
    const stored = await ctx.stores.subscriptions.getByUserId("student_1");
    assert.equal(stored?.status, "inactive");
  } finally {
    ctx.cleanup();
  }
});

test("refresh clears a stale pending initial checkout that never resolves", async () => {
  const ctx = createTempSqliteStores();
  try {
    const now = Date.now();
    await seedPendingSubscription(ctx.stores, {
      updatedAt: now - 20 * 60 * 1000,
      txRef: "tx_stale_pending_initial",
    });

    const handler = createRefreshHandler(ctx.stores, {
      async listSubscriptions() {
        return [];
      },
      async verifyTransactionByReference(txRef) {
        return {
          tx_ref: txRef,
          status: "pending",
        };
      },
    });

    const response = await invokeHandler(handler, {
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.status, "inactive");
    const stored = await ctx.stores.subscriptions.getByUserId("student_1");
    assert.equal(stored?.status, "inactive");
  } finally {
    ctx.cleanup();
  }
});

test("refresh keeps a recent initial checkout pending while Flutterwave is still verifying", async () => {
  const ctx = createTempSqliteStores();
  try {
    const now = Date.now();
    await seedPendingSubscription(ctx.stores, {
      updatedAt: now - 60 * 1000,
      txRef: "tx_recent_pending_initial",
    });

    const handler = createRefreshHandler(ctx.stores, {
      async listSubscriptions() {
        return [];
      },
      async verifyTransactionByReference(txRef) {
        return {
          tx_ref: txRef,
          status: "pending",
        };
      },
    });

    const response = await invokeHandler(handler, {
      user: { uid: "student_1" },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body?.status, "pending");
    const stored = await ctx.stores.subscriptions.getByUserId("student_1");
    assert.equal(stored?.status, "pending");
  } finally {
    ctx.cleanup();
  }
});
