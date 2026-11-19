const crypto = require("node:crypto");
const {
  createIdentityClaimCandidates,
} = require("../permanentFundingIdentity");
const {
  AccountDeletionCancelledFundsReceivedError,
} = require("../accountDeletionPolicy");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function providerIdentity(uid, accountVersionHint = Date.now()) {
  const nonce = crypto.randomBytes(12).toString("hex");
  const reference = `PFA-${nonce}`;
  const material = `${uid}:${accountVersionHint}:${nonce}`;
  const derive = (purpose) =>
    crypto.createHash("sha256").update(`${purpose}:${material}`).digest("hex");
  return {
    reference,
    customerIdempotencyKey: derive("customer"),
    accountIdempotencyKey: derive("account"),
    traceId: derive("trace"),
  };
}

function splitCustomerName(fullName) {
  const parts = `${fullName ?? ""}`.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) throw new Error("Enter your first and last name.");
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

function retryDelayMs(attempt) {
  const exponent = Math.max(0, Math.min(7, Number(attempt) || 0));
  return Math.min(10 * 60_000, 5_000 * 2 ** exponent);
}

function providerErrorCode(error) {
  return (
    asNonEmptyString(error?.responseBody?.error?.code?.toString?.()) ??
    asNonEmptyString(error?.code?.toString?.()) ??
    `HTTP_${Number(error?.statusCode) || 0}`
  );
}

function isRetryableProviderError(error) {
  const status = Number(error?.statusCode ?? 0);
  const code = providerErrorCode(error);
  return (
    ["10409", "10503", "1900409", "1900500"].includes(code) ||
    status === 0 ||
    status === 408 ||
    status === 409 ||
    status === 425 ||
    status === 429 ||
    status >= 500 ||
    /timed out|socket|network|ECONN/i.test(`${error?.message ?? ""}`)
  );
}

function terminalChargeError(message, code) {
  const error = new Error(message);
  error.code = code;
  error.terminal = true;
  return error;
}

function hasNextProviderPage(response, page, requestedSize) {
  const totalPages = Number(response?.pageInfo?.total_pages);
  if (Number.isSafeInteger(totalPages) && totalPages > 0) {
    return page < totalPages;
  }
  return Array.isArray(response?.data) && response.data.length >= requestedSize;
}

function createPermanentFundingAccountService({
  store,
  flutterwave,
  config,
  logger,
} = {}) {
  if (!store) throw new Error("store is required.");

  function requireProvider() {
    if (
      !flutterwave?.createV4Customer ||
      !flutterwave?.createStaticVirtualAccount ||
      !flutterwave?.listVirtualAccounts ||
      !flutterwave?.retrieveV4Charge
    ) {
      const error = new Error("Permanent funding provider is not configured.");
      error.code = "PFA_PROVIDER_UNAVAILABLE";
      throw error;
    }
    return flutterwave;
  }

  async function reserveCapacity(permits) {
    const capacity = await store.reserveProviderCapacity({
      permits,
      limit: config.providerRequestsPerMinute,
    });
    if (!capacity.granted) {
      const error = new Error("Permanent funding is busy. Please try again shortly.");
      error.code = "PFA_PROVIDER_BUSY";
      error.statusCode = 429;
      error.retryAfterMs = capacity.retryAfterMs;
      throw error;
    }
  }

  async function findProvisionedAccount(account) {
    const provider = requireProvider();
    await reserveCapacity(1);
    const response = await provider.listVirtualAccounts({
      reference: account.reference,
      page: 1,
      size: 10,
      traceId: account.traceId,
    });
    return response.data.find(
      (candidate) =>
        asNonEmptyString(candidate?.reference) === account.reference &&
        asNonEmptyString(candidate?.customer_id) === account.providerCustomerId &&
        candidate?.account_type === "static"
    ) ?? null;
  }

  async function reconcileProvisioning(account, { finalAttempt = false } = {}) {
    try {
      const found = await findProvisionedAccount(account);
      if (found != null) return store.markActive({ uid: account.uid, providerAccount: found });
      if (finalAttempt || Number(account.attemptCount ?? 0) >= 6) {
        return store.markActionRequired({
          uid: account.uid,
          code: "ACCOUNT_NOT_FOUND_AFTER_RECONCILIATION",
          message:
            "Flutterwave did not confirm an account. Re-enter your verification details to try again.",
        });
      }
      return store.markReconciliationPending({
        uid: account.uid,
        code: "ACCOUNT_CREATION_PENDING",
        message: "Checking whether Flutterwave created the account.",
        delayMs: retryDelayMs(account.attemptCount),
      });
    } catch (error) {
      await store.markReconciliationPending({
        uid: account.uid,
        code: providerErrorCode(error),
        message: "Flutterwave account status is temporarily unavailable.",
        delayMs: retryDelayMs(account.attemptCount),
      });
      throw error;
    }
  }

  async function activate({
    uid,
    clientRequestId,
    fullName,
    email,
    identityType,
    identityNumber,
    consentVersion,
  } = {}) {
    if (!config.activationEnabled) {
      const identityUnavailable = config.identityClaimsReady !== true;
      const error = new Error(identityUnavailable
        ? "Permanent funding identity security is temporarily unavailable."
        : config.limitsReady
        ? "Permanent funding activation is temporarily unavailable."
        : "Permanent funding limits are not configured.");
      error.code = identityUnavailable
        ? "PFA_IDENTITY_SECURITY_UNAVAILABLE"
        : config.limitsReady
        ? "PFA_ACTIVATION_DISABLED"
        : "PFA_LIMITS_NOT_CONFIGURED";
      error.statusCode = 503;
      throw error;
    }
    const provider = requireProvider();
    const name = splitCustomerName(fullName);
    const identity = providerIdentity(uid);
    const identityClaims = createIdentityClaimCandidates({
      keyring: config.identityKeyring,
      releaseEnv: config.releaseEnv,
      identityType,
      identityNumber,
    });
    const reservation = await store.reserveActivation({
      uid,
      clientRequestId,
      fullName,
      email,
      identityType,
      identityClaims,
      consentVersion,
      ...identity,
    });
    let account = reservation.account;
    if (account.state === "ACTIVE") return account;
    if (account.state === "RECONCILING_CREATE") {
      try {
        const reconciled = await findProvisionedAccount(account);
        if (reconciled != null) {
          return store.markActive({ uid, providerAccount: reconciled });
        }
      } catch (_) {
        // The same provider idempotency keys below make an in-request retry safe.
      }
    }

    try {
      await reserveCapacity(account.providerCustomerId == null ? 2 : 1);
      if (account.providerCustomerId == null) {
        const customer = await provider.createV4Customer({
          ...name,
          email,
          idempotencyKey: account.customerIdempotencyKey,
          traceId: account.traceId,
        });
        const customerId = asNonEmptyString(customer?.id);
        if (customerId == null) throw new Error("Flutterwave did not return a customer id.");
        account = await store.markCustomerCreated({ uid, customerId });
      }
      const providerAccount = await provider.createStaticVirtualAccount({
        reference: account.reference,
        customerId: account.providerCustomerId,
        narration: `DigiCamp - ${fullName}`,
        identityType,
        identityNumber,
        idempotencyKey: account.accountIdempotencyKey,
        traceId: account.traceId,
      });
      return await store.markActive({ uid, providerAccount });
    } catch (error) {
      const code = providerErrorCode(error);
      if (isRetryableProviderError(error)) {
        logger?.warn?.({
          event: "permanent_funding_activation_outcome_unknown",
          uid,
          code,
          statusCode: Number(error?.statusCode ?? 0),
        });
        return store.markReconciliationPending({
          uid,
          code,
          message: "Checking whether Flutterwave created the account.",
          delayMs: retryDelayMs(account.attemptCount),
        });
      }
      logger?.warn?.({
        event: "permanent_funding_activation_rejected",
        uid,
        code,
        statusCode: Number(error?.statusCode ?? 0),
      });
      return store.markActionRequired({
        uid,
        code,
        message:
          `Flutterwave could not verify this ${identityType.toUpperCase()}. Check that the ${identityType.toUpperCase()} and full name are correct, then try again.`,
      });
    }
  }

  async function retrieveVerifiedCharge(chargeId, { expectedCustomerId = null } = {}) {
    const provider = requireProvider();
    await reserveCapacity(1);
    const traceId = crypto.randomBytes(24).toString("hex");
    const charge = await provider.retrieveV4Charge(chargeId, { traceId });
    if (asNonEmptyString(charge?.id) !== chargeId) {
      throw new Error("Flutterwave charge identity does not match the webhook.");
    }
    if (`${charge?.status ?? ""}`.toLowerCase() !== "succeeded") {
      const error = new Error("Flutterwave charge is not successful.");
      error.code = "PFA_CHARGE_NOT_SUCCEEDED";
      error.retryable = ["pending", "processing"].includes(
        `${charge?.status ?? ""}`.toLowerCase()
      );
      throw error;
    }
    if (`${charge?.currency ?? ""}`.toUpperCase() !== "NGN") {
      throw terminalChargeError(
        "Flutterwave charge currency is not NGN.",
        "PFA_CHARGE_CURRENCY_UNSUPPORTED"
      );
    }
    if (`${charge?.payment_method_details?.type ?? ""}` !== "bank_transfer") {
      throw terminalChargeError(
        "Flutterwave charge is not a bank transfer.",
        "PFA_CHARGE_METHOD_UNSUPPORTED"
      );
    }
    if (asNonEmptyString(charge?.reference) == null) {
      throw terminalChargeError(
        "Flutterwave charge reference is missing.",
        "PFA_CHARGE_REFERENCE_MISSING"
      );
    }
    const customerId = asNonEmptyString(charge?.customer_id);
    if (customerId == null) {
      throw terminalChargeError(
        "Flutterwave charge customer is missing.",
        "PFA_CHARGE_CUSTOMER_MISSING"
      );
    }
    if (expectedCustomerId != null && customerId !== expectedCustomerId) {
      const error = new Error("Flutterwave returned a charge belonging to a different customer.");
      error.code = "PFA_CUSTOMER_BINDING_CONFLICT";
      throw error;
    }
    const account = await store.getAccountByCustomerId(customerId);
    if (account == null) {
      const error = new Error("Flutterwave customer is not a DigiCamp funding account.");
      error.code = "PFA_CUSTOMER_NOT_FOUND";
      error.terminal = true;
      throw error;
    }
    if (charge.refunded === true || charge.disputed === true) {
      const error = new Error("Flutterwave reports a refund or dispute for this charge.");
      error.code = "PFA_CHARGE_REFUNDED_OR_DISPUTED";
      throw error;
    }
    return { account, charge };
  }

  async function approveReviewDeposit({ chargeId, adminId, reason }) {
    const { charge } = await retrieveVerifiedCharge(chargeId);
    return store.approveReviewDeposit({ chargeId, adminId, reason, reverifiedCharge: charge });
  }

  async function processChargeId(chargeId, { expectedCustomerId = null } = {}) {
    if (await store.hasDeposit(chargeId)) {
      return { alreadyProcessed: true, status: "processed" };
    }
    const { account, charge } = await retrieveVerifiedCharge(chargeId, { expectedCustomerId });
    return store.creditVerifiedCharge({
      account,
      charge,
      config: config.limitsReady
        ? config
        : { ...config, processingMode: "hold_all", dailyLimitNaira: 1, monthlyLimitNaira: 1 },
    });
  }

  async function deactivate(
    uid,
    { reason = "suspension", actorId = null, actorReason = null } = {}
  ) {
    const account = await store.getAccount(uid);
    if (account == null) return account;
    if (account.state === "DEACTIVATED") {
      if (reason !== "account_deletion" || account.deactivationReason === reason) {
        return account;
      }
      await store.markDeactivated(uid, { reason, actorId, actorReason });
      return store.getAccount(uid);
    }
    if (
      new Set([
        "PROVISIONING_CUSTOMER",
        "PROVISIONING_ACCOUNT",
        "RECONCILING_CREATE",
      ]).has(account.state)
    ) {
      const error = new Error(
        "Permanent funding account creation must finish before deactivation."
      );
      error.code = "PFA_PROVISIONING_PENDING";
      error.statusCode = 409;
      throw error;
    }
    if (account.providerVirtualAccountId == null) {
      await store.markDeactivated(uid, { reason, actorId, actorReason });
      return store.getAccount(uid);
    }
    const provider = requireProvider();
    await store.markDeactivationRequested(uid, reason);
    await reserveCapacity(2);
    try {
      await provider.deactivateVirtualAccount(account.providerVirtualAccountId, {
        traceId: crypto.randomBytes(24).toString("hex"),
      });
    } catch (error) {
      if (providerErrorCode(error) !== "19400") throw error;
    }
    const verified = await provider.retrieveVirtualAccount(account.providerVirtualAccountId, {
      traceId: crypto.randomBytes(24).toString("hex"),
    });
    if (verified?.id !== account.providerVirtualAccountId ||
        `${verified?.status ?? ""}`.toLowerCase() !== "inactive") {
      const error = new Error("Flutterwave has not confirmed account deactivation.");
      error.code = "PFA_DEACTIVATION_PENDING";
      throw error;
    }
    await store.markDeactivated(uid, { reason, actorId, actorReason });
    return store.getAccount(uid);
  }

  async function prepareAccountDeletion(uid) {
    if (await store.hasFinalizedFundingDeletion(uid)) return;
    const account = await deactivate(uid, { reason: "account_deletion" });
    const customerIds = await store.listCustomerIdsForDeletion(uid);
    if (account?.providerCustomerId && !customerIds.includes(account.providerCustomerId)) {
      throw new Error("Current permanent funding customer is missing from the deletion scan.");
    }
    for (const customerId of customerIds) {
      if (!flutterwave?.listV4Charges) throw new Error("Flutterwave charge scanning is unavailable.");
      for (let page = 1; ; page += 1) {
        await reserveCapacity(1);
        const response = await flutterwave.listV4Charges({
          customerId,
          status: "succeeded",
          page,
          size: 50,
          traceId: crypto.randomBytes(24).toString("hex"),
        });
        if (!Array.isArray(response?.data)) throw new Error("Flutterwave returned an invalid charge page.");
        for (const charge of response.data) {
          const chargeId = asNonEmptyString(charge?.id);
          if (chargeId != null && !(await store.hasDeposit(chargeId))) {
            const result = await processChargeId(chargeId, { expectedCustomerId: customerId });
            if (result?.deletionCancelled === true) {
              throw new AccountDeletionCancelledFundsReceivedError();
            }
          }
        }
        if (!hasNextProviderPage(response, page, 50)) break;
        if (page === 10) {
          const error = new Error("Permanent funding deletion scan requires operator review.");
          error.code = "PFA_DELETION_SCAN_INCOMPLETE";
          throw error;
        }
      }
    }
    if (await store.wasDeletionCancelledForFunds(uid)) {
      throw new AccountDeletionCancelledFundsReceivedError();
    }
    if (await store.hasUnresolvedDeposits(uid)) {
      const error = new Error(
        "A permanent funding deposit must be resolved before account deletion."
      );
      error.code = "PFA_DEPOSIT_REVIEW_REQUIRED";
      throw error;
    }
    await store.purgePiiForDeletion(uid);
  }

  return {
    activate,
    approveReviewDeposit,
    deactivate,
    findProvisionedAccount,
    prepareAccountDeletion,
    processChargeId,
    reconcileProvisioning,
    reserveCapacity,
  };
}

module.exports = {
  createPermanentFundingAccountService,
  isRetryableProviderError,
  hasNextProviderPage,
  providerErrorCode,
  providerIdentity,
  retryDelayMs,
  splitCustomerName,
};
