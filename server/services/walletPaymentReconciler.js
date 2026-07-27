const DEFAULT_PENDING_AGE_MS = 120_000;
const DEFAULT_BATCH_SIZE = 25;

function positiveInteger(value, fallback, fieldName) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    if (value == null) return fallback;
    throw new Error(`${fieldName} must be a positive integer.`);
  }
  return parsed;
}

function createWalletPaymentReconciler({
  wallets,
  pendingAgeMs = DEFAULT_PENDING_AGE_MS,
  batchSize = DEFAULT_BATCH_SIZE,
  now = Date.now,
} = {}) {
  const safePendingAgeMs = positiveInteger(
    pendingAgeMs,
    DEFAULT_PENDING_AGE_MS,
    "pendingAgeMs"
  );
  const safeBatchSize = positiveInteger(
    batchSize,
    DEFAULT_BATCH_SIZE,
    "batchSize"
  );

  return async function reconcileWalletPayments({ logger } = {}) {
    const result = {
      scanned: 0,
      successful: 0,
      notCompleted: 0,
      pending: 0,
      errored: 0,
    };
    if (
      !wallets?.listStaleWalletPaymentAttempts ||
      !wallets?.getPayDriverPaymentStatus ||
      !wallets?.markWalletPaymentAttemptFailed ||
      !wallets?.recordWalletPaymentReconciliation
    ) {
      logger?.error?.({ event: "wallet_payment_reconciler_store_missing" });
      result.errored = 1;
      return result;
    }

    const attempts = await wallets.listStaleWalletPaymentAttempts({
      olderThan: new Date(now() - safePendingAgeMs),
      limit: safeBatchSize,
    });
    result.scanned = attempts.length;

    for (const attempt of attempts) {
      try {
        const status = await wallets.getPayDriverPaymentStatus({
          studentId: attempt.studentId,
          clientRequestId: attempt.clientRequestId,
          driverId: attempt.driverId,
          amount: attempt.amount,
        });
        if (status.status === "successful") {
          await wallets.recordWalletPaymentReconciliation({
            attemptId: attempt.attemptId,
            adminId: "system",
            resolutionBucket: "recovered_successful",
            status: "successful",
            transactionId: status.txId,
          });
          result.successful += 1;
          continue;
        }
        if (status.status === "not_found") {
          await wallets.markWalletPaymentAttemptFailed({
            studentId: attempt.studentId,
            clientRequestId: attempt.clientRequestId,
            failureCode: "PAYMENT_NOT_COMMITTED",
            failureMessage:
              "No committed wallet payment was found after the reconciliation window.",
          });
          result.notCompleted += 1;
          continue;
        }
        result.pending += 1;
      } catch (error) {
        result.errored += 1;
        logger?.error?.({
          event: "wallet_payment_reconcile_attempt_failed",
          attemptId: attempt.attemptId,
          err: String(error),
        });
      }
    }
    return result;
  };
}

module.exports = {
  DEFAULT_BATCH_SIZE,
  DEFAULT_PENDING_AGE_MS,
  createWalletPaymentReconciler,
};
