const { toErrorLogFields } = require("./errorUtils");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INTERNAL_ALIAS_PATTERN =
  /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const CLIENT_REQUEST_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeActivationErrorMessage(error, responseStatus) {
  const messages = {
    PFA_NIN_ALREADY_LINKED:
      "This NIN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.",
    PFA_BVN_ALREADY_LINKED:
      "This BVN is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.",
    PFA_IDENTITY_ALREADY_LINKED:
      "This identification number is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.",
    PFA_IDENTITY_MISMATCH:
      "This DigiCamp account is already linked to different identification details. Use the NIN or BVN originally linked to this account, or contact support.",
    PFA_IDENTITY_UNAVAILABLE:
      "We could not confirm the identity link for this account. Contact DigiCamp support.",
    PFA_IDENTITY_SECURITY_UNAVAILABLE:
      "Identity verification is temporarily unavailable. Please try again later.",
    PFA_CONSENT_REQUIRED:
      "Review and accept the current privacy notice to continue.",
    PFA_ACTIVATION_DISABLED:
      "Permanent funding account setup is temporarily unavailable. Please try again later.",
    PFA_LIMITS_NOT_CONFIGURED:
      "Permanent funding account setup is temporarily unavailable. Please try again later.",
    PFA_WALLET_NOT_READY:
      "Your DigiCamp wallet setup is incomplete. Contact DigiCamp support before creating a permanent funding account.",
    PFA_PROVIDER_BUSY:
      "Flutterwave is busy right now. Wait a moment and try again.",
    PFA_PROVIDER_VALIDATION_FAILED:
      "Flutterwave could not verify your NIN. Check that your NIN and full name are correct, then try again.",
    "wallet/account-deletion-pending":
      "Account deletion is in progress. Permanent funding setup is unavailable until it finishes.",
  };
  if (messages[error?.code]) return messages[error.code];
  if (responseStatus === 429) return "Too many attempts. Wait a minute and try again.";
  if (responseStatus === 500) {
    return "Unable to create your funding account right now.";
  }
  return "Unable to create your funding account right now.";
}

function parseActivationBody(body, config) {
  const clientRequestId = asString(body?.clientRequestId);
  const fullName = asString(body?.fullName).replace(/\s+/g, " ");
  const email = asString(body?.email).toLowerCase();
  const identityType = asString(body?.identityType).toLowerCase();
  const identityNumber = asString(body?.identityNumber);
  const consentVersion = asString(body?.consentVersion);
  if (!CLIENT_REQUEST_PATTERN.test(clientRequestId)) {
    return { ok: false, error: "Invalid activation request identity." };
  }
  if (fullName.length < 3 || fullName.length > 120 || fullName.split(" ").length < 2) {
    return { ok: false, error: "Enter your first and last name." };
  }
  if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (!new Set(["nin", "bvn"]).has(identityType)) {
    return { ok: false, error: "Choose NIN or BVN for verification." };
  }
  if (!/^[0-9]{11}$/.test(identityNumber)) {
    return { ok: false, error: `Enter a valid 11-digit ${identityType.toUpperCase()}.` };
  }
  if (body?.consentAccepted !== true || consentVersion !== config.consentVersion) {
    return {
      ok: false,
      error: "Review and accept the current privacy notice to continue.",
      code: "PFA_CONSENT_REQUIRED",
    };
  }
  return {
    ok: true,
    value: {
      clientRequestId,
      fullName,
      email,
      identityType,
      identityNumber,
      consentVersion,
    },
  };
}

function getPermanentFundingAccount({ store, wallets, config, logger } = {}) {
  return async (req, res) => {
    res.set?.("Cache-Control", "private, no-store, max-age=0");
    const uid = asString(req.auth?.uid ?? req.user?.uid);
    try {
      const [account, profile] = await Promise.all([
        store.getPublicAccount(uid),
        wallets.getUserProfile?.(uid),
      ]);
      const authenticationEmail = asString(req.user?.email);
      return res.status(200).json({
        permanentFundingAccount: account,
        activation: {
          enabled: config.activationEnabled,
          consentVersion: config.consentVersion,
          prefill: {
            fullName: profile?.name ?? "",
            email: INTERNAL_ALIAS_PATTERN.test(authenticationEmail)
              ? ""
              : authenticationEmail,
          },
        },
      });
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_account_read_failed",
        uid,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to load your funding account." });
    }
  };
}

function activatePermanentFundingAccount({ store, service, config, logger } = {}) {
  return async (req, res) => {
    res.set?.("Cache-Control", "private, no-store, max-age=0");
    const uid = asString(req.auth?.uid ?? req.user?.uid);
    const parsed = parseActivationBody(req.body, config);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error, code: parsed.code ?? "INVALID_REQUEST" });
    }
    const authenticationEmail = asString(
      req.user?.email ?? req.auth?.email
    ).toLowerCase();
    const email = parsed.value.email || authenticationEmail;
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) {
      return res.status(400).json({
        error: "Enter a valid email address.",
        code: "INVALID_REQUEST",
      });
    }
    try {
      const account = await service.activate({ uid, ...parsed.value, email });
      const response = await store.getPublicAccount(uid);
      if (
        account.state === "RETRY_REQUIRED" &&
        (account.userAction == null || account.userAction === "retry_after") &&
        (account.reasonCode == null || account.reasonCode === "PFA_PROVIDER_BUSY")
      ) {
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil(Number(account.retryAfterMs ?? 15_000) / 1000)
        );
        res.set?.("Retry-After", `${retryAfterSeconds}`);
        return res.status(429).json({
          error:
            response.message ??
            "Flutterwave is busy right now. Wait a moment and try again.",
          code: response.errorCode ?? "PFA_PROVIDER_BUSY",
          reasonCode: response.reasonCode ?? "PFA_PROVIDER_BUSY",
          userAction: "retry_after",
          retryAfterMs: Number(account.retryAfterMs ?? 15_000),
        });
      }
      return res.status(account.state === "ACTIVE" ? 200 : 202).json({
        permanentFundingAccount: response,
      });
    } catch (error) {
      const statusCode = Number(error?.statusCode ?? 0);
      const responseStatus = [409, 429, 503].includes(statusCode)
        ? statusCode
        : 500;
      if (error?.retryAfterMs != null) {
        res.set?.("Retry-After", `${Math.max(1, Math.ceil(error.retryAfterMs / 1000))}`);
      }
      logger?.error?.({
        event: "permanent_funding_activation_failed",
        uid,
        code: error?.code ?? null,
        statusCode,
        walletReadinessReason:
          error?.code === "PFA_WALLET_NOT_READY" ? error?.reason ?? null : null,
      });
      return res.status(responseStatus).json({
        error: safeActivationErrorMessage(error, responseStatus),
        code: error?.code ?? "PFA_ACTIVATION_FAILED",
      });
    }
  };
}

function listPermanentFundingReviews({ store, logger } = {}) {
  return async (req, res) => {
    try {
      const deposits = await store.listReviewDeposits({ limit: Number(req.query?.limit) });
      return res.status(200).json({ deposits });
    } catch (error) {
      logger?.error?.({ event: "permanent_funding_reviews_failed", ...toErrorLogFields(error) });
      return res.status(500).json({ error: "Unable to load funding reviews." });
    }
  };
}

function listPermanentFundingProvisioningReviews({ store, logger } = {}) {
  return async (req, res) => {
    try {
      const result = await store.listProvisioningReviews({
        limit: Number(req.query?.limit),
        pageToken: asString(req.query?.pageToken) || null,
      });
      return res.status(200).json(result);
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_provisioning_reviews_failed",
        ...toErrorLogFields(error),
      });
      return res.status(500).json({
        error: "Unable to load permanent funding provisioning reviews.",
        code: "PFA_PROVISIONING_REVIEWS_FAILED",
      });
    }
  };
}

function reconcilePermanentFundingProvisioningReview({ service, logger } = {}) {
  return async (req, res) => {
    const uid = asString(req.params?.uid);
    const adminId = asString(req.auth?.uid ?? req.user?.uid);
    try {
      const account = await service.reconcileProvisioningReview(uid);
      logger?.info?.({
        event: "permanent_funding_provisioning_review_reconciled",
        uid,
        adminId,
        resultState: account?.state ?? null,
      });
      return res.status(200).json({ account });
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_provisioning_review_reconcile_failed",
        uid,
        adminId,
        ...toErrorLogFields(error),
      });
      return res.status(Number(error?.statusCode) === 404 ? 404 : 503).json({
        error: "Unable to reconcile this provisioning review right now.",
        code: error?.code ?? "PFA_PROVISIONING_RECONCILE_FAILED",
      });
    }
  };
}

function closePermanentFundingProvisioningReview({ service, logger } = {}) {
  return async (req, res) => {
    const uid = asString(req.params?.uid);
    const adminId = asString(req.auth?.uid ?? req.user?.uid);
    const reason = asString(req.body?.reason);
    if (reason.length < 10 || reason.length > 500) {
      return res.status(400).json({
        error: "Provide a resolution reason between 10 and 500 characters.",
        code: "PFA_PROVISIONING_RESOLUTION_REASON_REQUIRED",
      });
    }
    try {
      const account = await service.closeProvisioningReview(uid, { adminId, reason });
      logger?.warn?.({
        event: "permanent_funding_provisioning_review_resolved",
        uid,
        adminId,
        resultState: account?.state ?? null,
      });
      return res.status(200).json({ account });
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_provisioning_review_resolution_failed",
        uid,
        adminId,
        ...toErrorLogFields(error),
      });
      return res.status(Number(error?.statusCode) === 404 ? 404 : 503).json({
        error: "Unable to resolve this provisioning review right now.",
        code: error?.code ?? "PFA_PROVISIONING_RESOLUTION_FAILED",
      });
    }
  };
}

function approvePermanentFundingReview({ service, logger } = {}) {
  return async (req, res) => {
    const chargeId = asString(req.params?.chargeId);
    const adminId = asString(req.auth?.uid ?? req.user?.uid);
    const reason = asString(req.body?.reason);
    if (reason.length < 10 || reason.length > 500) {
      return res.status(400).json({
        error: "Provide an approval reason between 10 and 500 characters.",
        code: "PFA_APPROVAL_REASON_REQUIRED",
      });
    }
    try {
      const result = await service.approveReviewDeposit({
        chargeId,
        adminId,
        reason,
      });
      return res.status(200).json({ ok: true, result });
    } catch (error) {
      const notFound = error?.code === "pfa/deposit-not-found";
      logger?.error?.({
        event: "permanent_funding_review_approval_failed",
        chargeId,
        adminId,
        ...toErrorLogFields(error),
      });
      return res.status(notFound ? 404 : 409).json({
        error: notFound ? "Funding deposit not found." : error.message,
        code: error?.code ?? "PFA_REVIEW_APPROVAL_FAILED",
      });
    }
  };
}

function suspendPermanentFundingAccount({ service, logger } = {}) {
  return async (req, res) => {
    const uid = asString(req.params?.uid);
    const adminId = asString(req.auth?.uid ?? req.user?.uid);
    const reason = asString(req.body?.reason);
    if (reason.length < 10 || reason.length > 500) {
      return res.status(400).json({
        error: "Provide a suspension reason between 10 and 500 characters.",
        code: "PFA_SUSPENSION_REASON_REQUIRED",
      });
    }
    try {
      const account = await service.deactivate(uid, {
        reason: "admin_suspension",
        actorId: adminId,
        actorReason: reason,
      });
      return res.status(200).json({ ok: true, status: account?.publicStatus ?? "suspended" });
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_suspension_failed",
        uid,
        adminId,
        ...toErrorLogFields(error),
      });
      return res.status(503).json({
        error: "Account suspension is still being confirmed.",
        code: error?.code ?? "PFA_SUSPENSION_PENDING",
      });
    }
  };
}

function replacePermanentFundingAccount({ service, logger } = {}) {
  return async (req, res) => {
    const uid = asString(req.params?.uid);
    const adminId = asString(req.auth?.uid ?? req.user?.uid);
    const reason = asString(req.body?.reason);
    if (reason.length < 10 || reason.length > 500) {
      return res.status(400).json({
        error: "Provide a replacement reason between 10 and 500 characters.",
        code: "PFA_REPLACEMENT_REASON_REQUIRED",
      });
    }
    try {
      const account = await service.deactivate(uid, {
        reason: "account_replacement",
        actorId: adminId,
        actorReason: reason,
      });
      logger?.info?.({
        event: "permanent_funding_account_replacement_authorized",
        uid,
        adminId,
      });
      return res.status(200).json({
        ok: true,
        status: account?.publicStatus ?? "deactivated",
      });
    } catch (error) {
      logger?.error?.({
        event: "permanent_funding_replacement_failed",
        uid,
        adminId,
        ...toErrorLogFields(error),
      });
      return res.status(503).json({
        error: "Account replacement is still being confirmed.",
        code: error?.code ?? "PFA_REPLACEMENT_PENDING",
      });
    }
  };
}

module.exports = {
  activatePermanentFundingAccount,
  approvePermanentFundingReview,
  closePermanentFundingProvisioningReview,
  getPermanentFundingAccount,
  listPermanentFundingReviews,
  listPermanentFundingProvisioningReviews,
  parseActivationBody,
  replacePermanentFundingAccount,
  reconcilePermanentFundingProvisioningReview,
  suspendPermanentFundingAccount,
};
