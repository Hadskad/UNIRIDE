const { toErrorLogFields } = require("../errorUtils");

const DEFAULT_PENDING_AGE_MS = 2 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_REVIEW_AFTER_MS = 60 * 60 * 1000;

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
    return Number(value._seconds) * 1000 + Math.trunc(Number(value._nanoseconds ?? 0) / 1e6);
  }
  const parsed = Date.parse(value.toString?.() ?? "");
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizeTransferStatus(status) {
  const normalized = status?.toString().trim().toLowerCase();
  if (!normalized) return "processing";
  if (["successful", "success", "completed", "complete"].includes(normalized)) {
    return "successful";
  }
  if (["failed", "failure", "cancelled", "canceled", "reversed"].includes(normalized)) {
    return "failed";
  }
  return "processing";
}

function readTransferFields(transfer) {
  const data = transfer && typeof transfer === "object" ? transfer : {};
  const amountObject = data.amount && typeof data.amount === "object" ? data.amount : null;
  const paymentInstruction =
    data.payment_instruction && typeof data.payment_instruction === "object"
      ? data.payment_instruction
      : {};
  const instructionAmount =
    paymentInstruction.amount && typeof paymentInstruction.amount === "object"
      ? paymentInstruction.amount
      : null;
  const amountRaw =
    amountObject?.value ?? instructionAmount?.value ?? data.amount ?? data.value;
  return {
    transferId:
      data.id?.toString?.().trim?.() ||
      data.transfer_id?.toString?.().trim?.() ||
      data.transferId?.toString?.().trim?.() ||
      null,
    reference:
      data.reference?.toString?.().trim?.() ||
      data.tx_ref?.toString?.().trim?.() ||
      data.txRef?.toString?.().trim?.() ||
      null,
    status: normalizeTransferStatus(data.status ?? data.transfer_status ?? data.state),
    amount: Number.isFinite(Number(amountRaw)) ? Number(amountRaw) : null,
    currency:
      data.currency?.toString?.().trim?.() ||
      data.destination_currency?.toString?.().trim?.() ||
      paymentInstruction.destination_currency?.toString?.().trim?.() ||
      null,
  };
}

async function processWithConcurrency(items, limit, worker) {
  const queue = Array.isArray(items) ? items.slice() : [];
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

function createWalletWithdrawalReconciler({
  wallets,
  flutterwave,
  pendingAgeMs = DEFAULT_PENDING_AGE_MS,
  reviewAfterMs = DEFAULT_REVIEW_AFTER_MS,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  const safePendingAgeMs = positiveInteger(pendingAgeMs, DEFAULT_PENDING_AGE_MS);
  const safeReviewAfterMs = positiveInteger(reviewAfterMs, DEFAULT_REVIEW_AFTER_MS);
  const safeBatchSize = positiveInteger(batchSize, DEFAULT_BATCH_SIZE);
  const safeConcurrency = positiveInteger(concurrency, DEFAULT_CONCURRENCY);

  return async function reconcileWalletWithdrawals({ logger, now = Date.now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const summary = {
      scanned: 0,
      successful: 0,
      pending: 0,
      failed: 0,
      reviewRequired: 0,
      errored: 0,
    };

    if (!wallets?.listProcessingWithdrawalsForReconciliation) {
      logger?.warn?.({
        event: "wallet_withdrawal_reconcile_skipped",
        reason: "wallet_store_missing",
      });
      return summary;
    }
    if (!flutterwave?.retrieveTransfer) {
      logger?.error?.({
        event: "wallet_withdrawal_reconcile_skipped",
        reason: "flutterwave_transfer_verifier_missing",
      });
      return summary;
    }

    const withdrawals = await wallets.listProcessingWithdrawalsForReconciliation({
      olderThan: new Date(currentNow - safePendingAgeMs),
      limit: safeBatchSize,
    });
    summary.scanned = withdrawals.length;

    await processWithConcurrency(withdrawals, safeConcurrency, async (withdrawal) => {
      try {
        const createdAtMs = timestampMillis(withdrawal.createdAt);
        if (
          createdAtMs != null &&
          currentNow - createdAtMs >= safeReviewAfterMs &&
          !withdrawal.flutterwaveTransferId
        ) {
          await wallets.markWithdrawalReview({
            withdrawalId: withdrawal.withdrawalId,
            reason: "Withdrawal remained without a provider transfer past the review window.",
          });
          summary.reviewRequired += 1;
          return;
        }

        if (!withdrawal.flutterwaveTransferId) {
          summary.pending += 1;
          return;
        }

        const transfer = await flutterwave.retrieveTransfer(withdrawal.flutterwaveTransferId, {
          idempotencyKey: withdrawal.idempotencyKey,
          traceId: withdrawal.withdrawalId,
        });
        const fields = readTransferFields(transfer);
        if (fields.status === "processing") {
          summary.pending += 1;
          return;
        }
        const result = await wallets.finalizeWithdrawal({
          withdrawalId: withdrawal.withdrawalId,
          flutterwaveReference: fields.reference ?? withdrawal.flutterwaveReference,
          providerTransferId: fields.transferId ?? withdrawal.flutterwaveTransferId,
          providerStatus: fields.status,
          amount: fields.amount ?? withdrawal.amount,
          currency: fields.currency ?? withdrawal.currency,
          failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
        });
        if (result.withdrawal?.status === "successful") summary.successful += 1;
        else if (result.withdrawal?.status === "failed") summary.failed += 1;
        else if (result.withdrawal?.status === "review_required") summary.reviewRequired += 1;
        else summary.pending += 1;
      } catch (error) {
        summary.errored += 1;
        logger?.error?.({
          event: "wallet_withdrawal_reconcile_item_failed",
          withdrawalId: withdrawal.withdrawalId,
          driverId: withdrawal.driverId,
          ...toErrorLogFields(error),
        });
      }
    });

    logger?.info?.({
      event: "wallet_withdrawal_reconcile_completed",
      ...summary,
      batchSize: safeBatchSize,
      concurrency: safeConcurrency,
    });
    return summary;
  };
}

module.exports = {
  createWalletWithdrawalReconciler,
  normalizeTransferStatus,
  readTransferFields,
  timestampMillis,
};
