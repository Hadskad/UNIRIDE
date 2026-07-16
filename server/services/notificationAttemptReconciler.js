const { toErrorLogFields } = require("../errorUtils");

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 5;
const DEFAULT_BASE_BACKOFF_MS = 60_000;
const DEFAULT_MAX_BACKOFF_MS = 15 * 60_000;
const DEFAULT_PROCESSING_LEASE_MS = 120_000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.trunc(parsed);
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

function retryDelayMs({ attemptCount, baseBackoffMs, maxBackoffMs, random = Math.random }) {
  const safeAttempt = Math.max(1, positiveInteger(attemptCount, 1));
  const exponent = Math.min(safeAttempt - 1, 10);
  const exponential = Math.min(maxBackoffMs, baseBackoffMs * (2 ** exponent));
  const jitter = Math.trunc(exponential * 0.5 * random());
  return Math.min(maxBackoffMs, exponential + jitter);
}

function normalizeAttemptTargetTokens(targetTokens) {
  if (!Array.isArray(targetTokens)) return [];
  return [...new Set(targetTokens.map((token) => (token ?? "").toString().trim()).filter(Boolean))];
}

function summarizeSendFailure(result) {
  if (result?.noTokens) {
    return {
      code: "no_tokens",
      message: "No FCM tokens are registered for this recipient.",
      transient: true,
    };
  }
  if (result?.ok === false) {
    return {
      code: result.errorCode ?? "fcm_send_failed",
      message: result.errorMessage ?? "FCM send failed.",
      transient: result.transient !== false,
    };
  }

  const failures = Array.isArray(result?.failures) ? result.failures : [];
  const transient = failures.some((failure) => failure?.transient === true);
  const first = failures[0] ?? {};
  return {
    code: first.code ?? "fcm_all_tokens_failed",
    message: first.message ?? "FCM send failed for all recipient tokens.",
    transient,
  };
}

async function processAttempt({
  attempt,
  attemptsStore,
  fcmService,
  fcmTokens,
  logger,
  workerId,
  now,
  baseBackoffMs,
  maxBackoffMs,
  random,
  summary,
}) {
  const currentNow = now();
  try {
    const expiresAt =
      attempt.expiresAt == null ? null : Number(attempt.expiresAt);
    if (expiresAt != null && Number.isFinite(expiresAt) && expiresAt <= currentNow) {
      await attemptsStore.markExpired?.({
        attemptId: attempt.id,
        workerId,
        lockToken: attempt.lockToken,
        expiredAt: currentNow,
      });
      summary.expired += 1;
      return;
    }
    const currentUserTokens =
      typeof fcmTokens?.tokensForUid === 'function'
        ? await fcmTokens.tokensForUid(attempt.recipientId)
        : attempt.targetTokens;
    const targetTokens = normalizeAttemptTargetTokens(currentUserTokens);
    const result =
      targetTokens.length > 0 && typeof fcmService.sendToTokens === "function"
        ? await fcmService.sendToTokens({
            tokens: targetTokens,
            notification: attempt.notification,
            data: attempt.data,
            android: attempt.android,
            apns: attempt.apns,
            logger,
            fcmTokens,
          })
        : await fcmService.sendToUser({
            uid: attempt.recipientId,
            notification: attempt.notification,
            data: attempt.data,
            android: attempt.android,
            apns: attempt.apns,
            logger,
            fcmTokens,
          });

    if (Number(result?.sent ?? 0) > 0) {
      await attemptsStore.markSent({
        attemptId: attempt.id,
        workerId,
        lockToken: attempt.lockToken,
        sentAt: currentNow,
      });
      summary.sent += 1;
      return;
    }

    const failure = summarizeSendFailure(result);
    const shouldRetry =
      failure.transient === true &&
      Number(attempt.attemptCount ?? 0) < Number(attempt.maxAttempts ?? 20);

    if (shouldRetry) {
      const availableAt =
        currentNow +
        retryDelayMs({
          attemptCount: attempt.attemptCount,
          baseBackoffMs,
          maxBackoffMs,
          random,
        });
      if (expiresAt != null && Number.isFinite(expiresAt) && availableAt >= expiresAt) {
        await attemptsStore.markExpired?.({
          attemptId: attempt.id,
          workerId,
          lockToken: attempt.lockToken,
          expiredAt: currentNow,
        });
        summary.expired += 1;
        return;
      }
      await attemptsStore.scheduleRetry({
        attemptId: attempt.id,
        workerId,
        lockToken: attempt.lockToken,
        availableAt,
        lastError: failure.message,
        lastErrorCode: failure.code,
        updatedAt: currentNow,
      });
      summary.retried += 1;
      logger?.warn?.({
        event: "notification_attempt_retry_scheduled",
        attemptId: attempt.id,
        recipientId: attempt.recipientId,
        notificationType: attempt.notificationType,
        rideId: attempt.rideId ?? null,
        eventType: attempt.eventType ?? null,
        attemptCount: attempt.attemptCount,
        availableAt,
        code: failure.code,
      });
      return;
    }

    await attemptsStore.markFailed({
      attemptId: attempt.id,
      workerId,
      lockToken: attempt.lockToken,
      lastError: failure.message,
      lastErrorCode: failure.code,
      updatedAt: currentNow,
    });
    summary.failed += 1;
  } catch (error) {
    const availableAt =
      currentNow +
      retryDelayMs({
        attemptCount: attempt.attemptCount,
        baseBackoffMs,
        maxBackoffMs,
        random,
      });
    const retryResult = await attemptsStore.scheduleRetry({
      attemptId: attempt.id,
      workerId,
      lockToken: attempt.lockToken,
      availableAt,
      lastError: error?.message ?? String(error),
      lastErrorCode: error?.code ?? "notification_attempt_exception",
      updatedAt: currentNow,
    });
    if (retryResult?.ok === true) {
      summary.retried += 1;
    } else {
      await attemptsStore.markFailed({
        attemptId: attempt.id,
        workerId,
        lockToken: attempt.lockToken,
        lastError: error?.message ?? String(error),
        lastErrorCode: error?.code ?? "notification_attempt_exception",
        updatedAt: currentNow,
      });
      summary.failed += 1;
    }
    logger?.warn?.({
      event: "notification_attempt_processing_failed",
      attemptId: attempt.id,
      recipientId: attempt.recipientId,
      ...toErrorLogFields(error),
    });
  }
}

async function processNotificationAttempt({
  attempt,
  attemptsStore,
  fcmService,
  fcmTokens,
  logger,
  workerId,
  now = Date.now,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  random = Math.random,
} = {}) {
  const summary = {
    sent: 0,
    retried: 0,
    failed: 0,
    expired: 0,
  };

  if (!attempt || !attemptsStore || (!fcmService?.sendToUser && !fcmService?.sendToTokens)) {
    return summary;
  }

  const safeBaseBackoffMs = positiveInteger(baseBackoffMs, DEFAULT_BASE_BACKOFF_MS);
  const safeMaxBackoffMs = Math.max(
    safeBaseBackoffMs,
    positiveInteger(maxBackoffMs, DEFAULT_MAX_BACKOFF_MS)
  );

  await processAttempt({
    attempt,
    attemptsStore,
    fcmService,
    fcmTokens,
    logger,
    workerId,
    now,
    baseBackoffMs: safeBaseBackoffMs,
    maxBackoffMs: safeMaxBackoffMs,
    random,
    summary,
  });

  return summary;
}

function createNotificationAttemptReconciler({
  fcmService,
  fcmTokens,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
  processingLeaseMs = DEFAULT_PROCESSING_LEASE_MS,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  random = Math.random,
} = {}) {
  const safeBatchSize = positiveInteger(batchSize, DEFAULT_BATCH_SIZE);
  const safeConcurrency = positiveInteger(concurrency, DEFAULT_CONCURRENCY);
  const safeProcessingLeaseMs = positiveInteger(processingLeaseMs, DEFAULT_PROCESSING_LEASE_MS);
  const safeBaseBackoffMs = positiveInteger(baseBackoffMs, DEFAULT_BASE_BACKOFF_MS);
  const safeMaxBackoffMs = Math.max(
    safeBaseBackoffMs,
    positiveInteger(maxBackoffMs, DEFAULT_MAX_BACKOFF_MS)
  );

  return async function reconcileNotificationAttempts({ stores, logger, workerId, now = Date.now } = {}) {
    const attemptsStore = stores?.workflow?.notificationAttempts;
    const summary = {
      claimed: 0,
      sent: 0,
      retried: 0,
      failed: 0,
      expired: 0,
      errored: 0,
    };

    if (!attemptsStore?.claimDue) {
      return summary;
    }
    if (!fcmService?.sendToUser && !fcmService?.sendToTokens) {
      logger?.warn?.({
        event: "notification_attempt_reconcile_skipped",
        reason: "fcm_service_missing",
      });
      return summary;
    }

    const currentNow = now();
    const claimed = await attemptsStore.claimDue({
      workerId,
      now: currentNow,
      limit: safeBatchSize,
      processingLeaseMs: safeProcessingLeaseMs,
    });
    summary.claimed = claimed.length;

    await processWithConcurrency(claimed, safeConcurrency, async (attempt) => {
      await processAttempt({
        attempt,
        attemptsStore,
        fcmService,
        fcmTokens,
        logger,
        workerId,
        now,
        baseBackoffMs: safeBaseBackoffMs,
        maxBackoffMs: safeMaxBackoffMs,
        random,
        summary,
      });
    });

    return summary;
  };
}

module.exports = {
  createNotificationAttemptReconciler,
  processNotificationAttempt,
  retryDelayMs,
};
