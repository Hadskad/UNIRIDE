const { confirmDeposit: confirmWalletDeposit } = require("../walletDepositConfirmation");
const { toErrorLogFields } = require("../errorUtils");

const DEFAULT_PENDING_AGE_MS = 2 * 60 * 1000;
const DEFAULT_ABANDON_AFTER_MS = 24 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 3;
const TERMINAL_FAILURE_STATUSES = new Set(["failed", "cancelled", "canceled"]);

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
}

function timestampMillis(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === "function") return value.toMillis();
  if (Number.isFinite(Number(value?._seconds))) {
    return (Number(value._seconds) * 1000) + Math.trunc(Number(value._nanoseconds ?? 0) / 1e6);
  }
  const parsed = Date.parse(value.toString?.() ?? "");
  return Number.isNaN(parsed) ? null : parsed;
}

function shouldAbandonPendingDeposit(deposit, currentNow, abandonAfterMs) {
  const createdAtMs = timestampMillis(deposit?.createdAt);
  if (createdAtMs == null) return false;
  return currentNow - createdAtMs >= abandonAfterMs;
}

function normalizedErrorText(value) {
  if (value == null) return "";
  return value.toString().trim().toLowerCase();
}

function isProviderTransactionNotFoundError(error) {
  const statusCode = Number(error?.statusCode);
  if (statusCode === 404) return true;

  const responseBody = error?.responseBody ?? {};
  const code = normalizedErrorText(
    responseBody?.error?.code ?? responseBody?.data?.code ?? responseBody?.code
  );
  const message = normalizedErrorText(
    responseBody?.error?.message ??
      responseBody?.data?.message ??
      responseBody?.message ??
      error?.message
  );

  return (
    code === "10404" ||
    code === "no tx" ||
    message.includes("no transaction") ||
    message.includes("transaction not found") ||
    message.includes("no transaction was found")
  );
}

async function processWithConcurrency(items, limit, worker) {
  const queue = Array.isArray(items) ? items.slice() : [];
  if (queue.length === 0) return;

  const workerCount = Math.max(1, Math.min(limit, queue.length));
  async function run() {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) return;
      await worker(item);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => run()));
}

async function markAbandonedOrPending({
  wallets,
  deposit,
  currentNow,
  abandonAfterMs,
  summary,
  logger,
}) {
  if (shouldAbandonPendingDeposit(deposit, currentNow, abandonAfterMs)) {
    if (typeof wallets.markDepositAbandoned !== "function") {
      summary.errored += 1;
      logger?.error?.({
        event: "wallet_deposit_reconcile_item_failed",
        txId: deposit.txId,
        txRef: deposit.txRef,
        userId: deposit.userId,
        err: "Wallet store cannot mark deposits abandoned.",
      });
      return;
    }

    let result;
    try {
      result = await wallets.markDepositAbandoned({
        txId: deposit.txId,
        failureReason: "Deposit remained pending past the reconciliation window.",
      });
    } catch (error) {
      summary.errored += 1;
      logger?.error?.({
        event: "wallet_deposit_reconcile_item_failed",
        txId: deposit.txId,
        txRef: deposit.txRef,
        userId: deposit.userId,
        ...toErrorLogFields(error),
      });
      return;
    }
    if (result?.abandoned === true) {
      summary.abandoned += 1;
      logger?.warn?.({
        event: "wallet_deposit_abandoned",
        txId: deposit.txId,
        txRef: deposit.txRef,
        userId: deposit.userId,
      });
      return;
    }

    if (result?.credited === true || result?.status === "successful") {
      summary.successful += 1;
    } else if (result?.status === "failed") {
      summary.failed += 1;
    } else if (result?.status === "review_required") {
      summary.reviewRequired += 1;
    } else {
      summary.pending += 1;
    }
    logger?.info?.({
      event: "wallet_deposit_abandon_skipped",
      txId: deposit.txId,
      txRef: deposit.txRef,
      userId: deposit.userId,
      status: result?.status ?? null,
      reason: result?.reason ?? "not_abandoned",
    });
    return;
  }

  summary.pending += 1;
}

function createWalletDepositReconciler({
  wallets,
  flutterwave,
  confirmDeposit = confirmWalletDeposit,
  pendingAgeMs = DEFAULT_PENDING_AGE_MS,
  abandonAfterMs = DEFAULT_ABANDON_AFTER_MS,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  const safePendingAgeMs = positiveInteger(pendingAgeMs, DEFAULT_PENDING_AGE_MS);
  const safeAbandonAfterMs = positiveInteger(abandonAfterMs, DEFAULT_ABANDON_AFTER_MS);
  const safeBatchSize = positiveInteger(batchSize, DEFAULT_BATCH_SIZE);
  const safeConcurrency = positiveInteger(concurrency, DEFAULT_CONCURRENCY);

  return async function reconcileWalletDeposits({ logger, now = Date.now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const summary = {
      scanned: 0,
      successful: 0,
      pending: 0,
      failed: 0,
      reviewRequired: 0,
      abandoned: 0,
      errored: 0,
    };

    if (!wallets?.listPendingDepositsForReconciliation) {
      logger?.warn?.({ event: "wallet_deposit_reconcile_skipped", reason: "wallet_store_missing" });
      return summary;
    }
    if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
      logger?.error?.({
        event: "wallet_deposit_reconcile_skipped",
        reason: "flutterwave_verifier_missing",
      });
      return summary;
    }

    const deposits = await wallets.listPendingDepositsForReconciliation({
      olderThan: new Date(currentNow - safePendingAgeMs),
      limit: safeBatchSize,
    });
    summary.scanned = deposits.length;

    await processWithConcurrency(deposits, safeConcurrency, async (deposit) => {
      try {
        const result = await confirmDeposit({
          wallets,
          flutterwave,
          txRef: deposit.txRef,
          logger,
        });

        if (result.status === "successful") {
          summary.successful += 1;
          return;
        }
        if (result.status === "review_required") {
          summary.reviewRequired += 1;
          return;
        }
        if (TERMINAL_FAILURE_STATUSES.has(result.status)) {
          summary.failed += 1;
          return;
        }

        await markAbandonedOrPending({
          wallets,
          deposit,
          currentNow,
          abandonAfterMs: safeAbandonAfterMs,
          summary,
          logger,
        });
      } catch (error) {
        if (isProviderTransactionNotFoundError(error)) {
          await markAbandonedOrPending({
            wallets,
            deposit,
            currentNow,
            abandonAfterMs: safeAbandonAfterMs,
            summary,
            logger,
          });
          return;
        }

        summary.errored += 1;
        logger?.error?.({
          event: "wallet_deposit_reconcile_item_failed",
          txId: deposit.txId,
          txRef: deposit.txRef,
          userId: deposit.userId,
          ...toErrorLogFields(error),
        });
      }
    });

    logger?.info?.({
      event: "wallet_deposit_reconcile_completed",
      ...summary,
      batchSize: safeBatchSize,
      concurrency: safeConcurrency,
    });
    return summary;
  };
}

module.exports = {
  createWalletDepositReconciler,
  isProviderTransactionNotFoundError,
  shouldAbandonPendingDeposit,
  timestampMillis,
};
