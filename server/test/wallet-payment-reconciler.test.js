const assert = require("node:assert/strict");
const test = require("node:test");

const {
  createWalletPaymentReconciler,
} = require("../services/walletPaymentReconciler");

test("payment reconciler resolves committed and uncommitted stale attempts", async () => {
  const reconciled = [];
  const closed = [];
  const reconcile = createWalletPaymentReconciler({
    now: () => Date.parse("2026-07-20T10:10:00.000Z"),
    pendingAgeMs: 120_000,
    batchSize: 10,
    wallets: {
      async listStaleWalletPaymentAttempts(input) {
        assert.equal(
          input.olderThan.toISOString(),
          "2026-07-20T10:08:00.000Z"
        );
        return [
          {
            attemptId: "attempt_success",
            studentId: "student_1",
            driverId: "driver_1",
            clientRequestId: "qrpay_success_123",
            amount: 300,
          },
          {
            attemptId: "attempt_missing",
            studentId: "student_2",
            driverId: "driver_2",
            clientRequestId: "qrpay_missing_123",
            amount: 400,
          },
        ];
      },
      async closePayDriverPayment({ clientRequestId, failureCode }) {
        closed.push({ clientRequestId, failureCode });
        return clientRequestId === "qrpay_success_123"
          ? { status: "successful", txId: "wtx_qr_123" }
          : { status: "not_completed" };
      },
      async recordWalletPaymentReconciliation(input) {
        reconciled.push(input);
      },
    },
  });

  const result = await reconcile();

  assert.deepEqual(result, {
    scanned: 2,
    successful: 1,
    notCompleted: 1,
    pending: 0,
    errored: 0,
  });
  assert.equal(reconciled[0].attemptId, "attempt_success");
  assert.equal(reconciled[0].transactionId, "wtx_qr_123");
  assert.deepEqual(closed[1], {
    clientRequestId: "qrpay_missing_123",
    failureCode: "PAYMENT_NOT_COMMITTED",
  });
});

test("payment reconciler isolates a failing attempt", async () => {
  const logs = [];
  const reconcile = createWalletPaymentReconciler({
    wallets: {
      async listStaleWalletPaymentAttempts() {
        return [
          {
            attemptId: "attempt_1",
            studentId: "student_1",
            driverId: "driver_1",
            clientRequestId: "qrpay_attempt_123",
            amount: 300,
          },
        ];
      },
      async closePayDriverPayment() {
        throw new Error("temporary Firestore error");
      },
      async recordWalletPaymentReconciliation() {},
    },
  });

  const result = await reconcile({
    logger: { error: (entry) => logs.push(entry) },
  });

  assert.equal(result.errored, 1);
  assert.equal(logs[0].event, "wallet_payment_reconcile_attempt_failed");
});
