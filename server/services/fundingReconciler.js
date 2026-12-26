const { confirmDeposit: confirmWalletDeposit } = require("../walletDepositConfirmation");
const { isProviderTransactionNotFoundError } = require("./walletDepositReconciler");
const { toErrorLogFields } = require("../errorUtils");
const {
  EARLY_PAYMENT_VERIFICATION_DELAY_MS,
  FAILURE_CODES,
  REVIEW_CODES,
  REVIEW_STAGES,
} = require("../fundingStore");

const ACTIVE_RECOVERY_WINDOW_MS = 48 * 60 * 60_000;
const INITIATION_RECOVERY_WINDOW_MS = 60_000;
const INITIATION_RECOVERY_CHECKPOINTS_MS = Object.freeze([
  5_000,
  15_000,
  30_000,
  INITIATION_RECOVERY_WINDOW_MS,
]);
const PAYMENT_RECONCILIATION_TIERS = Object.freeze([
  Object.freeze({ untilMs: 2 * 60_000, retryMs: EARLY_PAYMENT_VERIFICATION_DELAY_MS }),
  Object.freeze({ untilMs: 10 * 60_000, retryMs: 60_000 }),
  Object.freeze({ untilMs: 60 * 60_000, retryMs: 5 * 60_000 }),
  Object.freeze({ untilMs: 6 * 60 * 60_000, retryMs: 15 * 60_000 }),
  Object.freeze({ untilMs: Number.POSITIVE_INFINITY, retryMs: 60 * 60_000 }),
]);

function timestampMs(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?.toDate === "function") return value.toDate().getTime();
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

async function eachWithConcurrency(items, concurrency, callback) {
  let index = 0;
  const workers = Array.from(
    { length: Math.min(Math.max(concurrency, 1), Math.max(items.length, 1)) },
    async () => {
      while (index < items.length) {
        const current = items[index++];
        await callback(current);
      }
    }
  );
  await Promise.all(workers);
}

function nextBackoff(attempts) {
  return Math.min(30 * 60_000, Math.max(30_000, 30_000 * 2 ** Math.min(attempts, 6)));
}

function paymentReconciliationDelayMs(intent, currentNow = Date.now()) {
  const instructionsCreatedAtMs =
    timestampMs(intent?.instructionsCreatedAt) ??
    timestampMs(intent?.createdAt) ??
    currentNow;
  const ageMs = Math.max(0, currentNow - instructionsCreatedAtMs);
  return PAYMENT_RECONCILIATION_TIERS.find(({ untilMs }) => ageMs < untilMs).retryMs;
}

async function applyFundingVerificationResult({
  funding,
  intent,
  result,
  currentNow = Date.now(),
  recoveryWindowMs = ACTIVE_RECOVERY_WINDOW_MS,
  pendingRetryMs,
} = {}) {
  if (!intent) return;
  if (result.status === "successful") {
    const providerTransactionId =
      result.flutterwaveTransactionId ??
      result.deposit?.flutterwaveTransactionId;
    await funding.updateIntentState({
      intentId: intent.intentId,
      status: "CREDITED",
      providerStatus: "successful",
      ...(providerTransactionId == null ? {} : { providerTransactionId }),
      creditedAmount: result.creditedAmount ?? result.paidAmount ?? result.deposit?.creditedAmount,
      reviewReason: null,
      failureReason: null,
      nextVerificationAt: null,
    });
    return;
  }
  if (result.status === "review_required") {
    await funding.updateIntentState({
      intentId: intent.intentId,
      status: "REVIEW_REQUIRED",
      providerStatus: "review_required",
      reviewReason: result.reason ?? "Provider verification requires review.",
      reviewCode: result.reviewCode ?? REVIEW_CODES.PAYMENT_DETAILS_UNSAFE,
      reviewStage: REVIEW_STAGES.POST_INSTRUCTIONS,
      nextVerificationAt: null,
    });
    return;
  }
  if (["failed", "cancelled", "canceled"].includes(result.status)) {
    await funding.updateIntentState({
      intentId: intent.intentId,
      status: "FAILED",
      providerStatus: result.status,
      failureReason: result.message ?? "Payment was not completed.",
      nextVerificationAt: null,
    });
    return;
  }
  const createdAtMs = timestampMs(intent.createdAt) ?? currentNow;
  const preInstructions =
    intent.instructionsCreatedAt == null && intent.paymentInstructions == null;
  const effectiveRecoveryWindow =
    preInstructions ? INITIATION_RECOVERY_WINDOW_MS : recoveryWindowMs;
  if (currentNow - createdAtMs >= effectiveRecoveryWindow) {
    if (preInstructions) {
      await funding.updateIntentState({
        intentId: intent.intentId,
        status: "FAILED",
        initiationState: "RECOVERY_EXHAUSTED",
        providerStatus: result.status ?? "not_found",
        failureCode: FAILURE_CODES.INITIATION_RECOVERY_EXHAUSTED,
        failureReason: "The provider initiation outcome remained unknown after recovery.",
        nextVerificationAt: null,
      });
      return;
    }
    await funding.updateIntentState({
      intentId: intent.intentId,
      status: "REVIEW_REQUIRED",
      providerStatus: result.status ?? "not_found",
      reviewReason: "Payment remained unresolved after the 48-hour recovery window.",
      reviewCode: REVIEW_CODES.PAYMENT_UNRESOLVED,
      reviewStage: REVIEW_STAGES.POST_INSTRUCTIONS,
      nextVerificationAt: null,
    });
    return;
  }
  if (preInstructions) {
    const elapsedMs = Math.max(0, currentNow - createdAtMs);
    const nextCheckpointMs =
      INITIATION_RECOVERY_CHECKPOINTS_MS.find((checkpoint) => checkpoint > elapsedMs) ??
      INITIATION_RECOVERY_WINDOW_MS;
    await funding.updateIntentState({
      intentId: intent.intentId,
      status: "INITIATING",
      initiationState: "UNKNOWN",
      providerStatus: result.status ?? "pending",
      nextVerificationAt: new Date(createdAtMs + nextCheckpointMs),
    });
    return;
  }
  const expiresAtMs = timestampMs(intent.expiresAt);
  const effectivePendingRetryMs =
    pendingRetryMs ?? paymentReconciliationDelayMs(intent, currentNow);
  await funding.updateIntentState({
    intentId: intent.intentId,
    status:
      expiresAtMs != null && expiresAtMs <= currentNow
        ? "EXPIRED_INSTRUCTIONS"
        : intent.status === "INITIATING"
          ? "INITIATING"
          : "AWAITING_PAYMENT",
    providerStatus: result.status ?? "pending",
    nextVerificationAt: new Date(currentNow + effectivePendingRetryMs),
  });
}

function createFundingReconciler({
  funding,
  wallets,
  flutterwave,
  workerId,
  batchSize = 25,
  concurrency = 4,
  recoveryWindowMs = ACTIVE_RECOVERY_WINDOW_MS,
  confirmDeposit = confirmWalletDeposit,
} = {}) {
  if (!funding) throw new Error("funding store is required.");

  async function reconcileEvent(event, summary, logger, currentNow) {
    try {
      const result = await confirmDeposit({
        wallets,
        flutterwave,
        txRef: event.txRef,
        transactionId: event.providerTransactionId,
        logger,
      });
      const intent =
        (result.deposit?.fundingIntentId
          ? await funding.getIntentForUser({
              intentId: result.deposit.fundingIntentId,
              userId: result.deposit.userId,
            })
          : null) ??
        (result.deposit?.txRef
          ? await funding.findIntentByTxRef(result.deposit.txRef)
          : null);
      await applyFundingVerificationResult({
        funding,
        intent,
        result,
        currentNow,
        recoveryWindowMs,
      });
      await funding.completeWebhookEvent({ eventId: event.eventId });
      summary.webhookProcessed += 1;
    } catch (error) {
      await funding.retryWebhookEvent({
        eventId: event.eventId,
        error,
        retryAt: new Date(currentNow + nextBackoff(Number(event.attempts ?? 0))),
      });
      summary.webhookRetried += 1;
      logger?.error?.({
        event: "funding_webhook_processing_failed",
        eventId: event.eventId,
        txRef: event.txRef ?? null,
        ...toErrorLogFields(error),
      });
    }
  }

  async function reconcileIntent(intent, summary, logger, currentNow) {
    try {
      const result = await confirmDeposit({
        wallets,
        flutterwave,
        txRef: intent.txRef,
        logger,
      });
      await applyFundingVerificationResult({
        funding,
        intent,
        result,
        currentNow,
        recoveryWindowMs,
      });
      summary.intentsProcessed += 1;
      if (result.status === "successful") summary.credited += 1;
      if (result.status === "review_required") summary.reviewRequired += 1;
    } catch (error) {
      if (isProviderTransactionNotFoundError(error)) {
        await applyFundingVerificationResult({
          funding,
          intent,
          result: { status: "pending" },
          currentNow,
          recoveryWindowMs,
        });
        summary.intentsProcessed += 1;
        return;
      }
      if (intent.instructionsCreatedAt == null && intent.paymentInstructions == null) {
        await applyFundingVerificationResult({
          funding,
          intent,
          result: { status: "pending" },
          currentNow,
          recoveryWindowMs,
        });
      } else {
        await funding.updateIntentState({
          intentId: intent.intentId,
          status: intent.status,
          providerStatus: intent.providerStatus ?? "unknown",
          nextVerificationAt: new Date(
            currentNow + paymentReconciliationDelayMs(intent, currentNow)
          ),
        });
      }
      summary.errors += 1;
      logger?.error?.({
        event: "funding_intent_reconciliation_failed",
        intentId: intent.intentId,
        txRef: intent.txRef,
        ...toErrorLogFields(error),
      });
    }
  }

  return async function reconcileFunding({ logger, now = Date.now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    const summary = {
      webhookClaimed: 0,
      webhookProcessed: 0,
      webhookRetried: 0,
      intentsClaimed: 0,
      intentsProcessed: 0,
      credited: 0,
      reviewRequired: 0,
      errors: 0,
    };
    if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
      summary.errors += 1;
      logger?.error?.({ event: "funding_reconcile_skipped", reason: "provider_missing" });
      return summary;
    }

    const events = await funding.claimDueWebhookEvents({
      workerId,
      now: () => currentNow,
      limit: batchSize,
    });
    summary.webhookClaimed = events.length;
    await eachWithConcurrency(events, concurrency, (event) =>
      reconcileEvent(event, summary, logger, currentNow)
    );

    const intents = await funding.claimDueIntents({
      workerId,
      now: () => currentNow,
      limit: batchSize,
    });
    summary.intentsClaimed = intents.length;
    await eachWithConcurrency(intents, concurrency, (intent) =>
      reconcileIntent(intent, summary, logger, currentNow)
    );
    logger?.info?.({ event: "funding_reconcile_completed", ...summary });
    return summary;
  };
}

module.exports = {
  ACTIVE_RECOVERY_WINDOW_MS,
  INITIATION_RECOVERY_CHECKPOINTS_MS,
  INITIATION_RECOVERY_WINDOW_MS,
  PAYMENT_RECONCILIATION_TIERS,
  applyFundingVerificationResult,
  createFundingReconciler,
  nextBackoff,
  paymentReconciliationDelayMs,
  timestampMs,
};
