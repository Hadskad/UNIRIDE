const { toErrorLogFields } = require("../errorUtils");
const { decryptBankAccountNumber } = require("../bankAccountCrypto");

const DEFAULT_PENDING_AGE_MS = 2 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_REVIEW_AFTER_MS = 60 * 60 * 1000;
const DEFAULT_REVIEW_ALERT_AGE_MS = 15 * 60 * 1000;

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

function withdrawalProviderAmount(withdrawal) {
  const amount = Number(withdrawal?.netAmount ?? withdrawal?.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Withdrawal provider amount is invalid.");
  }
  return amount;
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

function sanitizeProviderTransferData(value) {
  if (Array.isArray(value)) return value.map((item) => sanitizeProviderTransferData(item));
  if (value == null || typeof value !== "object") return value;
  const safe = {};
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    safe[key] =
      normalized.includes("account_number") ||
      normalized.includes("accountnumber") ||
      normalized.includes("authorization") ||
      normalized.includes("secret")
        ? "[redacted]"
        : sanitizeProviderTransferData(entry);
  }
  return safe;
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
  reviewAlertAgeMs = DEFAULT_REVIEW_ALERT_AGE_MS,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
} = {}) {
  const safePendingAgeMs = positiveInteger(pendingAgeMs, DEFAULT_PENDING_AGE_MS);
  const safeReviewAfterMs = positiveInteger(reviewAfterMs, DEFAULT_REVIEW_AFTER_MS);
  const safeReviewAlertAgeMs = positiveInteger(
    reviewAlertAgeMs,
    DEFAULT_REVIEW_ALERT_AGE_MS
  );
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
      reviewAlerts: 0,
      errored: 0,
    };

    if (!wallets?.listProcessingWithdrawalAttemptsForReconciliation) {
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

    const attempts = await wallets.listProcessingWithdrawalAttemptsForReconciliation({
      olderThan: new Date(currentNow - safePendingAgeMs),
      limit: safeBatchSize,
    });
    summary.scanned = attempts.length;

    if (wallets?.listReviewRequiredWithdrawalsForAlert) {
      const staleReviewWithdrawals = await wallets.listReviewRequiredWithdrawalsForAlert({
        olderThan: new Date(currentNow - safeReviewAlertAgeMs),
        limit: safeBatchSize,
      });
      summary.reviewAlerts = staleReviewWithdrawals.length;
      for (const withdrawal of staleReviewWithdrawals) {
        logger?.warn?.({
          event: "wallet_withdrawal_review_required_sla_breached",
          withdrawalId: withdrawal.withdrawalId,
          driverId: withdrawal.driverId,
          status: withdrawal.status,
          activeAttemptId: withdrawal.activeAttemptId,
          reviewReason: withdrawal.reviewReason,
          updatedAt: withdrawal.updatedAt,
        });
      }
    }

    await processWithConcurrency(attempts, safeConcurrency, async (attempt) => {
      try {
        const withdrawal = await wallets.getWithdrawalForAdmin?.(attempt.withdrawalId);
        if (!withdrawal) {
          summary.reviewRequired += 1;
          return;
        }
        let effectiveAttempt = attempt;
        if (
          !effectiveAttempt.providerTransferId &&
          ["pending", "dispatch_started", "dispatch_unknown"].includes(
            effectiveAttempt.dispatchStatus
          ) &&
          effectiveAttempt.providerTransport === "fly_gateway_v1" &&
          wallets?.claimWithdrawalDispatchRecovery &&
          wallets?.getDriverBankAccount &&
          wallets?.setWithdrawalTransferDispatch &&
          flutterwave?.createDirectBankTransfer
        ) {
          const recovery = await wallets.claimWithdrawalDispatchRecovery({
            attemptId: effectiveAttempt.attemptId,
          });
          if (recovery.claimed) {
            const bankAccount = await wallets.getDriverBankAccount({
              driverId: withdrawal.driverId,
              bankAccountId: withdrawal.bankAccountId,
              includeSecret: true,
            });
            if (!bankAccount?.encryptedAccountNumber) {
              await wallets.markWithdrawalReview?.({
                withdrawalId: withdrawal.withdrawalId,
                reason: "Ambiguous dispatch could not be recovered because the bank account is unavailable.",
              });
              summary.reviewRequired += 1;
              return;
            }
            try {
              const replayed = await flutterwave.createDirectBankTransfer({
                accountBank: bankAccount.bankCode,
                accountNumber: decryptBankAccountNumber(bankAccount.encryptedAccountNumber),
                amountNaira: withdrawalProviderAmount(withdrawal),
                currency: withdrawal.currency,
                narration: "DigiCamp Driver Withdrawal",
                reference: effectiveAttempt.providerReference,
                idempotencyKey: effectiveAttempt.providerIdempotencyKey,
                traceId: effectiveAttempt.traceId,
                meta: {
                  withdrawalId: withdrawal.withdrawalId,
                  attemptId: effectiveAttempt.attemptId,
                },
              });
              const replayedFields = readTransferFields(replayed);
              if (!replayedFields.transferId) {
                throw new Error("Recovered transfer did not include a provider transfer ID.");
              }
              const dispatchUpdate = await wallets.setWithdrawalTransferDispatch({
                withdrawalId: withdrawal.withdrawalId,
                driverId: withdrawal.driverId,
                attemptId: effectiveAttempt.attemptId,
                flutterwaveTransferId: replayedFields.transferId,
                flutterwaveStatus: replayedFields.status,
                providerResponse: sanitizeProviderTransferData(replayed),
                allowClaimedRecovery: true,
              });
              if (dispatchUpdate?.updated !== true) {
                throw new Error("Recovered transfer identity could not be persisted.");
              }
              effectiveAttempt = {
                ...effectiveAttempt,
                providerTransferId: replayedFields.transferId,
                providerReference:
                  replayedFields.reference ?? effectiveAttempt.providerReference,
                providerStatus: replayedFields.status,
                dispatchStatus: "sent",
                dispatchRecoveryCount: 1,
              };
              logger?.warn?.({
                event: "wallet_withdrawal_ambiguous_dispatch_recovered",
                withdrawalId: withdrawal.withdrawalId,
                driverId: withdrawal.driverId,
                attemptId: effectiveAttempt.attemptId,
                providerTransferId: effectiveAttempt.providerTransferId,
              });
            } catch (recoveryError) {
              await wallets.markWithdrawalReview?.({
                withdrawalId: withdrawal.withdrawalId,
                reason: "Ambiguous transfer dispatch remained unresolved after one idempotent recovery replay.",
              });
              logger?.error?.({
                event: "wallet_withdrawal_ambiguous_dispatch_recovery_failed",
                withdrawalId: withdrawal.withdrawalId,
                driverId: withdrawal.driverId,
                attemptId: effectiveAttempt.attemptId,
                ...toErrorLogFields(recoveryError),
              });
              summary.reviewRequired += 1;
              return;
            }
          } else {
            effectiveAttempt = recovery.attempt ?? effectiveAttempt;
          }
        }

        const createdAtMs = timestampMillis(effectiveAttempt.createdAt ?? withdrawal.createdAt);
        if (
          createdAtMs != null &&
          currentNow - createdAtMs >= safeReviewAfterMs &&
          !effectiveAttempt.providerTransferId
        ) {
          await wallets.markWithdrawalReview({
            withdrawalId: withdrawal.withdrawalId,
            reason: "Withdrawal remained without a provider transfer past the review window.",
          });
          summary.reviewRequired += 1;
          return;
        }

        if (!effectiveAttempt.providerTransferId) {
          summary.pending += 1;
          return;
        }

        const transfer = await flutterwave.retrieveTransfer(effectiveAttempt.providerTransferId, {
          idempotencyKey: effectiveAttempt.providerIdempotencyKey,
          traceId: effectiveAttempt.traceId,
        });
        const fields = readTransferFields(transfer);
        if (fields.status === "processing") {
          summary.pending += 1;
          return;
        }
        await wallets.recordWithdrawalAttemptProviderStatus?.({
          attemptId: effectiveAttempt.attemptId,
          providerTransferId: fields.transferId ?? effectiveAttempt.providerTransferId,
          providerReference: fields.reference ?? effectiveAttempt.providerReference,
          providerStatus: fields.status,
          amount: fields.amount ?? withdrawalProviderAmount(withdrawal),
          currency: fields.currency ?? withdrawal.currency,
          providerResponse: sanitizeProviderTransferData(transfer),
          failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
        });
        const result = await wallets.finalizeWithdrawal({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: effectiveAttempt.attemptId,
          flutterwaveReference: fields.reference ?? effectiveAttempt.providerReference,
          providerTransferId: fields.transferId ?? effectiveAttempt.providerTransferId,
          providerStatus: fields.status,
          amount: fields.amount ?? withdrawalProviderAmount(withdrawal),
          currency: fields.currency ?? withdrawal.currency,
          failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
        });
        if (result.activeWithdrawalMarkerMismatch === true) {
          logger?.error?.({
            event: "wallet_active_withdrawal_marker_mismatch",
            withdrawalId: withdrawal.withdrawalId,
            driverId: withdrawal.driverId,
            source: "withdrawal_reconciler",
          });
        }
        if (result.withdrawal?.status === "successful") summary.successful += 1;
        else if (result.withdrawal?.status === "failed") summary.failed += 1;
        else if (result.withdrawal?.status === "review_required") summary.reviewRequired += 1;
        else summary.pending += 1;
      } catch (error) {
        summary.errored += 1;
        logger?.error?.({
          event: "wallet_withdrawal_reconcile_item_failed",
          withdrawalId: attempt.withdrawalId,
          driverId: attempt.driverId,
          attemptId: attempt.attemptId,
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
