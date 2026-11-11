const { toErrorLogFields } = require("./errorUtils");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CLIENT_REQUEST_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function asString(value) {
  return typeof value === "string" ? value.trim() : "";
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
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }
  if (!new Set(["nin", "bvn"]).has(identityType)) {
    return { ok: false, error: "Choose NIN or BVN for verification." };
  }
  if (!/^[1-9][0-9]{10}$/.test(identityNumber)) {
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
      return res.status(200).json({
        permanentFundingAccount: account,
        activation: {
          enabled: config.activationEnabled,
          consentVersion: config.consentVersion,
          prefill: {
            fullName: profile?.name ?? "",
            email: asString(req.user?.email),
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
    try {
      const account = await service.activate({ uid, ...parsed.value });
      const response = await store.getPublicAccount(uid);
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
      });
      return res.status(responseStatus).json({
        error:
          responseStatus === 500
            ? "Unable to create your funding account right now."
            : error.message,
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

function approvePermanentFundingReview({ store, config, logger } = {}) {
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
      const result = await store.approveReviewDeposit({
        chargeId,
        adminId,
        reason,
        config,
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
  getPermanentFundingAccount,
  listPermanentFundingReviews,
  parseActivationBody,
  replacePermanentFundingAccount,
  suspendPermanentFundingAccount,
};
