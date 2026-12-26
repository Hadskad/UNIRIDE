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

const PROVISIONING_CHECKPOINTS_MS = [2_000, 7_000, 17_000, 35_000, 60_000, 90_000, 150_000, 240_000, 300_000];
const AMBIGUOUS_PROVIDER_CODES = new Set(["10409", "10503", "1900409", "1900500"]);
const OWNERSHIP_CONFLICT_CODES = new Set([
  "pfa/customer-conflict",
  "pfa/virtual-account-conflict",
  "PFA_CUSTOMER_BINDING_CONFLICT",
  "PFA_PROVIDER_REFERENCE_CONFLICT",
  "PFA_PROVIDER_CUSTOMER_CONFLICT",
]);
const RESUME_MESSAGE =
  "We could not confirm whether Flutterwave completed setup. Re-enter your NIN to safely resume this request.";
const SERVICE_UNAVAILABLE_MESSAGE =
  "Funding account setup is temporarily unavailable. Please try again later.";

function timestampToMs(value) {
  if (typeof value?.toMillis === "function") return Number(value.toMillis());
  if (value instanceof Date) return value.getTime();
  const parsed = Date.parse(`${value ?? ""}`);
  return Number.isFinite(parsed) ? parsed : null;
}

function retryDelayMs(attempt) {
  const index = Math.max(0, Math.min(PROVISIONING_CHECKPOINTS_MS.length - 1, Number(attempt) || 0));
  const previous = index === 0 ? 0 : PROVISIONING_CHECKPOINTS_MS[index - 1];
  return PROVISIONING_CHECKPOINTS_MS[index] - previous;
}

function providerErrorCode(error) {
  return (
    asNonEmptyString(error?.responseBody?.error?.code?.toString?.()) ??
    asNonEmptyString(error?.code?.toString?.()) ??
    `HTTP_${Number(error?.statusCode) || 0}`
  );
}

function classifyProviderError(error) {
  const status = Number(error?.statusCode ?? 0);
  const code = providerErrorCode(error);
  if (OWNERSHIP_CONFLICT_CODES.has(code)) return "ownership_conflict";
  if (AMBIGUOUS_PROVIDER_CODES.has(code)) return "ambiguous";
  if (["PFA_PROVIDER_CIRCUIT_OPEN", "PFA_PROVIDER_UNAVAILABLE"].includes(code)) {
    return "provider_configuration";
  }
  if (status === 401 || status === 403 || status === 404) {
    return "provider_configuration";
  }
  if (status === 429 || code === "PFA_PROVIDER_BUSY") return "rate_limited";
  if (status === 409) return "conflict";
  if (
    error?.providerTransportError === true ||
    status === 408 ||
    status === 425 ||
    status >= 500 ||
    (error?.provider === "flutterwave" && /timed out|socket|network|ECONN/i.test(`${error?.message ?? ""}`))
  ) {
    return "ambiguous";
  }
  if ([400, 422].includes(status)) return "validation";
  return "internal";
}

function isRetryableProviderError(error) {
  return ["ambiguous", "rate_limited"].includes(classifyProviderError(error));
}

function sanitizePublicProviderMessage(value) {
  const normalized = `${value ?? ""}`.replace(/\s+/g, " ").trim();
  if (normalized.length < 3) return null;
  return normalized
    .replace(/\b\d{11}\b/g, "your NIN")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "your email")
    .replace(/\b(?:cus|va|chg)_[A-Za-z0-9_-]+\b/gi, "the provider record")
    .replace(/\bPFA-[A-Za-z0-9-]+\b/g, "the funding request")
    .slice(0, 220);
}

function publicProviderValidation(error, identityType = "nin") {
  const validations = Array.isArray(error?.responseBody?.validation_errors)
    ? error.responseBody.validation_errors
    : Array.isArray(error?.responseBody?.error?.validation_errors)
    ? error.responseBody.error.validation_errors
    : [];
  const validation = Array.isArray(validations)
    ? validations.find((entry) => entry?.message != null)
    : null;
  const fieldName = `${validation?.field_name ?? validation?.field ?? ""}`.toLowerCase();
  const providerMessage = sanitizePublicProviderMessage(validation?.message);
  let fallback =
    `Flutterwave could not verify this ${identityType.toUpperCase()}. Check that the ${identityType.toUpperCase()} and full name are correct, then try again.`;
  if (fieldName.includes("name")) {
    fallback = "Flutterwave could not verify the full name. Enter the name exactly as it appears on the NIN, then try again.";
  } else if (fieldName.includes("email")) {
    fallback = "Flutterwave rejected the email address. Check it and try again.";
  } else if (fieldName.includes("nin") || fieldName.includes("identity")) {
    fallback = "Flutterwave could not verify this NIN. Check the 11-digit NIN and full name, then try again.";
  }
  return {
    code: "PFA_PROVIDER_VALIDATION_FAILED",
    message: providerMessage ?? fallback,
  };
}

function provisioningTiming(account, config, nowMs = Date.now()) {
  const startedAtMs = timestampToMs(account?.provisioningStartedAt) ??
    timestampToMs(account?.createdAt) ?? nowMs;
  const deadlineAtMs = timestampToMs(account?.reconciliationDeadlineAt) ??
    startedAtMs + (Number(config?.provisioningReconciliationDeadlineMs) || 300_000);
  const elapsed = Math.max(0, nowMs - startedAtMs);
  const nextCheckpoint = PROVISIONING_CHECKPOINTS_MS.find(
    (checkpoint) => checkpoint > elapsed && startedAtMs + checkpoint <= deadlineAtMs
  );
  const baseDelayMs = nextCheckpoint == null
    ? Math.max(1_000, deadlineAtMs - nowMs)
    : Math.max(1_000, nextCheckpoint - elapsed);
  const jitteredDelayMs = Math.round(baseDelayMs * (0.9 + Math.random() * 0.2));
  return {
    startedAtMs,
    deadlineAtMs,
    elapsed,
    expired: nowMs >= deadlineAtMs,
    delayMs: Math.max(1_000, Math.min(jitteredDelayMs, Math.max(1_000, deadlineAtMs - nowMs))),
  };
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

  let activationCircuitCache = { checkedAt: 0, open: false, retryAfterMs: 0 };

  async function ensureActivationCircuitClosed() {
    if (typeof store.getProviderActivationCircuit !== "function") return;
    if (Date.now() - activationCircuitCache.checkedAt >= 5_000) {
      const circuit = await store.getProviderActivationCircuit();
      activationCircuitCache = { checkedAt: Date.now(), ...circuit };
    }
    if (!activationCircuitCache.open) return;
    const error = new Error(SERVICE_UNAVAILABLE_MESSAGE);
    error.code = "PFA_PROVIDER_CIRCUIT_OPEN";
    error.statusCode = 503;
    error.retryAfterMs = Math.max(1_000, Number(activationCircuitCache.retryAfterMs) || 60_000);
    throw error;
  }

  async function recordProviderConfigurationFailure(error) {
    if (providerErrorCode(error) === "PFA_PROVIDER_CIRCUIT_OPEN") {
      return activationCircuitCache;
    }
    if (typeof store.recordProviderActivationFailure !== "function") return null;
    let circuit;
    try {
      circuit = await store.recordProviderActivationFailure({
        code: providerErrorCode(error),
      });
    } catch (circuitError) {
      logger?.error?.({
        event: "permanent_funding_provider_activation_circuit_update_failed",
        code: providerErrorCode(circuitError),
      });
      return null;
    }
    activationCircuitCache = { checkedAt: Date.now(), ...circuit };
    if (circuit?.open) {
      logger?.error?.({
        event: "permanent_funding_provider_activation_circuit_opened",
        code: providerErrorCode(error),
        retryAfterMs: circuit.retryAfterMs,
      });
    }
    return circuit;
  }

  async function inspectProvisionedAccount(account, { deadlineAtMs = null } = {}) {
    if (asNonEmptyString(account?.providerCustomerId) == null) {
      return { outcome: "not_found", account: null };
    }
    await ensureActivationCircuitClosed();
    const provider = requireProvider();
    const pageSize = 50;
    const providerTimeoutMs = Number(config.activationProviderTimeoutMs) || 8_000;
    const maxPagesWithinLease = Math.max(
      1,
      Math.floor(((Number(config.leaseMs) || 60_000) - 5_000) / providerTimeoutMs)
    );
    const maxPages = Math.max(
      1,
      Math.min(
        20,
        maxPagesWithinLease,
        Number(config.reconciliationMaxPages) || 5
      )
    );
    const matchingByFingerprint = new Map();
    let completed = false;
    for (let page = 1; page <= maxPages; page += 1) {
      const remainingMs = deadlineAtMs == null
        ? providerTimeoutMs
        : Math.max(0, Number(deadlineAtMs) - Date.now());
      if (remainingMs < 1_000) {
        const error = new Error("Permanent funding account lookup will continue in the background.");
        error.code = "PFA_PROVISIONING_LOOKUP_DEFERRED";
        error.statusCode = 408;
        error.provider = "flutterwave";
        error.providerTransportError = true;
        throw error;
      }
      await reserveCapacity(1);
      const response = await provider.listVirtualAccounts({
        reference: account.reference,
        page,
        size: pageSize,
        traceId: account.traceId,
        timeoutMs: Math.min(providerTimeoutMs, remainingMs),
      });
      for (const candidate of Array.isArray(response.data) ? response.data : []) {
        if (asNonEmptyString(candidate?.reference) !== account.reference) continue;
        const stableKey = [
          asNonEmptyString(candidate?.id),
          asNonEmptyString(candidate?.reference),
          asNonEmptyString(candidate?.customer_id),
          `${candidate?.account_type ?? ""}`.toLowerCase(),
          asNonEmptyString(candidate?.account_number),
        ].join("|");
        matchingByFingerprint.set(stableKey, candidate);
      }
      if (!hasNextProviderPage(response, page, pageSize)) {
        completed = true;
        break;
      }
    }
    if (completed) {
      const matching = [...matchingByFingerprint.values()];
      if (matching.length === 0) return { outcome: "not_found", account: null };
      const exact = matching.filter(
        (candidate) =>
          asNonEmptyString(candidate?.customer_id) === account.providerCustomerId &&
          `${candidate?.account_type ?? ""}`.toLowerCase() === "static"
      );
      if (matching.length === 1 && exact.length === 1) {
        return { outcome: "exact_match", account: exact[0] };
      }
      return {
        outcome: matching.length > 1
          ? "multiple_conflicting_records"
          : "ownership_mismatch",
        account: null,
      };
    }
    const error = new Error(
      "Flutterwave virtual-account lookup exceeded the safe pagination limit."
    );
    error.code = "PFA_PROVISIONING_LOOKUP_INCOMPLETE";
    error.statusCode = 503;
    throw error;
  }

  async function findProvisionedAccount(account) {
    const result = await inspectProvisionedAccount(account);
    return result.outcome === "exact_match" ? result.account : null;
  }

  async function reconcileProvisioning(account, { finalAttempt = false } = {}) {
    const timing = provisioningTiming(account, config);
    const finalCheck = finalAttempt || timing.expired;
    logger?.info?.({
      event: "permanent_funding_provisioning_reconcile_started",
      uid: account.uid,
      accountVersion: account.accountVersion,
      provisioningStage: account.provisioningStage ??
        (account.providerCustomerId == null ? "customer" : "confirmation"),
      attemptCount: Number(account.attemptCount ?? 0),
      provisioningAgeMs: timing.elapsed,
      finalCheck,
    });
    try {
      if (account.providerCustomerId == null) {
        await ensureActivationCircuitClosed();
        const provider = requireProvider();
        const name = splitCustomerName(account.fullName);
        await reserveCapacity(1);
        const customer = await provider.createV4Customer({
          ...name,
          email: account.email,
          idempotencyKey: account.customerIdempotencyKey,
          traceId: account.traceId,
          timeoutMs: config.activationProviderTimeoutMs,
        });
        const customerId = asNonEmptyString(customer?.id);
        if (customerId == null) throw new Error("Flutterwave did not return a customer id.");
        account = await store.markCustomerCreated({ uid: account.uid, customerId });
        logger?.info?.({
          event: "permanent_funding_customer_recovered",
          uid: account.uid,
          accountVersion: account.accountVersion,
          provisioningAgeMs: timing.elapsed,
        });
      }
      const inspection = await inspectProvisionedAccount(account);
      if (inspection.outcome === "exact_match") {
        logger?.info?.({
          event: "permanent_funding_provisioning_reconcile_found",
          uid: account.uid,
          accountVersion: account.accountVersion,
          provisioningAgeMs: timing.elapsed,
        });
        return store.markActive({ uid: account.uid, providerAccount: inspection.account });
      }
      if (["ownership_mismatch", "multiple_conflicting_records"].includes(inspection.outcome)) {
        return store.markProvisioningReview({
          uid: account.uid,
          code: inspection.outcome === "ownership_mismatch"
            ? "PFA_PROVIDER_OWNERSHIP_CONFLICT"
            : "PFA_PROVIDER_MULTIPLE_ACCOUNTS",
          message:
            "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
        });
      }
      logger?.info?.({
        event: "permanent_funding_provisioning_reconcile_not_found",
        uid: account.uid,
        accountVersion: account.accountVersion,
        provisioningAgeMs: timing.elapsed,
        finalCheck,
      });
      if (finalCheck) {
        return store.markRetryRequired({
          uid: account.uid,
          code: "PFA_CONFIRMATION_UNAVAILABLE",
          message: RESUME_MESSAGE,
          userAction: "reenter_identity",
        });
      }
      return store.markReconciliationPending({
        uid: account.uid,
        code: "ACCOUNT_CREATION_PENDING",
        message: "Checking whether Flutterwave created the account.",
        stage: account.providerCustomerId == null ? "customer" : "confirmation",
        delayMs: timing.delayMs,
      });
    } catch (error) {
      const classification = classifyProviderError(error);
      let result;
      if (classification === "provider_configuration") {
        const circuit = await recordProviderConfigurationFailure(error);
        result = await store.markRetryRequired({
          uid: account.uid,
          code: "PFA_SERVICE_UNAVAILABLE",
          providerCode: providerErrorCode(error),
          message: SERVICE_UNAVAILABLE_MESSAGE,
          retryAfterMs: Math.max(
            Number(error?.retryAfterMs) || 0,
            Number(circuit?.retryAfterMs) || 60_000
          ),
          userAction: "retry_after",
        });
      } else if (classification === "ownership_conflict") {
        result = await store.markProvisioningReview({
          uid: account.uid,
          code: providerErrorCode(error),
          message:
            "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
        });
      } else if (classification === "internal") {
        result = await store.markRetryRequired({
          uid: account.uid,
          code: "PFA_SERVICE_UNAVAILABLE",
          providerCode: providerErrorCode(error),
          message: SERVICE_UNAVAILABLE_MESSAGE,
          retryAfterMs: 60_000,
          userAction: "retry_after",
        });
      } else if (finalCheck) {
        const waitForProvider = classification === "rate_limited";
        result = await store.markRetryRequired({
          uid: account.uid,
          code: waitForProvider ? "PFA_PROVIDER_BUSY" : "PFA_CONFIRMATION_UNAVAILABLE",
          providerCode: providerErrorCode(error),
          message: waitForProvider
            ? "Flutterwave is busy right now. Wait a moment and try again."
            : RESUME_MESSAGE,
          retryAfterMs: waitForProvider ? error?.retryAfterMs : null,
          userAction: waitForProvider ? "retry_after" : "reenter_identity",
        });
      } else {
        result = await store.markReconciliationPending({
          uid: account.uid,
          code: providerErrorCode(error),
          providerType: error?.providerErrorType,
          message: "Flutterwave account status is temporarily unavailable.",
          stage: account.providerCustomerId == null ? "customer" : "confirmation",
          delayMs: Math.max(Number(error?.retryAfterMs) || 0, timing.delayMs),
        });
      }
      logger?.warn?.({
        event: "permanent_funding_provisioning_reconcile_error",
        uid: account.uid,
        accountVersion: account.accountVersion,
        classification,
        code: providerErrorCode(error),
        statusCode: Number(error?.statusCode ?? 0),
        provisioningAgeMs: timing.elapsed,
      });
      return result;
    }
  }

  async function callCreateWithSingleRecovery({ uid, stage, deadlineAtMs, run }) {
    const runWithinBudget = async () => {
      const remainingMs = Math.max(0, Number(deadlineAtMs) - Date.now());
      if (remainingMs < 1_000) {
        const error = new Error("Permanent funding activation request budget expired.");
        error.code = "PFA_ACTIVATION_BUDGET_EXPIRED";
        error.provider = "flutterwave";
        error.providerTransportError = true;
        error.statusCode = 408;
        throw error;
      }
      return run(Math.min(Number(config.activationProviderTimeoutMs) || 8_000, remainingMs));
    };
    try {
      await ensureActivationCircuitClosed();
      await reserveCapacity(1);
      return await runWithinBudget();
    } catch (error) {
      if (classifyProviderError(error) !== "ambiguous") throw error;
      logger?.warn?.({
        event: "permanent_funding_create_idempotent_replay",
        uid,
        provisioningStage: stage,
        code: providerErrorCode(error),
        statusCode: Number(error?.statusCode ?? 0),
      });
      await ensureActivationCircuitClosed();
      await reserveCapacity(1);
      return runWithinBudget();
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
    const submittedName = splitCustomerName(fullName);
    const identity = providerIdentity(uid);
    const provisioningStartedAtMs = Date.now();
    const activationDeadlineAtMs =
      provisioningStartedAtMs + (Number(config.activationRequestBudgetMs) || 20_000);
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
      foregroundDeadlineAt: new Date(
        provisioningStartedAtMs + (Number(config.provisioningForegroundDeadlineMs) || 25_000)
      ),
      reconciliationDeadlineAt: new Date(
        provisioningStartedAtMs +
          (Number(config.provisioningReconciliationDeadlineMs) || 300_000)
      ),
      resumeAvailableAt: new Date(
        provisioningStartedAtMs +
          (Number(config.provisioningResumeAfterMs) || 90_000)
      ),
      firstRecoveryAt: new Date(activationDeadlineAtMs + 1_000),
      ...identity,
    });
    let account = reservation.account;
    const name = account.fullName == null
      ? submittedName
      : splitCustomerName(account.fullName);
    if (account.state === "ACTIVE") return account;
    if (account.providerCustomerId != null) {
      try {
        const inspection = await inspectProvisionedAccount(account, {
          deadlineAtMs: activationDeadlineAtMs,
        });
        const reconciled = inspection.outcome === "exact_match"
          ? inspection.account
          : null;
        if (reconciled != null) {
          return store.markActive({ uid, providerAccount: reconciled });
        }
        if (["ownership_mismatch", "multiple_conflicting_records"].includes(inspection.outcome)) {
          return store.markProvisioningReview({
            uid,
            code: inspection.outcome === "ownership_mismatch"
              ? "PFA_PROVIDER_OWNERSHIP_CONFLICT"
              : "PFA_PROVIDER_MULTIPLE_ACCOUNTS",
            message:
              "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
          });
        }
      } catch (_) {
        // The same provider idempotency keys below make an in-request retry safe.
      }
    }

    try {
      const provider = requireProvider();
      if (account.providerCustomerId == null) {
        const customer = await callCreateWithSingleRecovery({
          uid,
          stage: "customer",
          deadlineAtMs: activationDeadlineAtMs,
          run: (timeoutMs) => provider.createV4Customer({
            ...name,
            email: account.email ?? email,
            idempotencyKey: account.customerIdempotencyKey,
            traceId: account.traceId,
            timeoutMs,
          }),
        });
        const customerId = asNonEmptyString(customer?.id);
        if (customerId == null) throw new Error("Flutterwave did not return a customer id.");
        account = await store.markCustomerCreated({ uid, customerId });
      }
      const providerAccount = await callCreateWithSingleRecovery({
        uid,
        stage: "virtual_account",
        deadlineAtMs: activationDeadlineAtMs,
        run: (timeoutMs) => provider.createStaticVirtualAccount({
          reference: account.reference,
          customerId: account.providerCustomerId,
          narration: `DigiCamp - ${account.fullName ?? fullName}`,
          identityType,
          identityNumber,
          idempotencyKey: account.accountIdempotencyKey,
          traceId: account.traceId,
          timeoutMs,
        }),
      });
      return await store.markActive({ uid, providerAccount });
    } catch (error) {
      const code = providerErrorCode(error);
      const classification = classifyProviderError(error);
      if (classification === "ambiguous") {
        logger?.warn?.({
          event: "permanent_funding_activation_outcome_unknown",
          uid,
          code,
          statusCode: Number(error?.statusCode ?? 0),
          classification,
          provisioningStage:
            account.providerCustomerId == null ? "customer" : "virtual_account",
        });
        const timing = provisioningTiming(account, config);
        return store.markReconciliationPending({
          uid,
          code,
          providerType: error?.providerErrorType,
          message: "Checking whether Flutterwave created the account.",
          stage: account.providerCustomerId == null ? "customer" : "confirmation",
          delayMs: timing.delayMs,
        });
      }
      if (classification === "rate_limited") {
        return store.markRetryRequired({
          uid,
          code: "PFA_PROVIDER_BUSY",
          message: "Flutterwave is busy right now. Wait a moment and try again.",
          retryAfterMs: error?.retryAfterMs,
        });
      }
      if (classification === "ownership_conflict") {
        logger?.error?.({
          event: "permanent_funding_activation_ownership_review_required",
          uid,
          code,
          statusCode: Number(error?.statusCode ?? 0),
          classification,
        });
        return store.markProvisioningReview({
          uid,
          code,
          message:
            "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
        });
      }
      if (["provider_configuration", "internal"].includes(classification)) {
        const circuit = classification === "provider_configuration"
          ? await recordProviderConfigurationFailure(error)
          : null;
        logger?.error?.({
          event: "permanent_funding_activation_service_unavailable",
          uid,
          code,
          statusCode: Number(error?.statusCode ?? 0),
          classification,
          circuitOpen: circuit?.open === true,
        });
        return store.markRetryRequired({
          uid,
          code: "PFA_SERVICE_UNAVAILABLE",
          providerCode: code,
          message: SERVICE_UNAVAILABLE_MESSAGE,
          retryAfterMs: Math.max(
            Number(error?.retryAfterMs) || 0,
            Number(circuit?.retryAfterMs) || 60_000
          ),
          userAction: "retry_after",
        });
      }
      if (classification === "conflict") {
        try {
          const inspection = await inspectProvisionedAccount(account, {
            deadlineAtMs: activationDeadlineAtMs,
          });
          if (inspection.outcome === "exact_match") {
            return store.markActive({ uid, providerAccount: inspection.account });
          }
          if (["ownership_mismatch", "multiple_conflicting_records"].includes(inspection.outcome)) {
            return store.markProvisioningReview({
              uid,
              code: inspection.outcome === "ownership_mismatch"
                ? "PFA_PROVIDER_OWNERSHIP_CONFLICT"
                : "PFA_PROVIDER_MULTIPLE_ACCOUNTS",
              message:
                "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
            });
          }
        } catch (lookupError) {
          logger?.warn?.({
            event: "permanent_funding_conflict_lookup_unavailable",
            uid,
            code: providerErrorCode(lookupError),
            statusCode: Number(lookupError?.statusCode ?? 0),
          });
        }
        const timing = provisioningTiming(account, config);
        return store.markReconciliationPending({
          uid,
          code,
          message: "Checking whether Flutterwave created the account.",
          stage: "confirmation",
          delayMs: timing.delayMs,
        });
      }
      const publicError = publicProviderValidation(error, identityType);
      logger?.warn?.({
        event: "permanent_funding_activation_rejected",
        uid,
        code,
        statusCode: Number(error?.statusCode ?? 0),
        classification,
      });
      return store.markActionRequired({
        uid,
        code: publicError.code,
        message: publicError.message,
      });
    }
  }

  async function reconcileProvisioningReview(uid) {
    const account = await store.getAccount(uid);
    if (account?.state !== "PROVISIONING_REVIEW") {
      const error = new Error("Permanent funding provisioning review was not found.");
      error.code = "PFA_PROVISIONING_REVIEW_NOT_FOUND";
      error.statusCode = 404;
      throw error;
    }
    const found = await findProvisionedAccount(account);
    if (found == null) return account;
    return store.markActive({ uid, providerAccount: found });
  }

  async function closeProvisioningReview(uid, { adminId, reason } = {}) {
    const account = await store.getAccount(uid);
    if (account?.state !== "PROVISIONING_REVIEW") {
      const error = new Error("Permanent funding provisioning review was not found.");
      error.code = "PFA_PROVISIONING_REVIEW_NOT_FOUND";
      error.statusCode = 404;
      throw error;
    }
    const found = await findProvisionedAccount(account);
    if (found != null) return store.markActive({ uid, providerAccount: found });
    logger?.warn?.({
      event: "permanent_funding_provisioning_review_closed",
      uid,
      accountVersion: account.accountVersion,
      adminId,
    });
    return store.markActionRequired({
      uid,
      code: "PFA_PROVISIONING_NOT_CREATED",
      message: "Flutterwave did not create this funding account. Re-enter your NIN to try again.",
      actorId: adminId,
      actorReason: reason,
    });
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
        "PROVISIONING_REVIEW",
        "RETRY_REQUIRED",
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
    inspectProvisionedAccount,
    prepareAccountDeletion,
    processChargeId,
    reconcileProvisioningReview,
    closeProvisioningReview,
    reconcileProvisioning,
    reserveCapacity,
  };
}

module.exports = {
  createPermanentFundingAccountService,
  classifyProviderError,
  isRetryableProviderError,
  hasNextProviderPage,
  providerErrorCode,
  providerIdentity,
  retryDelayMs,
  splitCustomerName,
};
