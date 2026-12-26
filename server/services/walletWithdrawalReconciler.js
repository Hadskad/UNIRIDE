const { MAX_WHOLE_NAIRA, normalizeTransferMoney } = require("../money");
const crypto = require("node:crypto");

const { toErrorLogFields } = require("../errorUtils");
const { decryptBankAccountNumber } = require("../bankAccountCrypto");
const {
  createWithdrawalDispatchFingerprint,
} = require("../withdrawalDispatchIdentity");

const DEFAULT_PENDING_AGE_MS = 2 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 3;
const DEFAULT_REVIEW_ALERT_AGE_MS = 15 * 60 * 1000;
const RECOVERY_RETRY_DELAY_MS = 5 * 60 * 1000;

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
  if (!Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA || amount <= 0) {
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
  const normalizedMoney = normalizeTransferMoney(amountRaw, data.amountNormalization);
  const rawStatus =
    data.status?.toString?.().trim?.() ||
    data.transfer_status?.toString?.().trim?.() ||
    data.state?.toString?.().trim?.() ||
    null;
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
    rawStatus,
    status: normalizeTransferStatus(rawStatus),
    amount: normalizedMoney.amount,
    amountNormalization: normalizedMoney.normalization,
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

function isIdempotentRecoveryRetryable(error) {
  if (error?.dispatchOutcome === "outcome_unknown") return true;
  const statusCode = Number(error?.statusCode);
  return Number.isInteger(statusCode) && statusCode >= 500 && statusCode <= 599;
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
  reviewAlertAgeMs = DEFAULT_REVIEW_ALERT_AGE_MS,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
  jobMode = false,
} = {}) {
  const safePendingAgeMs = positiveInteger(pendingAgeMs, DEFAULT_PENDING_AGE_MS);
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
      recovered: 0,
      recoveryPending: 0,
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
    if (!jobMode && !flutterwave?.retrieveTransfer) {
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

    if (jobMode) {
      await processWithConcurrency(attempts, safeConcurrency, async (attempt) => {
        try {
          const withdrawal = await wallets.getWithdrawalForAdmin?.(attempt.withdrawalId);
          if (!withdrawal) {
            summary.errored += 1;
            return;
          }
          const result = await wallets.ensureWithdrawalJobForAttempt({
            withdrawal,
            attempt,
            nowMs: currentNow,
          });
          if (result.created) summary.recovered += 1;
          else summary.pending += 1;
        } catch (error) {
          summary.errored += 1;
          logger?.error?.({
            event: "wallet_withdrawal_job_backfill_failed",
            withdrawalId: attempt.withdrawalId,
            attemptId: attempt.attemptId,
            ...toErrorLogFields(error),
          });
        }
      });
      logger?.info?.({
        event: "wallet_withdrawal_job_backfill_completed",
        ...summary,
        batchSize: safeBatchSize,
      });
      return summary;
    }

    await processWithConcurrency(attempts, safeConcurrency, async (attempt) => {
      try {
        const withdrawal = await wallets.getWithdrawalForAdmin?.(attempt.withdrawalId);
        if (!withdrawal) {
          summary.reviewRequired += 1;
          return;
        }
        let effectiveAttempt = attempt;
        if (!effectiveAttempt.providerTransferId) {
          if (
            !wallets?.claimWithdrawalDispatchRecovery ||
            !wallets?.markWithdrawalDispatchRecoveryFailed ||
            !wallets?.getDriverBankAccount ||
            !wallets?.setWithdrawalTransferDispatch ||
            !flutterwave?.createDirectBankTransfer
          ) {
            await wallets.markWithdrawalReview({
              withdrawalId: withdrawal.withdrawalId,
              attemptId: effectiveAttempt.attemptId,
              reason: "Idempotent withdrawal dispatch recovery is unavailable.",
            });
            summary.reviewRequired += 1;
            return;
          }

          const claimToken = crypto.randomBytes(24).toString("hex");
          const recovery = await wallets.claimWithdrawalDispatchRecovery({
            attemptId: effectiveAttempt.attemptId,
            claimToken,
            nowMs: currentNow,
          });
          if (!recovery.claimed) {
            if (recovery.reviewRequired === true) summary.reviewRequired += 1;
            else {
              summary.pending += 1;
              summary.recoveryPending += 1;
            }
            return;
          }
          effectiveAttempt = recovery.attempt;

          try {
            const bankAccount = await wallets.getDriverBankAccount({
              driverId: withdrawal.driverId,
              bankAccountId: withdrawal.bankAccountId,
              includeSecret: true,
            });
            if (!bankAccount?.encryptedAccountNumber) {
              throw new Error("Locked withdrawal bank account is unavailable.");
            }
            const fingerprint = createWithdrawalDispatchFingerprint({
              withdrawalId: withdrawal.withdrawalId,
              attemptId: effectiveAttempt.attemptId,
              driverId: withdrawal.driverId,
              bankAccountId: withdrawal.bankAccountId,
              bankCode: bankAccount.bankCode,
              encryptedAccountNumber: bankAccount.encryptedAccountNumber,
              amountNaira: withdrawalProviderAmount(withdrawal),
              currency: withdrawal.currency,
              callbackUrl: effectiveAttempt.providerCallbackUrl,
              narration: effectiveAttempt.providerNarration,
              reference: effectiveAttempt.providerReference,
              idempotencyKey: effectiveAttempt.providerIdempotencyKey,
              traceId: effectiveAttempt.traceId,
            });
            if (fingerprint !== effectiveAttempt.dispatchPayloadFingerprint) {
              const error = new Error(
                "Locked withdrawal payload does not match its dispatch fingerprint."
              );
              error.code = "wallet/withdrawal-dispatch-identity-mismatch";
              throw error;
            }

            const replayed = await flutterwave.createDirectBankTransfer({
              accountBank: bankAccount.bankCode,
              accountNumber: decryptBankAccountNumber(
                bankAccount.encryptedAccountNumber
              ),
              amountNaira: withdrawalProviderAmount(withdrawal),
              currency: withdrawal.currency,
              callbackUrl: effectiveAttempt.providerCallbackUrl,
              narration: effectiveAttempt.providerNarration,
              reference: effectiveAttempt.providerReference,
              idempotencyKey: effectiveAttempt.providerIdempotencyKey,
              traceId: effectiveAttempt.traceId,
              meta: {
                withdrawalId: withdrawal.withdrawalId,
                driverId: withdrawal.driverId,
                attemptId: effectiveAttempt.attemptId,
              },
            });
            const replayedFields = readTransferFields(replayed);
            if (
              !replayedFields.transferId ||
              replayedFields.reference !== effectiveAttempt.providerReference ||
              Number(replayedFields.amount) !== withdrawalProviderAmount(withdrawal) ||
              replayedFields.currency !== withdrawal.currency
            ) {
              const error = new Error(
                "Recovered provider response did not match the locked withdrawal."
              );
              error.code = "wallet/withdrawal-provider-details-mismatch";
              throw error;
            }
            const dispatchUpdate = await wallets.setWithdrawalTransferDispatch({
              withdrawalId: withdrawal.withdrawalId,
              driverId: withdrawal.driverId,
              attemptId: effectiveAttempt.attemptId,
              flutterwaveTransferId: replayedFields.transferId,
              flutterwaveStatus: replayedFields.rawStatus ?? replayedFields.status,
              providerResponse: sanitizeProviderTransferData(replayed),
              recoveryClaimToken: claimToken,
            });
            if (dispatchUpdate?.updated !== true) {
              const error = new Error("Recovered transfer identity could not be persisted.");
              error.code = "wallet/withdrawal-recovery-fenced";
              throw error;
            }
            effectiveAttempt = {
              ...effectiveAttempt,
              providerTransferId: replayedFields.transferId,
              providerStatus: replayedFields.rawStatus ?? replayedFields.status,
              dispatchStatus: "sent",
            };
            summary.recovered += 1;
            logger?.info?.({
              event: "wallet_withdrawal_idempotent_dispatch_recovered",
              withdrawalId: withdrawal.withdrawalId,
              driverId: withdrawal.driverId,
              attemptId: effectiveAttempt.attemptId,
              providerTransferId: effectiveAttempt.providerTransferId,
              recoveryCount: effectiveAttempt.dispatchRecoveryCount,
            });
          } catch (recoveryError) {
            const retryable = isIdempotentRecoveryRetryable(recoveryError);
            const failure = await wallets.markWithdrawalDispatchRecoveryFailed({
              attemptId: effectiveAttempt.attemptId,
              claimToken,
              reason: retryable
                ? "Idempotent provider recovery remains temporarily unresolved."
                : "Idempotent provider recovery requires manual review.",
              retryable,
              nextRecoveryAt: new Date(currentNow + RECOVERY_RETRY_DELAY_MS),
              rawSafeProviderResponse: sanitizeProviderTransferData(
                recoveryError?.responseBody ?? null
              ),
            });
            if (failure.reviewRequired === true) summary.reviewRequired += 1;
            else {
              summary.pending += 1;
              summary.recoveryPending += 1;
            }
            logger?.warn?.({
              event: "wallet_withdrawal_idempotent_dispatch_recovery_failed",
              withdrawalId: withdrawal.withdrawalId,
              driverId: withdrawal.driverId,
              attemptId: effectiveAttempt.attemptId,
              recoveryCount: effectiveAttempt.dispatchRecoveryCount,
              retryable,
              ...toErrorLogFields(recoveryError),
            });
            return;
          }
        }

        const transfer = await flutterwave.retrieveTransfer(effectiveAttempt.providerTransferId, {
          idempotencyKey: effectiveAttempt.providerIdempotencyKey,
          traceId: effectiveAttempt.traceId,
        });
        const fields = readTransferFields(transfer);
        const providerStatus =
          fields.rawStatus?.toLowerCase() === "reversed"
            ? fields.rawStatus
            : fields.status;
        const providerDetailsMatch =
          fields.transferId === effectiveAttempt.providerTransferId &&
          fields.reference === effectiveAttempt.providerReference &&
          Number(fields.amount) === withdrawalProviderAmount(withdrawal) &&
          fields.currency === withdrawal.currency;
        if (!providerDetailsMatch) {
          await wallets.markWithdrawalReview({
            withdrawalId: withdrawal.withdrawalId,
            attemptId: effectiveAttempt.attemptId,
            reason: "Provider transfer details did not match the withdrawal attempt.",
          });
          summary.reviewRequired += 1;
          return;
        }
        if (fields.status === "processing") {
          summary.pending += 1;
          return;
        }
        await wallets.recordWithdrawalAttemptProviderStatus?.({
          attemptId: effectiveAttempt.attemptId,
          providerTransferId: fields.transferId,
          providerReference: fields.reference,
          providerStatus,
          amount: fields.amount,
          amountNormalization: fields.amountNormalization,
          currency: fields.currency,
          providerResponse: sanitizeProviderTransferData(transfer),
          failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
        });
        const result = await wallets.finalizeWithdrawal({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: effectiveAttempt.attemptId,
          flutterwaveReference: fields.reference,
          providerTransferId: fields.transferId,
          providerStatus,
          amount: fields.amount,
          amountNormalization: fields.amountNormalization,
          currency: fields.currency,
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
  isIdempotentRecoveryRetryable,
  normalizeTransferStatus,
  readTransferFields,
  sanitizeProviderTransferData,
  timestampMillis,
  withdrawalProviderAmount,
};
