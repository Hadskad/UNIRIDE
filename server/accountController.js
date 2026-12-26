const {
  WalletAccountNotEmptyError,
  FractionalRemainderConsentRequiredError,
} = require("./accountDeletionStore");
const { toErrorLogFields } = require("./errorUtils");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE,
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  isAccountDeletionCancelledFundsReceivedError,
} = require("./accountDeletionPolicy");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function deleteAccount({ accountDeletionService, logger }) {
  if (!accountDeletionService) throw new Error("accountDeletionService is required.");
  return async (req, res) => {
    const uid = asNonEmptyString(req.user?.uid);
    if (uid == null) {
      return res.status(401).json({ error: "Authentication required." });
    }

    try {
      const result = await accountDeletionService.beginAndRun(uid, {
        forfeitFractionalRemainder:
          req.body?.forfeitFractionalRemainder === true,
        forfeitureConsentVersion: asNonEmptyString(
          req.body?.forfeitureConsentVersion
        ),
      });
      return res.status(200).json({ ok: true, status: result.status });
    } catch (error) {
      if (isAccountDeletionCancelledFundsReceivedError(error)) {
        return res.status(409).json({
          error: ACCOUNT_DELETION_CANCELLED_FUNDS_MESSAGE,
          code: ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
        });
      }
      if (
        error instanceof FractionalRemainderConsentRequiredError ||
        error?.code === "FRACTIONAL_REMAINDER_CONSENT_REQUIRED"
      ) {
        return res.status(409).json({
          error: error.message,
          code: "FRACTIONAL_REMAINDER_CONSENT_REQUIRED",
          amountKobo: Number(error.amountKobo ?? 0),
          consentVersion: "pfa-remainder-forfeiture-v1",
        });
      }
      if (
        error instanceof WalletAccountNotEmptyError ||
        error?.code === "WALLET_ACCOUNT_NOT_EMPTY"
      ) {
        return res.status(409).json({
          error: error.message,
          code: "WALLET_ACCOUNT_NOT_EMPTY",
          wallet: error.details ?? null,
        });
      }
      if (error?.code === "WALLET_STATE_INVALID") {
        logger?.error?.({
          event: "account_delete_wallet_invalid",
          uid,
          ...toErrorLogFields(error),
        });
        return res.status(409).json({
          error: "Wallet state must be reviewed before account deletion.",
          code: "WALLET_STATE_INVALID",
        });
      }
      logger?.error?.({
        event: "account_delete_failed",
        uid,
        ...toErrorLogFields(error),
      });
      return res.status(503).json({
        error: "Account deletion is still being processed. Please try again shortly.",
        code: "ACCOUNT_DELETION_RETRY_SCHEDULED",
      });
    }
  };
}

module.exports = {
  deleteAccount,
};
