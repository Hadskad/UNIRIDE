const crypto = require("node:crypto");

const { decryptBankAccountNumber } = require("../bankAccountCrypto");
const { toErrorLogFields } = require("../errorUtils");
const {
  createWithdrawalDispatchFingerprint,
} = require("../withdrawalDispatchIdentity");
const {
  readTransferFields,
  sanitizeProviderTransferData,
  withdrawalProviderAmount,
} = require("./walletWithdrawalReconciler");

const DEFAULT_BATCH_SIZE = 25;
const DEFAULT_CONCURRENCY = 4;
const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_IDLE_MS = 1_000;
const DEFAULT_HEARTBEAT_MS = 30_000;
const MAX_BACKOFF_MS = 5 * 60 * 1000;
const RECOVERY_RETRY_CAPS_MS = Object.freeze([
  5_000,
  15_000,
  30_000,
  60_000,
  120_000,
  300_000,
]);
const STALLED_RECOVERY_DELAY_MS = 30 * 60 * 1000;
const RECOVERY_WARNING_AGE_MS = 10 * 60 * 1000;
const RECOVERY_CRITICAL_AGE_MS = 60 * 60 * 1000;

function positiveInteger(value, fallback, minimum = 1) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(attemptCount, phase, random = Math.random) {
  const base = phase === "verify" ? 10_000 : 2_000;
  const exponent = Math.min(Math.max(Number(attemptCount ?? 1) - 1, 0), 8);
  const raw = Math.min(MAX_BACKOFF_MS, base * 2 ** exponent);
  const jitter = 0.8 + Math.max(0, Math.min(1, Number(random()))) * 0.4;
  return Math.max(1_000, Math.trunc(raw * jitter));
}

function recoveryRetryDelayMs(attemptCount, random = Math.random, retryAfterMs = null) {
  const index = Math.max(
    0,
    Math.min(RECOVERY_RETRY_CAPS_MS.length - 1, Number(attemptCount ?? 1) - 1)
  );
  const cap = RECOVERY_RETRY_CAPS_MS[index];
  const jittered = Math.max(
    1_000,
    Math.floor(Math.max(0, Math.min(1, Number(random()))) * cap)
  );
  const providerDelay = Number(retryAfterMs);
  return Number.isFinite(providerDelay) && providerDelay > 0
    ? Math.max(jittered, Math.min(providerDelay, MAX_BACKOFF_MS))
    : jittered;
}

function timestampMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isTerminalWithdrawal(withdrawal) {
  return (
    withdrawal?.status === "successful" ||
    (["failed", "reversed"].includes(withdrawal?.status) && withdrawal?.reversedAt != null)
  );
}

function isDeterministicNotSent(error) {
  if (!["not_sent", "provider_rejected"].includes(error?.dispatchOutcome)) return false;
  if (error?.retryable === false) return true;
  const statusCode = Number(error?.statusCode);
  return Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 500 && statusCode !== 429;
}

function isRetryableDefinitelyNotSent(error) {
  return error?.dispatchOutcome === "not_sent" && error?.retryable !== false;
}

function contradictionCode(error) {
  if (error?.code === "wallet/withdrawal-dispatch-identity-mismatch") {
    return "DISPATCH_PAYLOAD_FINGERPRINT_MISMATCH";
  }
  if (error?.code === "IDEMPOTENCY_PAYLOAD_MISMATCH") {
    return "PROVIDER_IDEMPOTENCY_MISMATCH";
  }
  if (error?.code === "RECOVERY_JOURNAL_ENTRY_MISSING") {
    return "RECOVERY_JOURNAL_ENTRY_MISSING";
  }
  if (error?.code === "REPLAYED_REQUEST") {
    return "GATEWAY_REQUEST_REPLAY_CONTRADICTION";
  }
  if (
    error?.code === "wallet/withdrawal-provider-details-mismatch" ||
    error?.code === "wallet/withdrawal-provider-identity-mismatch" ||
    error?.code === "PROVIDER_IDENTITY_MISMATCH"
  ) {
    return "PROVIDER_IDENTITY_MISMATCH";
  }
  return null;
}

async function processWithConcurrency(items, concurrency, worker) {
  const queue = items.slice();
  const count = Math.min(concurrency, queue.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (queue.length > 0) {
        const item = queue.shift();
        if (item) await worker(item);
      }
    })
  );
}

function createWalletWithdrawalJobRunner({
  wallets,
  flutterwave,
  logger,
  workerId,
  batchSize = DEFAULT_BATCH_SIZE,
  concurrency = DEFAULT_CONCURRENCY,
  leaseMs = DEFAULT_LEASE_MS,
  idleMs = DEFAULT_IDLE_MS,
  heartbeatMs = DEFAULT_HEARTBEAT_MS,
  now = Date.now,
  random = Math.random,
  submissionsPaused = false,
  ambiguousRecoveryEnabled = false,
  randomToken = () => crypto.randomBytes(18).toString("hex"),
} = {}) {
  if (!wallets?.claimDueWithdrawalJobs) {
    throw new Error("Withdrawal job store is unavailable.");
  }
  if (!wallets?.renewWithdrawalJobLease) {
    throw new Error("Withdrawal job lease renewal is unavailable.");
  }
  if (!wallets?.releaseWithdrawalDispatchForRetry) {
    throw new Error("Withdrawal dispatch retry store is unavailable.");
  }
  if (!flutterwave?.createDirectBankTransfer || !flutterwave?.retrieveTransfer) {
    throw new Error("Withdrawal provider is unavailable.");
  }
  const id = workerId?.toString().trim();
  if (!id) throw new Error("workerId is required.");
  const safeBatchSize = positiveInteger(batchSize, DEFAULT_BATCH_SIZE);
  const safeConcurrency = positiveInteger(concurrency, DEFAULT_CONCURRENCY);
  const safeLeaseMs = positiveInteger(leaseMs, DEFAULT_LEASE_MS, 10_000);
  const safeIdleMs = positiveInteger(idleMs, DEFAULT_IDLE_MS, 100);
  const safeHeartbeatMs = positiveInteger(heartbeatMs, DEFAULT_HEARTBEAT_MS, 1_000);
  let stopping = false;
  let lastHeartbeatAt = 0;
  let lastGatewayReady = false;

  async function markReview(job, reason, code, evidence = null) {
    await wallets.markWithdrawalReview({
      withdrawalId: job.withdrawalId,
      attemptId: job.attemptId,
      reason,
      reviewCode: code,
      reviewSource: "withdrawal_job_runner",
      reviewEvidence: evidence,
    });
    await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
  }

  async function reschedule(job, phase, error, explicitDelayMs = null) {
    const delay = explicitDelayMs ?? retryDelayMs(job.attemptCount, phase, random);
    await wallets.rescheduleWithdrawalJob({
      jobId: job.jobId,
      leaseToken: job.leaseToken,
      phase,
      nextAttemptAt: new Date(now() + delay),
      errorClass: error?.code ?? error?.name ?? "temporary_error",
      errorMessage: error?.message ?? "Withdrawal processing is temporarily delayed.",
    });
  }

  async function validateDispatchIdentity(withdrawal, attempt, bankAccount) {
    const fingerprint = createWithdrawalDispatchFingerprint({
      withdrawalId: withdrawal.withdrawalId,
      attemptId: attempt.attemptId,
      driverId: withdrawal.driverId,
      bankAccountId: withdrawal.bankAccountId,
      bankCode: bankAccount.bankCode,
      encryptedAccountNumber: bankAccount.encryptedAccountNumber,
      amountNaira: withdrawalProviderAmount(withdrawal),
      currency: withdrawal.currency,
      callbackUrl: attempt.providerCallbackUrl,
      narration: attempt.providerNarration,
      reference: attempt.providerReference,
      idempotencyKey: attempt.providerIdempotencyKey,
      traceId: attempt.traceId,
    });
    if (fingerprint !== attempt.dispatchPayloadFingerprint) {
      const error = new Error("Locked withdrawal payload does not match its dispatch fingerprint.");
      error.code = "wallet/withdrawal-dispatch-identity-mismatch";
      throw error;
    }
  }

  async function dispatch(job, withdrawal, initialAttempt) {
    let attempt = initialAttempt;
    if (attempt.providerTransferId) {
      await wallets.advanceWithdrawalJobToVerification({
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        nextAttemptAt: new Date(now()),
      });
      return "advanced";
    }
    if (attempt.dispatchStatus === "failed_before_provider") {
      try {
        await wallets.reverseWithdrawalPending({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: attempt.attemptId,
          reason: "Transfer was rejected before it reached the provider.",
          failureReason: "Withdrawal could not be sent. Funds were returned to wallet.",
        });
        await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
        return "reversed";
      } catch (error) {
        await reschedule(job, "dispatch", error);
        return "rescheduled";
      }
    }

    let recoveryClaimToken = null;
    let recoveryWasStalled = false;
    if (attempt.dispatchStatus === "pending") {
      if (submissionsPaused) {
        await reschedule(job, "dispatch", new Error("Payout submissions are paused."), 30_000);
        return "rescheduled";
      }
      attempt = await wallets.markWithdrawalDispatchStarted({
        withdrawalId: withdrawal.withdrawalId,
        driverId: withdrawal.driverId,
        attemptId: attempt.attemptId,
      });
    } else {
      if (!flutterwave.replayDirectBankTransfer) {
        await markReview(job, "Verify the original provider transfer reference.", "DISPATCH_REPLAY_UNRESOLVED");
        return "review_required";
      }
      if (attempt.dispatchStatus === "dispatch_started") {
        await wallets.markWithdrawalAttemptDispatchFailed({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: attempt.attemptId,
          reason: "The prior provider dispatch outcome is unknown and is being recovered.",
          beforeProvider: false,
        });
      }
      recoveryWasStalled =
        attempt.dispatchStatus === "dispatch_recovery_stalled" ||
        attempt.dispatchRecoveryStalledAt != null;
      recoveryClaimToken = job.leaseToken;
      const recovery = await wallets.claimWithdrawalDispatchRecovery({
        attemptId: attempt.attemptId,
        claimToken: recoveryClaimToken,
        nowMs: now(),
      });
      if (!recovery.claimed) {
        if (recovery.reviewRequired) {
          await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
          return "review_required";
        }
        await reschedule(job, "dispatch", new Error(`Dispatch recovery ${recovery.reason}.`), 30_000);
        return "rescheduled";
      }
      attempt = recovery.attempt;
    }

    try {
      const bankAccount = await wallets.getDriverBankAccount({
        driverId: withdrawal.driverId,
        bankAccountId: withdrawal.bankAccountId,
        includeSecret: true,
      });
      if (!bankAccount?.encryptedAccountNumber) {
        const error = new Error("Locked withdrawal bank account is unavailable.");
        error.code = "wallet/withdrawal-dispatch-identity-mismatch";
        throw error;
      }
      await validateDispatchIdentity(withdrawal, attempt, bankAccount);
      const dispatchInput = {
        accountBank: bankAccount.bankCode,
        accountNumber: decryptBankAccountNumber(bankAccount.encryptedAccountNumber),
        amountNaira: withdrawalProviderAmount(withdrawal),
        currency: withdrawal.currency,
        callbackUrl: attempt.providerCallbackUrl,
        narration: attempt.providerNarration,
        reference: attempt.providerReference,
        idempotencyKey: attempt.providerIdempotencyKey,
        traceId: attempt.traceId,
        meta: {
          withdrawalId: withdrawal.withdrawalId,
          driverId: withdrawal.driverId,
          attemptId: attempt.attemptId,
        },
      };
      let providerTransfer;
      let recoverySource = null;
      if (recoveryClaimToken && attempt.candidateProviderTransferId) {
        recoverySource = "webhook_candidate";
        providerTransfer = await flutterwave.retrieveTransfer(
          attempt.candidateProviderTransferId,
          {
            idempotencyKey: attempt.providerIdempotencyKey,
            traceId: attempt.traceId,
          }
        );
      } else if (
        recoveryClaimToken &&
        ambiguousRecoveryEnabled &&
        !recoveryWasStalled &&
        typeof flutterwave.recoverDirectBankTransfer === "function"
      ) {
        recoverySource = "provider_idempotency";
        providerTransfer = await flutterwave.recoverDirectBankTransfer(dispatchInput);
      } else {
        recoverySource = recoveryClaimToken ? "journal_replay" : "initial_dispatch";
        const submit = recoveryClaimToken
          ? flutterwave.replayDirectBankTransfer
          : flutterwave.createDirectBankTransfer;
        providerTransfer = await submit(dispatchInput);
      }
      const fields = readTransferFields(providerTransfer);
      if (!fields.transferId || !fields.reference) {
        const error = new Error("Provider response is missing transfer identity fields.");
        error.code = "PROVIDER_INCOMPLETE_RESPONSE";
        throw error;
      }
      if (recoveryClaimToken && (fields.amount == null || !fields.currency)) {
        const error = new Error(
          "Recovered provider response is missing amount or currency identity."
        );
        error.code = "PROVIDER_INCOMPLETE_RESPONSE";
        throw error;
      }
      if (
        (recoverySource === "webhook_candidate" &&
          fields.transferId !== attempt.candidateProviderTransferId) ||
        fields.reference !== attempt.providerReference ||
        (fields.amount != null && fields.amount !== withdrawalProviderAmount(withdrawal)) ||
        (fields.currency && fields.currency !== withdrawal.currency)
      ) {
        const error = new Error("Provider response did not match the locked withdrawal.");
        error.code = "wallet/withdrawal-provider-details-mismatch";
        throw error;
      }
      const persisted = await wallets.setWithdrawalTransferDispatch({
        withdrawalId: withdrawal.withdrawalId,
        driverId: withdrawal.driverId,
        attemptId: attempt.attemptId,
        flutterwaveTransferId: fields.transferId,
        flutterwaveStatus: fields.rawStatus ?? fields.status,
        providerResponse: sanitizeProviderTransferData(providerTransfer),
        recoveryClaimToken,
      });
      if (persisted?.updated !== true) {
        const error = new Error(
          persisted?.conflict === true
            ? "Provider transfer identity conflicts with the persisted transfer."
            : "The withdrawal dispatch claim was superseded before persistence."
        );
        error.code =
          persisted?.conflict === true
            ? "wallet/withdrawal-provider-identity-mismatch"
            : "wallet/withdrawal-dispatch-claim-lost";
        throw error;
      }
      await wallets.advanceWithdrawalJobToVerification({
        jobId: job.jobId,
        leaseToken: job.leaseToken,
        nextAttemptAt: new Date(now()),
      });
      logger?.info?.({
        event: "wallet_withdrawal_job_dispatched",
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        providerTransferId: fields.transferId,
        recoverySource,
      });
      return "dispatched";
    } catch (error) {
      const code = contradictionCode(error);
      if (code) {
        await markReview(job, error.message, code, {
          attemptId: attempt.attemptId,
          providerReference: attempt.providerReference,
        });
        return "review_required";
      }
      if (recoveryClaimToken) {
        const durableProviderRejection =
          isDeterministicNotSent(error) &&
          error?.dispatchOutcome === "provider_rejected" &&
          (error?.recoveryProven === true ||
            error?.responseBody?.replayed === true ||
            error?.responseBody?.error?.recoveryProven === true);
        // Once the provider's confirmed idempotency window has closed, never
        // resume money-moving POST recovery merely because a later read-only
        // journal lookup was still unresolved. The stalled state is durable;
        // only webhook/provider identity evidence or an operator can resolve it.
        const stalled =
          recoveryWasStalled || error?.code === "RECOVERY_WINDOW_EXPIRED";
        // A PROVIDER_REJECTED gateway response is written to the durable
        // journal before it is returned. Other non-sent recovery errors can
        // reflect correctable gateway configuration drift, so keep them
        // processing while the original provider outcome remains unknown.
        const retryable = !durableProviderRejection;
        const delayMs = stalled
          ? STALLED_RECOVERY_DELAY_MS
          : recoveryRetryDelayMs(
              attempt.dispatchRecoveryCount ?? job.attemptCount,
              random,
              error?.retryAfterMs
            );
        const failure = await wallets.markWithdrawalDispatchRecoveryFailed({
          attemptId: attempt.attemptId,
          claimToken: recoveryClaimToken,
          reason: retryable
            ? "Provider dispatch recovery remains temporarily unresolved."
            : "Payout gateway durably recorded the provider rejection.",
          retryable,
          definitivelyRejected: durableProviderRejection,
          stalled,
          nextRecoveryAt: new Date(now() + delayMs),
          rawSafeProviderResponse: sanitizeProviderTransferData(error?.responseBody ?? null),
        });
        if (failure.safeToReverse) {
          try {
            await wallets.reverseWithdrawalPending({
              withdrawalId: withdrawal.withdrawalId,
              attemptId: attempt.attemptId,
              reason: "The payout gateway durably recorded the provider rejection.",
              failureReason: "Withdrawal could not be sent. Funds were returned to wallet.",
            });
            await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
            return "reversed";
          } catch (reverseError) {
            await reschedule(job, "dispatch", reverseError);
            return "rescheduled";
          }
        }
        if (failure.reviewRequired) {
          await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
          return "review_required";
        }
        await reschedule(job, "dispatch", error, delayMs);
        return "rescheduled";
      }
      if (isRetryableDefinitelyNotSent(error)) {
        await wallets.releaseWithdrawalDispatchForRetry({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: attempt.attemptId,
          reason: "Transfer dispatch was not sent and will be retried.",
          rawSafeProviderResponse: sanitizeProviderTransferData(
            error?.responseBody ?? null
          ),
        });
        await reschedule(job, "dispatch", error);
        return "rescheduled";
      }
      await wallets.markWithdrawalAttemptDispatchFailed({
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        reason: "Transfer dispatch did not return a provider confirmation.",
        beforeProvider: isDeterministicNotSent(error),
        rawSafeProviderResponse: sanitizeProviderTransferData(error?.responseBody ?? null),
      });
      if (isDeterministicNotSent(error)) {
        try {
          await wallets.reverseWithdrawalPending({
            withdrawalId: withdrawal.withdrawalId,
            attemptId: attempt.attemptId,
            reason: "Transfer was rejected before it reached the provider.",
            failureReason: "Withdrawal could not be sent. Funds were returned to wallet.",
          });
          await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
          return "reversed";
        } catch (reverseError) {
          await reschedule(job, "dispatch", reverseError);
          return "rescheduled";
        }
      }
      await reschedule(job, "dispatch", error);
      return "rescheduled";
    }
  }

  async function verify(job, withdrawal, attempt) {
    if (!attempt.providerTransferId) {
      await reschedule(job, "dispatch", new Error("Provider transfer ID is not available."));
      return "rescheduled";
    }
    try {
      const transfer = await flutterwave.retrieveTransfer(attempt.providerTransferId, {
        idempotencyKey: attempt.providerIdempotencyKey,
        traceId: attempt.traceId,
      });
      const fields = readTransferFields(transfer);
      if (!fields.transferId || !fields.reference || fields.amount == null || !fields.currency) {
        const error = new Error("Provider verification response is incomplete.");
        error.code = "PROVIDER_INCOMPLETE_RESPONSE";
        await reschedule(job, "verify", error);
        return "rescheduled";
      }
      const identityMatches =
        fields.transferId === attempt.providerTransferId &&
        fields.reference === attempt.providerReference &&
        fields.amount === withdrawalProviderAmount(withdrawal) &&
        fields.currency === withdrawal.currency;
      if (!identityMatches) {
        await markReview(
          job,
          "Provider transfer details did not match the locked withdrawal.",
          "PROVIDER_IDENTITY_MISMATCH",
          {
            expectedTransferId: attempt.providerTransferId,
            observedTransferId: fields.transferId,
            expectedReference: attempt.providerReference,
            observedReference: fields.reference,
          }
        );
        return "review_required";
      }
      const providerStatus =
        fields.rawStatus?.toLowerCase() === "reversed" ? fields.rawStatus : fields.status;
      await wallets.recordWithdrawalAttemptProviderStatus({
        attemptId: attempt.attemptId,
        providerTransferId: fields.transferId,
        providerReference: fields.reference,
        providerStatus,
        amount: fields.amount,
        amountNormalization: fields.amountNormalization,
        currency: fields.currency,
        providerResponse: sanitizeProviderTransferData(transfer),
        failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
      });
      if (fields.status === "processing") {
        await reschedule(job, "verify", new Error("Provider transfer remains processing."));
        return "processing";
      }
      const result = await wallets.finalizeWithdrawal({
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        flutterwaveReference: fields.reference,
        providerTransferId: fields.transferId,
        providerStatus,
        amount: fields.amount,
        amountNormalization: fields.amountNormalization,
        currency: fields.currency,
        failureReason: fields.status === "failed" ? "Flutterwave transfer failed." : null,
      });
      await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
      logger?.info?.({
        event: "wallet_withdrawal_job_finalized",
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        status: result.withdrawal?.status,
      });
      return result.withdrawal?.status ?? fields.status;
    } catch (error) {
      const code = contradictionCode(error);
      if (code) {
        await markReview(job, error.message, code);
        return "review_required";
      }
      await reschedule(job, "verify", error);
      return "rescheduled";
    }
  }

  async function processJob(job) {
    try {
      const [withdrawal, attempt] = await Promise.all([
        wallets.getWithdrawalForAdmin(job.withdrawalId),
        wallets.getWithdrawalAttempt(job.attemptId),
      ]);
      if (!withdrawal || !attempt || attempt.withdrawalId !== withdrawal.withdrawalId) {
        await markReview(
          job,
          "Withdrawal job references missing or conflicting records.",
          "JOB_RECORD_IDENTITY_MISMATCH"
        );
        return "review_required";
      }
      if (isTerminalWithdrawal(withdrawal) || withdrawal.status === "review_required") {
        await wallets.completeWithdrawalJob({ jobId: job.jobId, leaseToken: job.leaseToken });
        return "complete";
      }
      const dispatchStartedAtMs = timestampMillis(attempt.dispatchStartedAt);
      const ambiguityAgeMs =
        dispatchStartedAtMs == null ? null : Math.max(0, now() - dispatchStartedAtMs);
      const isAmbiguous = [
        "dispatch_unknown",
        "dispatch_recovery_waiting",
        "dispatch_recovery_started",
        "dispatch_recovery_stalled",
      ].includes(attempt.dispatchStatus);
      if (isAmbiguous && ambiguityAgeMs != null) {
        const level =
          ambiguityAgeMs >= RECOVERY_CRITICAL_AGE_MS
            ? "critical"
            : ambiguityAgeMs >= RECOVERY_WARNING_AGE_MS
              ? "warning"
              : null;
        if (level != null) {
          const recorded = await wallets.recordWithdrawalRecoveryAlert?.({
            attemptId: attempt.attemptId,
            level,
            nowMs: now(),
          });
          if (recorded?.emitted !== false) {
            const fields = {
              event: "wallet_withdrawal_recovery_alert",
              level,
              withdrawalId: withdrawal.withdrawalId,
              attemptId: attempt.attemptId,
              ambiguityAgeMs,
              recoveryCount: attempt.dispatchRecoveryCount,
            };
            if (level === "critical") logger?.error?.(fields);
            else logger?.warn?.(fields);
          }
        }
      }
      const awaitingSafeReversal =
        attempt.status === "failed" && attempt.dispatchStatus === "failed_before_provider";
      if (
        withdrawal.activeAttemptId !== attempt.attemptId ||
        (attempt.status !== "processing" && !awaitingSafeReversal)
      ) {
        await markReview(
          job,
          "Withdrawal job does not match the active processing attempt.",
          "JOB_RECORD_IDENTITY_MISMATCH"
        );
        return "review_required";
      }
      return job.phase === "verify"
        ? await verify(job, withdrawal, attempt)
        : await dispatch(job, withdrawal, attempt);
    } catch (error) {
      logger?.error?.({
        event: "wallet_withdrawal_job_failed",
        jobId: job.jobId,
        withdrawalId: job.withdrawalId,
        attemptId: job.attemptId,
        ...toErrorLogFields(error),
      });
      await reschedule(job, job.phase === "verify" ? "verify" : "dispatch", error);
      return "errored";
    }
  }

  async function processLeasedJob(job) {
    const renewalIntervalMs = Math.max(5_000, Math.trunc(safeLeaseMs / 3));
    let renewalInProgress = false;
    let finished = false;
    const timer = setInterval(() => {
      if (renewalInProgress) return;
      renewalInProgress = true;
      Promise.resolve(
        wallets.renewWithdrawalJobLease({
          jobId: job.jobId,
          leaseToken: job.leaseToken,
          nowMs: now(),
          leaseMs: safeLeaseMs,
        })
      )
        .then((renewed) => {
          if (!renewed && !finished) {
            logger?.warn?.({
              event: "wallet_withdrawal_job_lease_lost",
              jobId: job.jobId,
              withdrawalId: job.withdrawalId,
              attemptId: job.attemptId,
            });
          }
        })
        .catch((error) => {
          if (finished) return;
          logger?.warn?.({
            event: "wallet_withdrawal_job_lease_renewal_failed",
            jobId: job.jobId,
            ...toErrorLogFields(error),
          });
        })
        .finally(() => {
          renewalInProgress = false;
        });
    }, renewalIntervalMs);
    timer.unref?.();
    try {
      return await processJob(job);
    } finally {
      finished = true;
      clearInterval(timer);
    }
  }

  async function reportRuntime(status = "running", lastError = null) {
    let gatewayReady = false;
    if (status !== "stopped") {
      try {
        gatewayReady = flutterwave?.checkReadiness
          ? await flutterwave.checkReadiness()
          : flutterwave?.canDispatchTransfer?.() !== false;
      } catch (error) {
        lastError = error?.message ?? String(error);
      }
    }
    if (wallets?.updateWithdrawalDispatcherRuntime) {
      await wallets.updateWithdrawalDispatcherRuntime({
        workerId: id,
        status,
        gatewayReady,
        providerTransport: flutterwave.providerTransport,
        nowMs: now(),
        lastError,
      });
    }
    lastGatewayReady = gatewayReady;
    lastHeartbeatAt = now();
    return gatewayReady;
  }

  async function runOnce() {
    const current = now();
    if (current - lastHeartbeatAt >= safeHeartbeatMs) await reportRuntime();
    if (!lastGatewayReady) return { claimed: 0, results: [] };
    const jobs = await wallets.claimDueWithdrawalJobs({
      workerId: id,
      nowMs: current,
      // Do not lease work that cannot start immediately. This keeps queued jobs
      // claimable and prevents a long provider batch from outliving its lease.
      limit: Math.min(safeBatchSize, safeConcurrency),
      leaseMs: safeLeaseMs,
      randomToken,
    });
    const results = [];
    await processWithConcurrency(jobs, safeConcurrency, async (job) => {
      results.push(await processLeasedJob(job));
    });
    return { claimed: jobs.length, results };
  }

  async function run() {
    await reportRuntime("running");
    while (!stopping) {
      try {
        const result = await runOnce();
        if (result.claimed === 0 && !stopping) await sleep(safeIdleMs);
      } catch (error) {
        logger?.error?.({ event: "wallet_withdrawal_job_loop_failed", ...toErrorLogFields(error) });
        try {
          await reportRuntime("degraded", error?.message ?? String(error));
        } catch (reportError) {
          logger?.warn?.({
            event: "wallet_withdrawal_runtime_report_failed",
            ...toErrorLogFields(reportError),
          });
        }
        if (!stopping) await sleep(safeIdleMs);
      }
    }
    await reportRuntime("stopped");
  }

  return {
    processJob,
    requestStop() {
      stopping = true;
    },
    retryDelayMs,
    run,
    runOnce,
  };
}

module.exports = {
  createWalletWithdrawalJobRunner,
  isDeterministicNotSent,
  recoveryRetryDelayMs,
  retryDelayMs,
};
