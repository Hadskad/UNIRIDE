const { toErrorLogFields } = require("../errorUtils");
const {
  AccountDeletionCancelledFundsReceivedError,
  isAccountDeletionCancelledFundsReceivedError,
} = require("../accountDeletionPolicy");

function retryDelayMs(attemptCount) {
  const exponent = Math.max(0, Math.min(8, Number(attemptCount) - 1 || 0));
  return Math.min(15 * 60_000, 5_000 * 2 ** exponent);
}

function isAuthUserMissing(error) {
  return error?.code === "auth/user-not-found";
}

function createAccountDeletionService({
  accountDeletions,
  fcmTokens,
  auth,
  permanentFundingAccounts = null,
  logger,
  now = Date.now,
} = {}) {
  if (!accountDeletions) throw new Error("accountDeletions is required.");
  if (!fcmTokens) throw new Error("fcmTokens is required.");
  if (!auth) throw new Error("auth is required.");

  async function run(uid) {
    const request = await accountDeletions.get(uid);
    if (request?.status === "completed") return { status: "completed", idempotent: true };
    if (request == null) throw new Error("Account deletion request not found.");

    try {
      if (permanentFundingAccounts?.prepareAccountDeletion) {
        await permanentFundingAccounts.prepareAccountDeletion(uid);
        await accountDeletions.markStep(uid, "permanent_funding_account_deactivated");
      }

      await accountDeletions.disablePaymentProfile(uid);
      await accountDeletions.markStep(uid, "payment_profile_disabled");

      await accountDeletions.deleteBankAccounts(uid);
      await accountDeletions.markStep(uid, "bank_accounts_deleted");

      await fcmTokens.deleteAllForUid(uid);
      await accountDeletions.markStep(uid, "notification_tokens_deleted");

      await accountDeletions.deleteWalletSecurity(uid);
      await accountDeletions.markStep(uid, "wallet_security_deleted");

      try {
        await auth.deleteUser(uid);
      } catch (error) {
        if (!isAuthUserMissing(error)) throw error;
      }
      await accountDeletions.markStep(uid, "authentication_deleted");

      await accountDeletions.releaseDriverIdentityReservations(uid);
      await accountDeletions.markStep(uid, "driver_identity_released");

      await accountDeletions.anonymizeUser(uid);
      await accountDeletions.markCompleted(uid);
      logger?.info?.({ event: "account_deletion_completed", uid });
      return { status: "completed", idempotent: false };
    } catch (error) {
      if (isAccountDeletionCancelledFundsReceivedError(error)) {
        logger?.info?.({
          event: "account_deletion_cancelled_funds_received",
          uid,
        });
        throw error;
      }
      const attemptCount = Math.max(0, Number(request.attemptCount ?? 0)) + 1;
      const retry = await accountDeletions.scheduleRetry(uid, {
        attemptCount,
        nextAttemptAt: now() + retryDelayMs(attemptCount),
        error,
      });
      if (retry?.scheduled === false && retry.status === "cancelled") {
        throw new AccountDeletionCancelledFundsReceivedError();
      }
      logger?.error?.({
        event: "account_deletion_step_failed",
        uid,
        attemptCount,
        ...toErrorLogFields(error),
      });
      throw error;
    }
  }

  async function beginAndRun(uid, options = {}) {
    const request = await accountDeletions.begin(uid, options);
    if (request?.status === "completed") return { status: "completed", idempotent: true };
    return run(uid);
  }

  async function reconcile({ limit = 25 } = {}) {
    const due = await accountDeletions.listDue({ nowMs: now(), limit });
    const summary = { scanned: due.length, completed: 0, cancelled: 0, failed: 0 };
    for (const request of due) {
      try {
        await run(request.uid);
        summary.completed += 1;
      } catch (error) {
        if (isAccountDeletionCancelledFundsReceivedError(error)) {
          summary.cancelled += 1;
        } else {
          summary.failed += 1;
        }
      }
    }
    return summary;
  }

  return { beginAndRun, reconcile, run };
}

module.exports = {
  createAccountDeletionService,
  isAuthUserMissing,
  retryDelayMs,
};
