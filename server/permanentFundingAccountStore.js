const money = require("./money");
const { DEFERRED_PROVIDER_EVIDENCE_COLLECTION, retainProviderEvidence, unwrapDeferredEvidence } =
  require("./walletDeferredEvidence");
const crypto = require("node:crypto");
const { FieldPath, FieldValue, Timestamp } = require("firebase-admin/firestore");

const {
  lagosLimitKeys,
} = require("./permanentFundingMoney");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  AccountDeletionCancelledFundsReceivedError,
  isActiveAccountDeletionStatus,
} = require("./accountDeletionPolicy");
const {
  ACCOUNT_DELETION_REQUESTS_COLLECTION,
} = require("./accountDeletionStore");

const {
  buildUserFractionalLiabilityAccountId,
  buildPlatformFeeRevenueAccountId,
  userAccountingLine,
  platformAccountingLine,
} = require("./walletStore");

const ACCOUNTS_COLLECTION = "permanent_funding_accounts";
const CUSTOMER_INDEX_COLLECTION = "permanent_funding_customer_index";
const VIRTUAL_ACCOUNT_INDEX_COLLECTION = "permanent_funding_virtual_account_index";
const REFERENCE_INDEX_COLLECTION = "permanent_funding_reference_index";
const WEBHOOK_EVENTS_COLLECTION = "permanent_funding_webhook_events";
const DEPOSITS_COLLECTION = "permanent_funding_deposits";
const REMAINDERS_COLLECTION = "permanent_funding_remainders";
const LIMIT_COUNTERS_COLLECTION = "permanent_funding_limit_counters";
const AUDIT_COLLECTION = "permanent_funding_audit";
const RUNTIME_COLLECTION = "permanent_funding_runtime";
const LEGACY_PROVISIONING_RECOVERY_AGE_MS = 60_000;
const PROVIDER_RATE_LIMITS_COLLECTION = "permanent_funding_provider_rate_limits";
const IDENTITY_CLAIMS_COLLECTION = "permanent_funding_identity_claims";
const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";
const IDENTITY_UNAVAILABLE_MESSAGE =
  "We could not confirm the identity link for this account. Contact DigiCamp support.";

const PENDING_ACCOUNT_STATES = new Set([
  "PROVISIONING_CUSTOMER",
  "PROVISIONING_ACCOUNT",
  "RECONCILING_CREATE",
  "PROVISIONING_REVIEW",
]);
const RESERVED_ACCOUNT_STATES = new Set([
  ...PENDING_ACCOUNT_STATES,
  "RETRY_REQUIRED",
]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function customerBindingError() {
  const error = new Error("Permanent funding customer ownership requires review.");
  error.code = "PFA_CUSTOMER_BINDING_CONFLICT";
  throw error;
}

function providerOwnershipConflict(code, message) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 409;
  return error;
}

function requireString(value, fieldName) {
  const normalized = asNonEmptyString(value);
  if (normalized == null) throw new Error(`${fieldName} is required.`);
  return normalized;
}

function identityUnavailableError() {
  const error = new Error(IDENTITY_UNAVAILABLE_MESSAGE);
  error.code = "PFA_IDENTITY_UNAVAILABLE";
  error.statusCode = 409;
  return error;
}

function identityTypeLabel(identityType) {
  const normalized = asNonEmptyString(identityType)?.toLowerCase();
  return normalized === "nin" ? "NIN" : normalized === "bvn" ? "BVN" : null;
}

function identityAlreadyLinkedError(identityType) {
  const label = identityTypeLabel(identityType);
  const error = new Error(
    label == null
      ? "This identification number is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support."
      : `This ${label} is already linked to another DigiCamp account. Sign in to the account that originally used it, or contact support.`
  );
  error.code =
    label == null ? "PFA_IDENTITY_ALREADY_LINKED" : `PFA_${label}_ALREADY_LINKED`;
  error.statusCode = 409;
  return error;
}

function identityMismatchError() {
  const error = new Error(
    "This DigiCamp account is already linked to different identification details. Use the NIN or BVN originally linked to this account, or contact support."
  );
  error.code = "PFA_IDENTITY_MISMATCH";
  error.statusCode = 409;
  return error;
}

function permanentFundingWalletNotReadyError(reason) {
  const error = new Error(
    "Your DigiCamp wallet setup is incomplete. Contact DigiCamp support before creating a permanent funding account."
  );
  error.code = "PFA_WALLET_NOT_READY";
  error.statusCode = 409;
  error.reason = reason;
  return error;
}

function assertPermanentFundingWalletReady(snapshot, uid) {
  if (!snapshot?.exists) {
    throw permanentFundingWalletNotReadyError("wallet_missing");
  }
  const wallet = snapshot.data() ?? {};
  if (wallet.userId !== uid) {
    throw permanentFundingWalletNotReadyError("wallet_owner_mismatch");
  }
  if (wallet.currency !== "NGN") {
    throw permanentFundingWalletNotReadyError("wallet_currency_invalid");
  }
  for (const field of [
    "availableBalance",
    "pendingBalance",
    "pendingWithdrawalBalance",
    "totalDeposited",
    "totalSpent",
  ]) {
    if (!Number.isSafeInteger(wallet[field]) || wallet[field] < 0) {
      throw permanentFundingWalletNotReadyError(`wallet_${field}_invalid`);
    }
  }
  return wallet;
}

function normalizeIdentityClaims(value, identityType) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 10) {
    const error = new Error("Permanent funding identity security is unavailable.");
    error.code = "PFA_IDENTITY_SECURITY_UNAVAILABLE";
    error.statusCode = 503;
    throw error;
  }
  const normalizedType = requireString(identityType, "identityType").toLowerCase();
  const seen = new Set();
  const claims = value.map((candidate) => {
    const claimId = requireString(candidate?.claimId, "identityClaims.claimId");
    const keyVersion = requireString(
      candidate?.keyVersion,
      "identityClaims.keyVersion"
    );
    const namespace = requireString(
      candidate?.namespace,
      "identityClaims.namespace"
    );
    const candidateType = requireString(
      candidate?.identityType,
      "identityClaims.identityType"
    ).toLowerCase();
    if (
      !/^[a-f0-9]{64}$/.test(claimId) ||
      !/^[A-Za-z0-9_-]{1,32}$/.test(keyVersion) ||
      !/^[a-z0-9_-]{2,32}$/.test(namespace) ||
      candidateType !== normalizedType ||
      seen.has(claimId)
    ) {
      const error = new Error("Permanent funding identity security is unavailable.");
      error.code = "PFA_IDENTITY_SECURITY_UNAVAILABLE";
      error.statusCode = 503;
      throw error;
    }
    seen.add(claimId);
    return {
      claimId,
      keyVersion,
      namespace,
      identityType: candidateType,
      current: candidate?.current === true,
    };
  });
  if (claims.filter((claim) => claim.current).length !== 1) {
    const error = new Error("Permanent funding identity security is unavailable.");
    error.code = "PFA_IDENTITY_SECURITY_UNAVAILABLE";
    error.statusCode = 503;
    throw error;
  }
  return claims;
}

function safeMessage(value) {
  return `${value ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 300) || null;
}

function timestampToIso(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  if (typeof value.toMillis === "function") return new Date(value.toMillis()).toISOString();
  return null;
}

function publicStatusForState(state) {
  if (PENDING_ACCOUNT_STATES.has(state)) return "pending";
  return {
    ACTIVE: "active",
    ACTION_REQUIRED: "action_required",
    RETRY_REQUIRED: "action_required",
    SUSPENDING: "suspended",
    SUSPENDED: "suspended",
    DEACTIVATING: "suspended",
    DEACTIVATED: "deactivated",
  }[state] ?? "not_activated";
}

function serializeAccount(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    uid: data.uid ?? snapshot.id,
    state: data.state ?? "NOT_ACTIVATED",
    publicStatus: publicStatusForState(data.state),
    accountVersion: Number(data.accountVersion ?? 0),
    clientRequestId: data.clientRequestId ?? null,
    fullName: data.fullName ?? null,
    email: data.email ?? null,
    identityType: data.identityType ?? null,
    identityClaimId: data.identityClaimId ?? null,
    identityClaimKeyVersion: data.identityClaimKeyVersion ?? null,
    consentVersion: data.consentVersion ?? null,
    consentedAt: data.consentedAt ?? null,
    reference: data.reference ?? null,
    customerIdempotencyKey: data.customerIdempotencyKey ?? null,
    accountIdempotencyKey: data.accountIdempotencyKey ?? null,
    traceId: data.traceId ?? null,
    providerCustomerId: data.providerCustomerId ?? null,
    providerVirtualAccountId: data.providerVirtualAccountId ?? null,
    providerStatus: data.providerStatus ?? null,
    provisioningStage: data.provisioningStage ?? null,
    provisioningStartedAt: data.provisioningStartedAt ?? null,
    foregroundDeadlineAt: data.foregroundDeadlineAt ?? null,
    reconciliationDeadlineAt: data.reconciliationDeadlineAt ?? null,
    resumeAvailableAt: data.resumeAvailableAt ?? null,
    accountNumber: data.accountNumber ?? null,
    bankName: data.bankName ?? null,
    accountName: data.accountName ?? null,
    currency: data.currency ?? "NGN",
    attemptCount: Number(data.attemptCount ?? 0),
    nextAttemptAt: data.nextAttemptAt ?? null,
    lastErrorCode: data.lastErrorCode ?? null,
    lastErrorMessage: data.lastErrorMessage ?? null,
    initialProviderErrorCode: data.initialProviderErrorCode ?? null,
    lastProviderErrorCode: data.lastProviderErrorCode ?? null,
    lastProviderErrorType: data.lastProviderErrorType ?? null,
    publicErrorCode: data.publicErrorCode ?? null,
    publicErrorMessage: data.publicErrorMessage ?? null,
    reasonCode: data.reasonCode ?? null,
    userAction: data.userAction ?? null,
    retryAfterMs: data.retryAfterMs != null && Number.isFinite(Number(data.retryAfterMs))
      ? Math.max(0, Number(data.retryAfterMs))
      : null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    activatedAt: data.activatedAt ?? null,
    suspendedAt: data.suspendedAt ?? null,
    deactivatedAt: data.deactivatedAt ?? null,
    deactivationReason: data.deactivationReason ?? null,
  };
}

function publicAccount(account, { fractionalRemainderKobo = 0 } = {}) {
  if (account == null) {
    return { status: "not_activated", fractionalRemainderKobo: 0 };
  }
  const nowMs = Date.now();
  const provisioningStartedMs = account.provisioningStartedAt?.toMillis?.() ??
    account.provisioningStartedAt?.getTime?.() ?? null;
  const resumeAvailableMs = account.resumeAvailableAt?.toMillis?.() ??
    account.resumeAvailableAt?.getTime?.() ??
    (Number.isFinite(provisioningStartedMs) ? provisioningStartedMs + 90_000 : null);
  const canResumeReconciliation =
    new Set([
      "PROVISIONING_CUSTOMER",
      "PROVISIONING_ACCOUNT",
      "RECONCILING_CREATE",
    ]).has(account.state) &&
    Number.isFinite(resumeAvailableMs) &&
    nowMs >= resumeAvailableMs;
  const publicStatus = canResumeReconciliation
    ? "action_required"
    : account.publicStatus;
  const result = {
    status: publicStatus,
    accountVersion: account.accountVersion,
    identityType: account.identityType,
    fractionalRemainderKobo: Math.max(0, Number(fractionalRemainderKobo) || 0),
    updatedAt: timestampToIso(account.updatedAt),
  };
  if (publicStatus === "pending") {
    const foregroundDeadlineMs = account.foregroundDeadlineAt?.toMillis?.() ??
      account.foregroundDeadlineAt?.getTime?.() ?? null;
    const nextAttemptMs = account.nextAttemptAt?.toMillis?.() ??
      account.nextAttemptAt?.getTime?.() ?? null;
    const inManualReview = account.state === "PROVISIONING_REVIEW";
    const foregroundExpired = Number.isFinite(foregroundDeadlineMs) && nowMs >= foregroundDeadlineMs;
    result.phase = inManualReview
      ? "manual_review"
      : foregroundExpired
      ? "background_confirmation"
      : "foreground_confirmation";
    result.message = account.publicErrorMessage ?? (inManualReview
      ? "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support."
      : foregroundExpired
      ? "We are still confirming your funding account. You can leave this screen safely."
      : "We are confirming your funding account with Flutterwave.");
    result.canLeave = foregroundExpired || inManualReview;
    result.reasonCode = inManualReview
      ? account.reasonCode ?? "PFA_PROVISIONING_REVIEW_REQUIRED"
      : account.reasonCode ?? account.publicErrorCode ?? null;
    result.userAction = inManualReview ? "contact_support" : "wait";
    result.foregroundDeadlineAt = timestampToIso(account.foregroundDeadlineAt);
    if (Number.isFinite(nextAttemptMs)) {
      result.nextPollAfterMs = Math.max(1_000, Math.min(30_000, nextAttemptMs - nowMs + 750));
    } else {
      result.nextPollAfterMs = inManualReview ? 30_000 : 5_000;
    }
    if (account.publicErrorCode != null) result.errorCode = account.publicErrorCode;
  }
  if (publicStatus === "active") {
    result.account = {
      accountNumber: account.accountNumber,
      bankName: account.bankName,
      accountName: account.accountName,
      currency: account.currency,
    };
  }
  if (publicStatus === "action_required") {
    result.message =
      (canResumeReconciliation
        ? "We could not yet confirm whether Flutterwave completed setup. Re-enter your NIN to safely resume this request."
        : account.lastErrorMessage) ??
      "We could not finish creating your account. Please enter your details again.";
    result.reasonCode = canResumeReconciliation
      ? "PFA_CONFIRMATION_UNAVAILABLE"
      : account.reasonCode ?? account.publicErrorCode ?? null;
    result.userAction = canResumeReconciliation
      ? "reenter_identity"
      : account.userAction ?? "edit_details";
    if (account.publicErrorCode != null) result.errorCode = account.publicErrorCode;
    if (account.retryAfterMs != null) result.retryAfterMs = account.retryAfterMs;
  }
  if (publicStatus === "suspended") {
    result.message =
      "This funding account is unavailable. Contact DigiCamp support if you need help.";
  }
  return result;
}

function createPermanentFundingAccountStore({ firestore, wallets } = {}) {
  if (!firestore) throw new Error("firestore is required.");
  if (!wallets) throw new Error("wallets is required.");

  const accounts = firestore.collection(ACCOUNTS_COLLECTION);
  const customerIndexes = firestore.collection(CUSTOMER_INDEX_COLLECTION);
  const virtualAccountIndexes = firestore.collection(VIRTUAL_ACCOUNT_INDEX_COLLECTION);
  const referenceIndexes = firestore.collection(REFERENCE_INDEX_COLLECTION);
  const webhookEvents = firestore.collection(WEBHOOK_EVENTS_COLLECTION);
  const deposits = firestore.collection(DEPOSITS_COLLECTION);
  const remainders = firestore.collection(REMAINDERS_COLLECTION);
  const counters = firestore.collection(LIMIT_COUNTERS_COLLECTION);
  const audits = firestore.collection(AUDIT_COLLECTION);
  const runtime = firestore.collection(RUNTIME_COLLECTION);
  const providerRateLimits = firestore.collection(PROVIDER_RATE_LIMITS_COLLECTION);
  const identityClaims = firestore.collection(IDENTITY_CLAIMS_COLLECTION);

  const accountRef = (uid) => accounts.doc(requireString(uid, "uid"));
  const depositRef = (chargeId) => deposits.doc(requireString(chargeId, "chargeId"));
  const remainderRef = (uid) => remainders.doc(requireString(uid, "uid"));
  const dayCounterRef = (uid, dayKey) => counters.doc(`${uid}_day_${dayKey}`);
  const monthCounterRef = (uid, monthKey) => counters.doc(`${uid}_month_${monthKey}`);

  async function readCustomerBinding(reader, customerIndex, accountSnapshot) {
    const index = customerIndex.data();
    const live = accountSnapshot.data();
    const customerId = customerIndex.id;
    if (!index || index.providerCustomerId !== customerId || index.uid !== accountSnapshot.id ||
        live?.uid !== index.uid || !Number.isSafeInteger(index.accountVersion) ||
        index.accountVersion < 1 || !Number.isSafeInteger(live.accountVersion) ||
        index.accountVersion > live.accountVersion) customerBindingError();
    const current = index.accountVersion === live.accountVersion;
    const virtualAccountId = asNonEmptyString(index.providerVirtualAccountId) ??
      (current ? asNonEmptyString(live.providerVirtualAccountId) : null);
    if (!virtualAccountId || (current && (live.providerCustomerId !== customerId ||
      live.providerVirtualAccountId !== virtualAccountId))) customerBindingError();
    const virtualIndex = (await reader.get(virtualAccountIndexes.doc(virtualAccountId))).data();
    if (virtualIndex?.uid !== index.uid || virtualIndex.accountVersion !== index.accountVersion ||
        virtualIndex.providerVirtualAccountId !== virtualAccountId ||
        (virtualIndex.providerCustomerId != null && virtualIndex.providerCustomerId !== customerId) ||
        (!current && virtualIndex.providerCustomerId !== customerId)) customerBindingError();
    return {
      uid: index.uid, providerCustomerId: customerId, providerVirtualAccountId: virtualAccountId,
      accountVersion: index.accountVersion,
    };
  }

  async function getAccount(uid) {
    return serializeAccount(await accountRef(uid).get());
  }

  async function getRemainderKobo(uid) {
    const snapshot = await remainderRef(uid).get();
    const value = Number(snapshot.data()?.amountKobo ?? 0);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  async function getPublicAccount(uid) {
    const [account, fractionalRemainderKobo] = await Promise.all([
      getAccount(uid),
      getRemainderKobo(uid),
    ]);
    return publicAccount(account, { fractionalRemainderKobo });
  }

  async function reserveActivation({
    uid,
    clientRequestId,
    fullName,
    email,
    identityType,
    identityClaims: identityClaimCandidates,
    consentVersion,
    reference,
    customerIdempotencyKey,
    accountIdempotencyKey,
    traceId,
    foregroundDeadlineAt,
    reconciliationDeadlineAt,
    resumeAvailableAt,
    firstRecoveryAt,
  } = {}) {
    const normalizedUid = requireString(uid, "uid");
    const normalizedRequestId = requireString(clientRequestId, "clientRequestId");
    const normalizedReference = requireString(reference, "reference");
    const normalizedIdentityClaims = normalizeIdentityClaims(
      identityClaimCandidates,
      identityType
    );
    const currentIdentityClaim = normalizedIdentityClaims.find(
      (claim) => claim.current
    );
    const normalizedIdentityType = currentIdentityClaim.identityType;
    const ref = accountRef(normalizedUid);
    const walletRef = wallets.walletRef(normalizedUid);
    const referenceRef = referenceIndexes.doc(normalizedReference);
    const claimRefs = normalizedIdentityClaims.map((claim) =>
      identityClaims.doc(claim.claimId)
    );

    const reservation = await firestore.runTransaction(async (transaction) => {
      const [existingSnapshot, walletSnapshot, referenceSnapshot, ...claimSnapshots] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletRef),
        transaction.get(referenceRef),
        ...claimRefs.map((claimRef) => transaction.get(claimRef)),
      ]);
      const existing = serializeAccount(existingSnapshot);
      const wallet = assertPermanentFundingWalletReady(
        walletSnapshot,
        normalizedUid
      );
      if (wallet.accountDeletionPending === true) {
        const error = new Error("Account deletion is in progress.");
        error.code = "wallet/account-deletion-pending";
        error.statusCode = 409;
        throw error;
      }
      if (existing?.state === "ACTIVE") {
        const retainedIndex = normalizedIdentityClaims.findIndex(
          (claim) => claim.claimId === existing.identityClaimId
        );
        if (retainedIndex < 0) throw identityMismatchError();
        const retainedSnapshot = claimSnapshots[retainedIndex];
        if (
          !retainedSnapshot?.exists ||
          retainedSnapshot.data()?.uid !== normalizedUid ||
          retainedSnapshot.data()?.state !== "active" ||
          Number(retainedSnapshot.data()?.accountVersion ?? 0) !==
            existing.accountVersion ||
          retainedSnapshot.data()?.accountReference !== existing.reference
        ) {
          throw identityUnavailableError();
        }
        if (existing.identityClaimId === currentIdentityClaim.claimId) {
          return { created: false, account: existing };
        }
        const currentSnapshot = claimSnapshots.find(
          (snapshot) => snapshot.id === currentIdentityClaim.claimId
        );
        if (currentSnapshot?.exists) {
          if (currentSnapshot.data()?.uid !== normalizedUid) {
            throw identityAlreadyLinkedError(normalizedIdentityType);
          }
          throw identityUnavailableError();
        }
        const now = FieldValue.serverTimestamp();
        transaction.create(identityClaims.doc(currentIdentityClaim.claimId), {
          schemaVersion: 1,
          keyVersion: currentIdentityClaim.keyVersion,
          namespace: currentIdentityClaim.namespace,
          identityType: currentIdentityClaim.identityType,
          uid: normalizedUid,
          state: "active",
          accountVersion: existing.accountVersion,
          accountReference: existing.reference,
          clientRequestId: existing.clientRequestId,
          createdAt: now,
          activatedAt: retainedSnapshot.data()?.activatedAt ?? now,
          updatedAt: now,
        });
        transaction.set(
          ref,
          {
            identityClaimId: currentIdentityClaim.claimId,
            identityClaimKeyVersion: currentIdentityClaim.keyVersion,
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.delete(retainedSnapshot.ref);
        return { created: false, account: existing };
      }
      if (RESERVED_ACCOUNT_STATES.has(existing?.state)) {
        const matchingIndex = normalizedIdentityClaims.findIndex(
          (claim) => claim.claimId === existing.identityClaimId
        );
        const matchingClaim = claimSnapshots[matchingIndex];
        if (matchingIndex < 0) throw identityMismatchError();
        if (
          !matchingClaim?.exists ||
          matchingClaim.data()?.uid !== normalizedUid ||
          matchingClaim.data()?.state !== "reserved" ||
          Number(matchingClaim.data()?.accountVersion ?? 0) !==
            existing.accountVersion ||
          matchingClaim.data()?.accountReference !== existing.reference
        ) {
          throw identityUnavailableError();
        }
        return { created: false, account: existing };
      }
      if (
        existing != null &&
        !["NOT_ACTIVATED", "ACTION_REQUIRED", "DEACTIVATED"].includes(
          existing.state
        )
      ) {
        const error = new Error(
          "This permanent funding account cannot be activated. Contact DigiCamp support."
        );
        error.code = "PFA_ACCOUNT_UNAVAILABLE";
        error.statusCode = 409;
        throw error;
      }
      if (referenceSnapshot.exists) {
        const error = new Error("Permanent funding reference already exists.");
        error.code = "pfa/reference-conflict";
        throw error;
      }

      const retainedClaimId =
        (existing?.state === "DEACTIVATED" &&
          existing.deactivationReason === "account_replacement") ||
        (existing?.state === "ACTION_REQUIRED" &&
          existing.deactivationReason === "account_replacement")
          ? existing.identityClaimId
          : null;
      if (
        retainedClaimId != null &&
        !normalizedIdentityClaims.some((claim) => claim.claimId === retainedClaimId)
      ) {
        throw identityMismatchError();
      }
      for (const claimSnapshot of claimSnapshots) {
        if (!claimSnapshot.exists) continue;
        const claim = claimSnapshot.data() ?? {};
        if (claim.uid !== normalizedUid) {
          throw identityAlreadyLinkedError(normalizedIdentityType);
        }
        if (
          claimSnapshot.id !== retainedClaimId ||
          !["reserved", "active"].includes(claim.state)
        ) {
          throw identityUnavailableError();
        }
      }

      const accountVersion = Number(existing?.accountVersion ?? 0) + 1;
      // Complete the two-way binding for an existing account before replacing
      // the mutable current record. Late credits can then verify its old version.
      if (existing?.providerVirtualAccountId) {
        const oldIndex = await transaction.get(customerIndexes.doc(existing.providerCustomerId));
        const oldBinding = await readCustomerBinding(transaction, oldIndex, existingSnapshot);
        if (oldIndex.get("providerVirtualAccountId") == null) {
          transaction.update(oldIndex.ref, { providerVirtualAccountId: oldBinding.providerVirtualAccountId });
          transaction.update(virtualAccountIndexes.doc(oldBinding.providerVirtualAccountId), {
            providerCustomerId: oldBinding.providerCustomerId,
          });
        }
      }
      const now = FieldValue.serverTimestamp();
      const document = {
        uid: normalizedUid,
        state: "PROVISIONING_CUSTOMER",
        accountVersion,
        clientRequestId: normalizedRequestId,
        fullName: requireString(fullName, "fullName"),
        email: requireString(email, "email"),
        identityType: requireString(identityType, "identityType"),
        identityClaimId: currentIdentityClaim.claimId,
        identityClaimKeyVersion: currentIdentityClaim.keyVersion,
        deactivationReason:
          retainedClaimId == null ? null : "account_replacement",
        consentVersion: requireString(consentVersion, "consentVersion"),
        consentedAt: now,
        reference: normalizedReference,
        customerIdempotencyKey: requireString(
          customerIdempotencyKey,
          "customerIdempotencyKey"
        ),
        accountIdempotencyKey: requireString(
          accountIdempotencyKey,
          "accountIdempotencyKey"
        ),
        traceId: requireString(traceId, "traceId"),
        provider: "flutterwave",
        providerApiVersion: "v4",
        providerCustomerId: null,
        providerVirtualAccountId: null,
        providerStatus: null,
        provisioningStage: "customer",
        provisioningStartedAt: now,
        foregroundDeadlineAt: foregroundDeadlineAt instanceof Date
          ? foregroundDeadlineAt
          : new Date(Date.now() + 60_000),
        reconciliationDeadlineAt: reconciliationDeadlineAt instanceof Date
          ? reconciliationDeadlineAt
          : new Date(Date.now() + 5 * 60_000),
        resumeAvailableAt: resumeAvailableAt instanceof Date
          ? resumeAvailableAt
          : new Date(Date.now() + 90_000),
        accountNumber: null,
        bankName: null,
        accountName: null,
        currency: "NGN",
        attemptCount: 0,
        // Give the foreground request exclusive time to finish. The worker
        // takes over immediately after that request budget if the process
        // exits before recording a terminal or reconciliation state.
        nextAttemptAt: firstRecoveryAt instanceof Date
          ? firstRecoveryAt
          : new Date(Date.now() + 25_000),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        initialProviderErrorCode: null,
        lastProviderErrorCode: null,
        lastProviderErrorType: null,
        publicErrorCode: null,
        publicErrorMessage: null,
        reasonCode: null,
        userAction: "wait",
        retryAfterMs: null,
        createdAt: existingSnapshot.data()?.createdAt ?? now,
        updatedAt: now,
        activatedAt: null,
        suspendedAt: null,
        deactivatedAt: null,
      };
      transaction.set(ref, document, { merge: false });
      transaction.create(referenceRef, {
        uid: normalizedUid,
        accountVersion,
        reference: normalizedReference,
        createdAt: now,
      });
      if (retainedClaimId != null && retainedClaimId !== currentIdentityClaim.claimId) {
        transaction.delete(identityClaims.doc(retainedClaimId));
      }
      const currentClaimSnapshot = claimSnapshots.find(
        (snapshot) => snapshot.id === currentIdentityClaim.claimId
      );
      const claimDocument = {
        schemaVersion: 1,
        keyVersion: currentIdentityClaim.keyVersion,
        namespace: currentIdentityClaim.namespace,
        identityType: currentIdentityClaim.identityType,
        uid: normalizedUid,
        state: "reserved",
        accountVersion,
        accountReference: normalizedReference,
        clientRequestId: normalizedRequestId,
        activatedAt: null,
        createdAt: currentClaimSnapshot?.data()?.createdAt ?? now,
        updatedAt: now,
      };
      if (currentClaimSnapshot?.exists) {
        transaction.set(currentClaimSnapshot.ref, claimDocument, { merge: false });
      } else {
        transaction.create(identityClaims.doc(currentIdentityClaim.claimId), claimDocument);
      }
      return { created: true, account: { ...document, publicStatus: "pending" } };
    });

    return reservation.created
      ? { ...reservation, account: await getAccount(normalizedUid) }
      : reservation;
  }

  async function markCustomerCreated({ uid, customerId } = {}) {
    const normalizedUid = requireString(uid, "uid");
    const normalizedCustomerId = requireString(customerId, "customerId");
    await firestore.runTransaction(async (transaction) => {
      const ref = accountRef(normalizedUid);
      const indexRef = customerIndexes.doc(normalizedCustomerId);
      const accountSnapshot = await transaction.get(ref);
      if (!accountSnapshot.exists) throw new Error("Permanent funding account not found.");
      const account = accountSnapshot.data() ?? {};
      if (
        !new Set([
          "PROVISIONING_CUSTOMER",
          "PROVISIONING_ACCOUNT",
          "RECONCILING_CREATE",
          "RETRY_REQUIRED",
        ]).has(
          account.state
        )
      ) {
        const error = new Error(
          "Permanent funding customer provisioning is no longer active."
        );
        error.code = "PFA_ACCOUNT_UNAVAILABLE";
        error.statusCode = 409;
        throw error;
      }
      const claimId = requireString(account.identityClaimId, "identityClaimId");
      const claimRef = identityClaims.doc(claimId);
      const [indexSnapshot, claimSnapshot] = await Promise.all([
        transaction.get(indexRef),
        transaction.get(claimRef),
      ]);
      if ((account.providerCustomerId && account.providerCustomerId !== normalizedCustomerId) ||
          (indexSnapshot.exists && (indexSnapshot.get("uid") !== normalizedUid ||
          indexSnapshot.get("accountVersion") !== account.accountVersion ||
          indexSnapshot.get("providerCustomerId") !== normalizedCustomerId))) {
        const error = new Error("Flutterwave customer is already assigned.");
        error.code = "pfa/customer-conflict";
        throw error;
      }
      if (
        !claimSnapshot.exists ||
        claimSnapshot.data()?.uid !== normalizedUid ||
        claimSnapshot.data()?.state !==
          (account.state === "ACTIVE" ? "active" : "reserved") ||
        Number(claimSnapshot.data()?.accountVersion ?? 0) !==
          Number(account.accountVersion ?? 0) ||
        claimSnapshot.data()?.accountReference !== account.reference
      ) {
        throw identityUnavailableError();
      }
      const data = accountSnapshot.data() ?? {};
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          state: "PROVISIONING_ACCOUNT",
          provisioningStage: "virtual_account",
          providerCustomerId: normalizedCustomerId,
          providerStatus: "customer_created",
          updatedAt: now,
          lastErrorCode: null,
          lastErrorMessage: null,
        },
        { merge: true }
      );
      if (!indexSnapshot.exists) {
        transaction.create(indexRef, {
          uid: normalizedUid,
          accountVersion: Number(data.accountVersion ?? 0),
          providerCustomerId: normalizedCustomerId,
          createdAt: now,
        });
      }
    });
    return getAccount(normalizedUid);
  }

  async function markActive({ uid, providerAccount } = {}) {
    const normalizedUid = requireString(uid, "uid");
    const providerVirtualAccountId = requireString(providerAccount?.id, "providerAccount.id");
    const accountNumber = requireString(providerAccount?.account_number, "account_number");
    const bankName = requireString(
      providerAccount?.account_bank_name ?? providerAccount?.bank_name,
      "account_bank_name"
    );
    const accountName = requireString(
      providerAccount?.account_name ?? providerAccount?.narration ?? providerAccount?.note,
      "account_name"
    );
    const currency = requireString(providerAccount?.currency ?? "NGN", "currency").toUpperCase();
    if (
      currency !== "NGN" ||
      `${providerAccount?.account_type ?? ""}`.trim().toLowerCase() !== "static"
    ) {
      throw new Error("Flutterwave returned an invalid permanent account.");
    }
    if (!/^[0-9]{10,20}$/.test(accountNumber)) {
      throw new Error("Flutterwave returned an invalid account number.");
    }

    await firestore.runTransaction(async (transaction) => {
      const ref = accountRef(normalizedUid);
      const indexRef = virtualAccountIndexes.doc(providerVirtualAccountId);
      const accountSnapshot = await transaction.get(ref);
      if (!accountSnapshot.exists) throw new Error("Permanent funding account not found.");
      const account = accountSnapshot.data() ?? {};
      if (account.state !== "ACTIVE" && !RESERVED_ACCOUNT_STATES.has(account.state)) {
        const error = new Error(
          "Permanent funding account provisioning is no longer active."
        );
        error.code = "PFA_ACCOUNT_UNAVAILABLE";
        error.statusCode = 409;
        throw error;
      }
      const claimId = requireString(account.identityClaimId, "identityClaimId");
      const claimRef = identityClaims.doc(claimId);
      const customerId = requireString(account.providerCustomerId, "providerCustomerId");
      const customerIndexRef = customerIndexes.doc(customerId);
      const [indexSnapshot, claimSnapshot, customerIndex] = await Promise.all([
        transaction.get(indexRef),
        transaction.get(claimRef),
        transaction.get(customerIndexRef),
      ]);
      if ((account.providerVirtualAccountId && account.providerVirtualAccountId !== providerVirtualAccountId) ||
          (indexSnapshot.exists && (indexSnapshot.get("uid") !== normalizedUid ||
          indexSnapshot.get("accountVersion") !== account.accountVersion ||
          indexSnapshot.get("providerVirtualAccountId") !== providerVirtualAccountId ||
          (indexSnapshot.get("providerCustomerId") != null && indexSnapshot.get("providerCustomerId") !== customerId)))) {
        const error = new Error("Flutterwave virtual account is already assigned.");
        error.code = "pfa/virtual-account-conflict";
        throw error;
      }
      if (
        !claimSnapshot.exists ||
        claimSnapshot.data()?.uid !== normalizedUid ||
        claimSnapshot.data()?.state !==
          (account.state === "ACTIVE" ? "active" : "reserved") ||
        Number(claimSnapshot.data()?.accountVersion ?? 0) !==
          Number(account.accountVersion ?? 0) ||
        claimSnapshot.data()?.accountReference !== account.reference
      ) {
        throw identityUnavailableError();
      }
      if (asNonEmptyString(providerAccount?.reference) !== asNonEmptyString(account.reference)) {
        throw providerOwnershipConflict(
          "PFA_PROVIDER_REFERENCE_CONFLICT",
          "Flutterwave account reference does not match the reservation."
        );
      }
      if (
        asNonEmptyString(providerAccount?.customer_id) !==
        customerId
      ) {
        throw providerOwnershipConflict(
          "PFA_PROVIDER_CUSTOMER_CONFLICT",
          "Flutterwave account customer does not match the reservation."
        );
      }
      if (customerIndex.get("uid") !== normalizedUid || customerIndex.get("accountVersion") !== account.accountVersion ||
          customerIndex.get("providerCustomerId") !== customerId ||
          (customerIndex.get("providerVirtualAccountId") != null &&
          customerIndex.get("providerVirtualAccountId") !== providerVirtualAccountId)) customerBindingError();
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          state: "ACTIVE",
          providerVirtualAccountId,
          providerStatus: "active",
          provisioningStage: "complete",
          accountNumber,
          bankName,
          accountName,
          currency,
          attemptCount: 0,
          nextAttemptAt: null,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          publicErrorCode: null,
          publicErrorMessage: null,
          reasonCode: null,
          userAction: null,
          retryAfterMs: null,
          deactivationReason: FieldValue.delete(),
          activatedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      transaction.set(
        claimRef,
        {
          state: "active",
          activatedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      if (!indexSnapshot.exists) {
        transaction.create(indexRef, {
          uid: normalizedUid,
          accountVersion: Number(account.accountVersion ?? 0),
          providerVirtualAccountId,
          providerCustomerId: customerId,
          createdAt: now,
        });
      } else if (indexSnapshot.get("providerCustomerId") == null) {
        transaction.update(indexRef, { providerCustomerId: customerId });
      }
      if (customerIndex.get("providerVirtualAccountId") == null) {
        transaction.update(customerIndexRef, { providerVirtualAccountId });
      }
    });
    return getAccount(normalizedUid);
  }

  async function markReconciliationPending({
    uid,
    code,
    message,
    delayMs = 5000,
    stage,
    providerType,
    publicErrorCode,
    publicErrorMessage,
  } = {}) {
    const ref = accountRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      if (!RESERVED_ACCOUNT_STATES.has(snapshot.data()?.state)) return;
      const attempts = Math.max(0, Number(snapshot.data()?.attemptCount ?? 0)) + 1;
      const data = snapshot.data() ?? {};
      const normalizedCode = asNonEmptyString(code) ?? "PROVIDER_OUTCOME_UNKNOWN";
      transaction.set(
        ref,
        {
          state: "RECONCILING_CREATE",
          provisioningStage:
            asNonEmptyString(stage) ??
            asNonEmptyString(data.provisioningStage) ??
            (data.providerCustomerId == null ? "customer" : "confirmation"),
          attemptCount: attempts,
          nextAttemptAt: new Date(Date.now() + Math.max(1000, delayMs)),
          lastErrorCode: normalizedCode,
          lastErrorMessage:
            safeMessage(message) ?? "Checking whether Flutterwave created the account.",
          initialProviderErrorCode:
            asNonEmptyString(data.initialProviderErrorCode) ?? normalizedCode,
          lastProviderErrorCode: normalizedCode,
          lastProviderErrorType: asNonEmptyString(providerType),
          publicErrorCode: asNonEmptyString(publicErrorCode),
          publicErrorMessage: safeMessage(publicErrorMessage),
          reasonCode: asNonEmptyString(publicErrorCode) ?? normalizedCode,
          userAction: "wait",
          retryAfterMs: null,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
    return getAccount(uid);
  }

  async function markRetryRequired({
    uid,
    code,
    message,
    retryAfterMs = null,
    userAction = "retry_after",
    providerCode = null,
  } = {}) {
    const ref = accountRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      const data = snapshot.data() ?? {};
      if (!RESERVED_ACCOUNT_STATES.has(data.state)) return;
      const normalizedCode = asNonEmptyString(code) ?? "PFA_RETRY_REQUIRED";
      transaction.set(ref, {
        state: "RETRY_REQUIRED",
        nextAttemptAt: null,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: asNonEmptyString(providerCode) ?? normalizedCode,
        lastErrorMessage: safeMessage(message) ?? "Wait a moment and try again.",
        publicErrorCode: normalizedCode,
        publicErrorMessage: safeMessage(message),
        reasonCode: normalizedCode,
        userAction: asNonEmptyString(userAction) ?? "retry_after",
        retryAfterMs: retryAfterMs != null && Number.isFinite(Number(retryAfterMs))
          ? Math.max(1_000, Math.min(5 * 60_000, Number(retryAfterMs)))
          : null,
        updatedAt: FieldValue.serverTimestamp(),
      }, { merge: true });
    });
    return getAccount(uid);
  }

  async function markProvisioningReview({ uid, code, message } = {}) {
    const normalizedUid = requireString(uid, "uid");
    const ref = accountRef(normalizedUid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      const data = snapshot.data() ?? {};
      if (!RESERVED_ACCOUNT_STATES.has(data.state)) return;
      const now = FieldValue.serverTimestamp();
      const auditRef = audits.doc(
        `provisioning_review_${normalizedUid}_${Number(data.accountVersion ?? 0)}`
      );
      const normalizedCode = asNonEmptyString(code) ?? "PFA_PROVISIONING_REVIEW_REQUIRED";
      transaction.set(ref, {
        state: "PROVISIONING_REVIEW",
        nextAttemptAt: null,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: normalizedCode,
        lastErrorMessage: safeMessage(message) ??
          "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
        publicErrorCode: "PFA_PROVISIONING_REVIEW_REQUIRED",
        publicErrorMessage: safeMessage(message) ??
          "Flutterwave returned account details that do not match this DigiCamp reservation. Please contact DigiCamp support.",
        reasonCode: normalizedCode,
        userAction: "contact_support",
        updatedAt: now,
      }, { merge: true });
      transaction.set(auditRef, {
        type: "provisioning_review_required",
        uid: normalizedUid,
        accountVersion: Number(data.accountVersion ?? 0),
        reference: data.reference ?? null,
        providerCustomerId: data.providerCustomerId ?? null,
        providerErrorCode: normalizedCode,
        createdAt: now,
        updatedAt: now,
      }, { merge: true });
    });
    return getAccount(normalizedUid);
  }

  async function markActionRequired({
    uid,
    code,
    message,
    userAction = "edit_details",
    actorId = null,
    actorReason = null,
  } = {}) {
    const ref = accountRef(uid);
    const resolutionAuditRef = actorId == null ? null : audits.doc();
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      if (!RESERVED_ACCOUNT_STATES.has(snapshot.data()?.state)) return;
      const data = snapshot.data() ?? {};
      const claimId = asNonEmptyString(data.identityClaimId);
      let claimSnapshot = null;
      if (claimId != null) {
        claimSnapshot = await transaction.get(identityClaims.doc(claimId));
        if (
          !claimSnapshot.exists ||
          claimSnapshot.data()?.uid !== data.uid ||
            claimSnapshot.data()?.state !== "reserved" ||
            Number(claimSnapshot.data()?.accountVersion ?? 0) !==
              Number(data.accountVersion ?? 0)
        ) {
          throw identityUnavailableError();
        }
      }
      const releaseClaim =
        data.deactivationReason !== "account_replacement";
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          state: "ACTION_REQUIRED",
          nextAttemptAt: null,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: asNonEmptyString(code) ?? "PROVISIONING_FAILED",
          lastErrorMessage:
            safeMessage(message) ??
            "Please re-enter your verification details and try again.",
          publicErrorCode: asNonEmptyString(code) ?? "PROVISIONING_FAILED",
          publicErrorMessage:
            safeMessage(message) ??
            "Please re-enter your verification details and try again.",
          reasonCode: asNonEmptyString(code) ?? "PROVISIONING_FAILED",
          userAction: asNonEmptyString(userAction) ?? "edit_details",
          retryAfterMs: null,
          identityClaimId: releaseClaim
            ? FieldValue.delete()
            : data.identityClaimId,
          identityClaimKeyVersion: releaseClaim
            ? FieldValue.delete()
            : data.identityClaimKeyVersion,
          updatedAt: now,
        },
        { merge: true }
      );
      if (claimSnapshot?.exists && releaseClaim) {
        transaction.delete(claimSnapshot.ref);
      } else if (claimSnapshot?.exists) {
        transaction.set(
          claimSnapshot.ref,
          { state: "active", updatedAt: now },
          { merge: true }
        );
      }
      if (resolutionAuditRef != null) {
        transaction.create(resolutionAuditRef, {
          type: "provisioning_review_closed",
          uid: data.uid,
          accountVersion: Number(data.accountVersion ?? 0),
          actorId: requireString(actorId, "actorId"),
          reason: requireString(actorReason, "actorReason"),
          result: "action_required",
          createdAt: now,
        });
      }
    });
    return getAccount(uid);
  }

  async function listProvisioningReviews({ limit = 50, pageToken = null } = {}) {
    const pageSize = Math.max(1, Math.min(100, Number(limit) || 50));
    const normalizedPageToken = asNonEmptyString(pageToken);
    let query = accounts
      .where("state", "==", "PROVISIONING_REVIEW")
      .orderBy(FieldPath.documentId());
    if (normalizedPageToken != null) query = query.startAfter(normalizedPageToken);
    const snapshot = await query.limit(pageSize + 1).get();
    const hasNextPage = snapshot.docs.length > pageSize;
    const page = snapshot.docs.slice(0, pageSize);
    return {
      accounts: page.map(serializeAccount),
      nextPageToken: hasNextPage ? page[page.length - 1]?.id ?? null : null,
    };
  }

  async function claimDueProvisioning({ workerId, limit = 25, leaseMs = 60_000 } = {}) {
    const now = new Date();
    const pageSize = Math.max(1, Math.min(100, Number(limit) || 25));
    const [dueSnapshot, legacySnapshot] = await Promise.all([
      accounts
        .where("state", "in", [
          "PROVISIONING_CUSTOMER",
          "PROVISIONING_ACCOUNT",
          "RECONCILING_CREATE",
        ])
        .where("nextAttemptAt", "<=", now)
        .limit(pageSize)
        .get(),
      // Older API versions wrote null here. Recover only records that have
      // been quiet for a full foreground window so a rolling deployment can
      // never race an in-flight request from the previous version.
      accounts
        .where("state", "in", ["PROVISIONING_CUSTOMER", "PROVISIONING_ACCOUNT"])
        .where("nextAttemptAt", "==", null)
        .limit(pageSize)
        .get(),
    ]);
    const legacyCutoffMs = now.getTime() - LEGACY_PROVISIONING_RECOVERY_AGE_MS;
    const candidates = [
      ...legacySnapshot.docs.filter((candidate) => {
        const updatedAtMs = candidate.get("updatedAt")?.toMillis?.() ?? 0;
        return updatedAtMs <= legacyCutoffMs;
      }),
      ...dueSnapshot.docs,
    ];
    const uniqueCandidates = [...new Map(
      candidates.map((candidate) => [candidate.id, candidate])
    ).values()].slice(0, pageSize);
    const claimed = [];
    for (const candidate of uniqueCandidates) {
      const leaseToken = crypto.randomUUID();
      const account = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(candidate.ref);
        const data = fresh.data() ?? {};
        const leaseExpiresMs = data.leaseExpiresAt?.toMillis?.() ?? 0;
        const nextAttemptMs = data.nextAttemptAt?.toMillis?.() ?? null;
        const updatedAtMs = data.updatedAt?.toMillis?.() ?? 0;
        const isLegacyDue =
          data.nextAttemptAt == null &&
          new Set(["PROVISIONING_CUSTOMER", "PROVISIONING_ACCOUNT"]).has(data.state) &&
          updatedAtMs <= legacyCutoffMs;
        if (
          !new Set([
            "PROVISIONING_CUSTOMER",
            "PROVISIONING_ACCOUNT",
            "RECONCILING_CREATE",
          ]).has(data.state) ||
          !((nextAttemptMs != null && nextAttemptMs <= now.getTime()) || isLegacyDue) ||
          leaseExpiresMs > Date.now()
        ) {
          return null;
        }
        transaction.set(
          candidate.ref,
          {
            leaseOwner: requireString(workerId, "workerId"),
            leaseToken,
            leaseExpiresAt: new Date(Date.now() + leaseMs),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return serializeAccount(fresh);
      });
      if (account != null) claimed.push({ ...account, leaseToken });
    }
    return claimed;
  }

  function webhookEventId(body) {
    const providerId =
      asNonEmptyString(body?.webhook_id) ?? asNonEmptyString(body?.id);
    const identity = providerId ?? JSON.stringify({
      type: body?.type,
      chargeId: body?.data?.id,
      timestamp: body?.timestamp,
    });
    return `pfa_${crypto.createHash("sha256").update(identity).digest("hex")}`;
  }

  async function recordWebhookEvent({ body, source = "webhook" } = {}) {
    const chargeId = requireString(body?.data?.id, "webhook charge id");
    const customerId =
      asNonEmptyString(body?.data?.customer?.id) ??
      asNonEmptyString(body?.data?.customer_id);
    const eventId = webhookEventId(body);
    const ref = webhookEvents.doc(eventId);
    await firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (existing.exists) return;
      const now = FieldValue.serverTimestamp();
      transaction.create(ref, {
        eventId,
        provider: "flutterwave",
        providerApiVersion: "v4",
        providerWebhookId:
          asNonEmptyString(body?.webhook_id) ?? asNonEmptyString(body?.id),
        eventType: asNonEmptyString(body?.type) ?? "charge.completed",
        source: source === "charge_scan" ? "charge_scan" : "webhook",
        chargeId,
        customerId,
        chargeReference: asNonEmptyString(body?.data?.reference),
        state: "ready",
        attemptCount: 0,
        nextAttemptAt: new Date(),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        receivedAt: now,
        updatedAt: now,
        processedAt: null,
        expireAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
      });
    });
    return { eventId, chargeId };
  }

  async function claimDueWebhookEvents({ workerId, limit = 25, leaseMs = 60_000 } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
    const [dueSnapshot, expiredSnapshot] = await Promise.all([
      webhookEvents
        .where("state", "in", ["ready", "retry"])
        .where("nextAttemptAt", "<=", new Date())
        .limit(safeLimit)
        .get(),
      webhookEvents
        .where("state", "==", "processing")
        .where("leaseExpiresAt", "<=", new Date())
        .limit(safeLimit)
        .get(),
    ]);
    const candidates = new Map();
    for (const doc of [...dueSnapshot.docs, ...expiredSnapshot.docs]) {
      if (candidates.size >= safeLimit) break;
      candidates.set(doc.id, doc);
    }
    const claimed = [];
    for (const candidate of candidates.values()) {
      const leaseToken = crypto.randomUUID();
      const event = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(candidate.ref);
        const data = fresh.data() ?? {};
        const leaseExpiresMs = data.leaseExpiresAt?.toMillis?.() ?? 0;
        if (
          !["ready", "retry", "processing"].includes(data.state) ||
          (data.state === "processing" &&
            leaseExpiresMs > Date.now() &&
            data.leaseOwner !== workerId)
        ) {
          return null;
        }
        transaction.set(
          candidate.ref,
          {
            state: "processing",
            leaseOwner: requireString(workerId, "workerId"),
            leaseToken,
            leaseExpiresAt: new Date(Date.now() + leaseMs),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return { id: fresh.id, ...data, leaseToken };
      });
      if (event != null) claimed.push(event);
    }
    return claimed;
  }

  async function markWebhookProcessed({ eventId, leaseToken, outcome } = {}) {
    const ref = webhookEvents.doc(requireString(eventId, "eventId"));
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) return;
      if (snapshot.data()?.leaseToken !== leaseToken) return;
      transaction.set(
        ref,
        {
          state: "processed",
          outcome: asNonEmptyString(outcome) ?? "processed",
          nextAttemptAt: null,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          processedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  async function rescheduleWebhook({ eventId, leaseToken, error, delayMs } = {}) {
    const ref = webhookEvents.doc(requireString(eventId, "eventId"));
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.leaseToken !== leaseToken) return;
      const attemptCount = Math.max(0, Number(snapshot.data()?.attemptCount ?? 0)) + 1;
      transaction.set(
        ref,
        {
          state: "retry",
          attemptCount,
          nextAttemptAt: new Date(Date.now() + Math.max(1000, Number(delayMs) || 5000)),
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          lastErrorCode: asNonEmptyString(error?.code) ?? "PROVIDER_VERIFICATION_FAILED",
          lastErrorMessage: safeMessage(error?.message ?? error),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  async function getAccountByCustomerId(customerId) {
    const id = requireString(customerId, "customerId");
    const index = await customerIndexes.doc(id).get();
    if (!index.exists) return null;
    const uid = asNonEmptyString(index.get("uid"));
    if (!uid) customerBindingError();
    return firestore.runTransaction(async (transaction) => {
      const [currentIndex, account] = await Promise.all([
        transaction.get(index.ref), transaction.get(accountRef(uid)),
      ]);
      return readCustomerBinding(transaction, currentIndex, account);
    }, { readOnly: true });
  }

  async function hasDeposit(chargeId) {
    return (await depositRef(chargeId).get()).exists;
  }

  async function writeCreditInTransaction({
    transaction,
    uid,
    account,
    chargeId,
    chargeReference,
    grossAmountKobo,
    providerFeeKobo,
    walletSnapshot,
    remainderSnapshot,
    daySnapshot,
    monthSnapshot,
    depositDocumentRef,
    transactionDocumentRef,
    ledgerDocumentRef,
    dayRef,
    monthRef,
    approvedBy = null,
    allowDeletionPending = false,
    restoredRemainderKobo = 0,
    normalization = null,
  }) {
    const wallet = walletSnapshot.data() ?? {};
    if (!walletSnapshot.exists) throw new Error("Wallet not found.");
    if (
      wallet.accountDeletionPending === true &&
      allowDeletionPending !== true
    ) {
      const error = new Error("Account deletion is in progress.");
      error.code = "wallet/account-deletion-pending";
      throw error;
    }
    const before = wallets.requireProjection(uid, wallet, {
      fractionalMirror: remainderSnapshot.data()?.amountKobo ?? 0,
    });
    money.kobo(grossAmountKobo);
    money.kobo(providerFeeKobo);
    const remainderBefore = money.add(before.fractionalKobo, restoredRemainderKobo);
    if (!Number.isSafeInteger(remainderBefore) || remainderBefore < 0 || remainderBefore > 99) {
      throw new Error("Permanent funding remainder is invalid.");
    }
    const combinedKobo = money.add(remainderBefore, grossAmountKobo);
    const creditedAmount = Math.floor(combinedKobo / 100);
    const remainderAfter = combinedKobo % 100;
    const availableBefore = before.availableKobo / 100;
    const now = FieldValue.serverTimestamp();
    const netProviderKobo = money.subtract(grossAmountKobo, providerFeeKobo);
    if (netProviderKobo < 0) throw new Error("Provider fees exceed the charge amount.");

    const accountingEntries = [];
    if (netProviderKobo > 0) {
      accountingEntries.push({
        accountId: wallets.buildFlutterwaveClearingAccountId(),
        accountType: "asset",
        ownerType: "provider",
        provider: "flutterwave",
        debitMinor: netProviderKobo,
        creditMinor: 0,
        currency: "NGN",
      });
    }
    if (creditedAmount > 0) {
      accountingEntries.push(userAccountingLine(
        wallets.buildUserAvailableLiabilityAccountId(uid), uid, 0, money.wholeNairaToKobo(creditedAmount)
      ));
    }
    const remainderDelta = remainderAfter - (remainderBefore - restoredRemainderKobo);
    if (remainderDelta !== 0) {
      accountingEntries.push(userAccountingLine(
        buildUserFractionalLiabilityAccountId(uid), uid,
        Math.max(-remainderDelta, 0), Math.max(remainderDelta, 0)
      ));
    }
    if (restoredRemainderKobo > 0) {
      accountingEntries.push(platformAccountingLine(
        buildPlatformFeeRevenueAccountId("fractional_forfeiture"),
        "revenue", restoredRemainderKobo, 0
      ));
    }
    if (providerFeeKobo > 0) {
      accountingEntries.splice(1, 0, {
        accountId: "expense:provider:flutterwave:funding_fee:NGN",
        accountType: "expense",
        ownerType: "platform",
        ownerId: "platform",
        debitMinor: providerFeeKobo,
        creditMinor: 0,
        currency: "NGN",
      });
    }
    const posting = await wallets.postAccountingJournalInTransaction({
      transaction,
      journal: {
        journalId: `pfa_${chargeId}`,
        sourceType: "permanent_funding_deposit",
        sourceId: chargeId,
        idempotencyKey: `pfa_${chargeId}`,
        currency: "NGN",
        description: "Permanent funding account deposit credited",
        metadata: {
          uid,
          providerChargeId: chargeId,
          providerReference: chargeReference,
          grossAmountKobo,
          providerFeeKobo,
          normalization,
          digiCampFeeKobo: 0,
          netDepositKobo: grossAmountKobo,
          creditedAmount,
          remainderBefore,
          remainderAfter,
          restoredRemainderKobo,
        },
      },
      entries: accountingEntries,
    });

    const projection = wallets.projectJournal(uid, before, posting);
    const balanceAfter = projection.fields.availableBalance;
    transaction.set(
      wallets.walletRef(uid),
      {
        ...projection.fields,
        totalDeposited: money.addWholeNaira(wallet.totalDeposited ?? 0, creditedAmount),
        currency: "NGN",
        updatedAt: now,
      },
      { merge: true }
    );
    transaction.set(
      remainderRef(uid),
      {
        uid,
        amountKobo: remainderAfter,
        currency: "NGN",
        updatedAt: now,
        createdAt: remainderSnapshot.data()?.createdAt ?? now,
      },
      { merge: true }
    );
    transaction.set(
      dayRef,
      {
        uid,
        periodType: "day",
        grossAmountKobo: money.add(money.kobo(daySnapshot.data()?.grossAmountKobo ?? 0), grossAmountKobo),
        updatedAt: now,
        createdAt: daySnapshot.data()?.createdAt ?? now,
      },
      { merge: true }
    );
    transaction.set(
      monthRef,
      {
        uid,
        periodType: "month",
        grossAmountKobo:
          money.add(money.kobo(monthSnapshot.data()?.grossAmountKobo ?? 0), grossAmountKobo),
        updatedAt: now,
        createdAt: monthSnapshot.data()?.createdAt ?? now,
      },
      { merge: true }
    );
    transaction.set(
      depositDocumentRef,
      {
        status: "successful",
        credited: true,
        creditedAmount,
        grossAmountKobo, providerFeeKobo, normalization, digiCampFeeKobo: 0, netDepositKobo: grossAmountKobo,
        remainderBeforeKobo: remainderBefore,
        remainderAfterKobo: remainderAfter,
        approvedBy,
        approvedAt: approvedBy == null ? null : now,
        creditedAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
    if (creditedAmount > 0) {
      transaction.set(
        transactionDocumentRef,
        {
          txId: transactionDocumentRef.id,
          userId: uid,
          activityOwnerId: uid,
          activitySchemaVersion: 1,
          type: "deposit",
          direction: "credit",
          amount: creditedAmount,
          grossAmount: creditedAmount,
          grossAmountKobo,
          creditedAmount,
          commissionRateBps: 0,
          commissionAmount: 0,
          providerFeeKobo,
          normalization,
          digiCampFeeKobo: 0,
          netDepositKobo: grossAmountKobo,
          remainderBeforeKobo: remainderBefore,
          remainderAfterKobo: remainderAfter,
          currency: "NGN",
          status: "successful",
          credited: true,
          provider: "flutterwave",
          providerApiVersion: "v4",
          providerChargeId: chargeId,
          flutterwaveTransactionId: chargeId,
          providerTxRef: chargeReference,
          fundingMethod: "permanent_funding_account",
          source: "permanent_funding_account",
          permanentFundingAccountId: account.providerVirtualAccountId,
          adminResolutionBucket: "healthy",
          createdAt: now,
          updatedAt: now,
          verifiedAt: now,
          creditedAt: now,
        },
        { merge: false }
      );
    }
    transaction.create(ledgerDocumentRef, {
      ...projection.ledger,
      ledgerId: ledgerDocumentRef.id,
      userId: uid,
      walletTransactionId: creditedAmount > 0 ? transactionDocumentRef.id : null,
      type: creditedAmount > 0 ? "deposit" : "fractional_deposit",
      direction: "credit",
      amount: creditedAmount,
      grossAmountKobo,
      providerFeeKobo,
      normalization,
      digiCampFeeKobo: 0,
      netDepositKobo: grossAmountKobo,
      creditedAmount,
      remainderBeforeKobo: remainderBefore,
      remainderAfterKobo: remainderAfter,
      currency: "NGN",
      balanceBefore: availableBefore,
      balanceAfter,
      provider: "flutterwave",
      providerApiVersion: "v4",
      providerChargeId: chargeId,
      createdAt: now,
    });
    return { creditedAmount, remainderBefore, remainderAfter, balanceAfter };
  }

  async function creditVerifiedCharge({
    account,
    charge,
    config,
    forceApproveBy = null,
    normalization = null,
  } = {}) {
    const uid = requireString(account?.uid, "account.uid");
    const chargeId = requireString(charge?.id, "charge.id");
    const customerId = requireString(charge?.customer_id, "charge.customer_id");
    const chargeReference = requireString(charge?.reference, "charge.reference");
    let normalizedMoney = null;
    let invalidMoney = false;
    try {
      normalizedMoney = normalization == null ? money.normalizeFunding(charge?.amount, charge?.fees) :
        money.validateFundingNormalization(normalization);
    } catch {
      invalidMoney = true;
    }
    const grossAmountKobo = normalizedMoney?.principal.amountKobo ?? null;
    const providerFeeKobo = normalizedMoney?.providerFees.amountKobo ?? null;
    const monetaryEvidence = {
      principalNgn: ["string", "number"].includes(typeof charge?.amount) ? String(charge.amount).slice(0, 128) : null,
      feeAmountsNgn: Array.isArray(charge?.fees) ? charge.fees.slice(0, 1000).map((fee) =>
        ["string", "number"].includes(typeof fee?.amount) ? String(fee.amount).slice(0, 128) : null) : null,
    };
    const chargeDate = charge?.created_datetime ? new Date(charge.created_datetime) : new Date();
    const { dayKey, monthKey } = lagosLimitKeys(chargeDate);
    const pfaDepositRef = depositRef(chargeId);
    const walletTransactionRef = wallets.transactionRef(`pfa_dep_${chargeId}`);
    const ledgerRef = wallets.ledgerRef(`ledger_pfa_dep_${chargeId}`);
    const claimRef = wallets.depositProviderTransactionClaimRef(`v4_${chargeId}`);
    const userRemainderRef = remainderRef(uid);
    const dayRef = dayCounterRef(uid, dayKey);
    const monthRef = monthCounterRef(uid, monthKey);
    const pfaAccountRef = accountRef(uid);
    const accountDeletionRef = firestore
      .collection(ACCOUNT_DELETION_REQUESTS_COLLECTION)
      .doc(uid);
    const deletionPaymentProfileRef = firestore
      .collection(DRIVER_PAYMENT_PROFILES_COLLECTION)
      .doc(uid);

    const result = await firestore.runTransaction(async (transaction) => {
      const [
        accountSnapshot,
        walletSnapshot,
        existingDeposit,
        claimSnapshot,
        remainderSnapshot,
        daySnapshot,
        monthSnapshot,
        accountDeletionSnapshot,
        deletionPaymentProfileSnapshot,
        customerIndex,
      ] = await Promise.all([
        transaction.get(pfaAccountRef),
        transaction.get(wallets.walletRef(uid)),
        transaction.get(pfaDepositRef),
        transaction.get(claimRef),
        transaction.get(userRemainderRef),
        transaction.get(dayRef),
        transaction.get(monthRef),
        transaction.get(accountDeletionRef),
        transaction.get(deletionPaymentProfileRef),
        transaction.get(customerIndexes.doc(customerId)),
      ]);
      if (claimSnapshot.exists || existingDeposit.data()?.credited === true) {
        const deposit = existingDeposit.data();
        if (!claimSnapshot.exists || claimSnapshot.get("userId") !== uid ||
            deposit?.uid !== uid || deposit.providerCustomerId !== customerId ||
            deposit.providerReference !== chargeReference || deposit.grossAmountKobo !== grossAmountKobo ||
            deposit.providerFeeKobo !== providerFeeKobo) customerBindingError();
        if (deposit.normalization && normalizedMoney &&
            JSON.stringify(money.validateFundingNormalization(deposit.normalization)) !== JSON.stringify(normalizedMoney)) {
          customerBindingError();
        }
        return {
          alreadyProcessed: true,
          status: existingDeposit.data()?.status ?? "successful",
          creditedAmount: Number(existingDeposit.data()?.creditedAmount ?? 0),
        };
      }
      const freshAccount = await readCustomerBinding(transaction, customerIndex, accountSnapshot);

      let before;
      try {
        before = wallets.requireProjection(uid, walletSnapshot.data(), {
          fractionalMirror: remainderSnapshot.data()?.amountKobo ?? 0,
        });
      } catch (error) {
        return retainProviderEvidence({ firestore, transaction, uid, kind: "permanent_funding",
          identity: [chargeId], error, input: { providerCustomerId: freshAccount.providerCustomerId, normalization: normalizedMoney,
            charge: { id: chargeId, customer_id: customerId, reference: chargeReference,
              amount: monetaryEvidence.principalNgn,
              fees: invalidMoney ? [{ amount: null }] :
                (monetaryEvidence.feeAmountsNgn ?? []).map((amount) => ({ amount })),
              created_datetime: chargeDate.toISOString() } },
        });
      }

      const dayUsedKobo = money.kobo(daySnapshot.data()?.grossAmountKobo ?? 0);
      const monthUsedKobo = money.kobo(monthSnapshot.data()?.grossAmountKobo ?? 0);
      const perLimitKobo = money.wholeNairaToKobo(config.perTransactionLimitNaira);
      const dailyLimitKobo = money.wholeNairaToKobo(config.dailyLimitNaira);
      const monthlyLimitKobo = money.wholeNairaToKobo(config.monthlyLimitNaira);
      const deletionPending =
        walletSnapshot.data()?.accountDeletionPending === true;
      const cancelActiveDeletion =
        deletionPending &&
        accountDeletionSnapshot.exists &&
        accountDeletionSnapshot.get("fundingFinalizationAt") == null &&
        isActiveAccountDeletionStatus(accountDeletionSnapshot.data()?.status);
      const forfeitedRemainderToRestore = cancelActiveDeletion
        ? Number(
            accountDeletionSnapshot.data()?.fractionalRemainderForfeitedKobo ??
              0
          )
        : 0;
      if (
        !Number.isSafeInteger(forfeitedRemainderToRestore) ||
        forfeitedRemainderToRestore < 0 ||
        forfeitedRemainderToRestore > 99
      ) {
        const error = new Error(
          "Account deletion fractional remainder state is invalid."
        );
        error.code = "WALLET_STATE_INVALID";
        throw error;
      }
      let reviewReason = null;
      if (invalidMoney) reviewReason = "provider_money_invalid";
      else if (deletionPending && !cancelActiveDeletion) {
        reviewReason = accountDeletionSnapshot.get("fundingFinalizationAt") == null
          ? "account_deletion_pending" : "account_deletion_finalized";
      } else if (forceApproveBy == null && config.processingMode !== "auto") {
        reviewReason = "processing_hold";
      } else if (forceApproveBy == null && money.compareDecimalToKobo(normalizedMoney.principal.reportedNgn, perLimitKobo) > 0) {
        reviewReason = "per_transaction_limit";
      } else if (forceApproveBy == null && money.add(dayUsedKobo, grossAmountKobo) > dailyLimitKobo) {
        reviewReason = "daily_limit";
      } else if (
        forceApproveBy == null &&
        money.add(monthUsedKobo, grossAmountKobo) > monthlyLimitKobo
      ) {
        reviewReason = "monthly_limit";
      }

      const now = FieldValue.serverTimestamp();
      const writeDeletionCancellation = ({ remainderCredited = false } = {}) => {
        if (!cancelActiveDeletion) return;
        transaction.set(
          accountDeletionRef,
          {
            status: "cancelled",
            step: "cancelled_funds_received",
            cancellationCode: ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
            cancellationChargeId: chargeId,
            cancelledAt: now,
            fractionalRemainderForfeitedKobo: 0,
            forfeitureRestoredAt:
              forfeitedRemainderToRestore > 0 ? now : null,
            nextAttemptAt: null,
            lastErrorCode: null,
            lastErrorMessage: null,
            paymentProfileBeforeDeletion: FieldValue.delete(),
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.set(
          wallets.walletRef(uid),
          {
            accountDeletionPending: FieldValue.delete(),
            accountDeletionRequestedAt: FieldValue.delete(),
            updatedAt: now,
          },
          { merge: true }
        );
        if (
          accountSnapshot.data()?.state === "DEACTIVATED" &&
          accountSnapshot.data()?.deactivationReason === "account_deletion"
        ) {
          transaction.set(
            pfaAccountRef,
            {
              deactivationReason: "account_replacement",
              updatedAt: now,
            },
            { merge: true }
          );
        }
        const profileBeforeDeletion =
          accountDeletionSnapshot.data()?.paymentProfileBeforeDeletion;
        if (
          profileBeforeDeletion != null &&
          deletionPaymentProfileSnapshot.exists &&
          deletionPaymentProfileSnapshot.data()?.disabledReason ===
            "account_deletion"
        ) {
          const restoreOptionalString = (value) =>
            asNonEmptyString(value) ?? FieldValue.delete();
          transaction.set(
            deletionPaymentProfileRef,
            {
              isActive: profileBeforeDeletion.isActive === true,
              canReceivePayment:
                profileBeforeDeletion.canReceivePayment === true,
              displayName: restoreOptionalString(
                profileBeforeDeletion.displayName
              ),
              vehicleLabel: restoreOptionalString(
                profileBeforeDeletion.vehicleLabel
              ),
              plateNumberLast4: restoreOptionalString(
                profileBeforeDeletion.plateNumberLast4
              ),
              photoUrl: restoreOptionalString(profileBeforeDeletion.photoUrl),
              disabledReason: restoreOptionalString(
                profileBeforeDeletion.disabledReason
              ),
              updatedAt: now,
            },
            { merge: true }
          );
        }
        if (forfeitedRemainderToRestore > 0) {
          const remainderData = remainderSnapshot.data() ?? {};
          const storedRemainderKobo = Number(remainderData.amountKobo ?? 0);
          const previouslyForfeitedKobo = Number(
            remainderData.forfeitedKobo ?? 0
          );
          if (
            !Number.isSafeInteger(storedRemainderKobo) ||
            storedRemainderKobo < 0 ||
            storedRemainderKobo + forfeitedRemainderToRestore > 99 ||
            !Number.isSafeInteger(previouslyForfeitedKobo) ||
            previouslyForfeitedKobo < forfeitedRemainderToRestore
          ) {
            const error = new Error(
              "Permanent funding remainder restoration is invalid."
            );
            error.code = "WALLET_STATE_INVALID";
            throw error;
          }
          transaction.set(
            userRemainderRef,
            {
              ...(remainderCredited
                ? {}
                : {
                    amountKobo:
                      storedRemainderKobo + forfeitedRemainderToRestore,
                  }),
              forfeitedKobo:
                previouslyForfeitedKobo - forfeitedRemainderToRestore,
              forfeitedAt: FieldValue.delete(),
              forfeitureRestoredAt: now,
              updatedAt: now,
            },
            { merge: true }
          );
          transaction.create(
            audits.doc(`deletion_remainder_restored_${chargeId}`),
            {
              action: "fractional_remainder_restored_after_deletion_cancellation",
              uid,
              chargeId,
              amountKobo: forfeitedRemainderToRestore,
              createdAt: now,
            }
          );
        }
        transaction.create(
          audits.doc(`deletion_cancelled_${chargeId}`),
          {
            action: "account_deletion_cancelled_funds_received",
            uid,
            chargeId,
            replacementAuthorized:
              accountSnapshot.data()?.state === "DEACTIVATED" &&
              accountSnapshot.data()?.deactivationReason ===
                "account_deletion",
            createdAt: now,
          }
        );
      };
      const claimData = {
        provider: "flutterwave",
        providerApiVersion: "v4",
        providerTransactionId: chargeId,
        walletTransactionId: walletTransactionRef.id,
        userId: uid,
        createdAt: now,
      };
      const depositData = {
        chargeId,
        uid,
        provider: "flutterwave",
        providerApiVersion: "v4",
        providerCustomerId: freshAccount.providerCustomerId,
        providerVirtualAccountId: freshAccount.providerVirtualAccountId,
        accountVersion: freshAccount.accountVersion,
        providerReference: chargeReference,
        grossAmountKobo,
        providerFeeKobo,
        normalization: normalizedMoney,
        monetaryEvidence,
        digiCampFeeKobo: 0,
        netDepositKobo: grossAmountKobo,
        currency: "NGN",
        status: reviewReason == null ? "crediting" : "review_required",
        credited: false,
        creditedAmount: 0,
        reviewReason,
        dayKey,
        monthKey,
        createdAt: now,
        updatedAt: now,
        verifiedAt: now,
      };

      if (reviewReason != null) {
        if (forfeitedRemainderToRestore > 0) {
          const journalId = "pfa_remainder_restored_" + chargeId;
          const posting = await wallets.postAccountingJournalInTransaction({
            transaction,
            journal: {
              journalId,
              sourceType: "fractional_remainder_restored",
              sourceId: chargeId,
              idempotencyKey: journalId,
              currency: "NGN",
            },
            entries: [
              platformAccountingLine(buildPlatformFeeRevenueAccountId("fractional_forfeiture"),
                "revenue", forfeitedRemainderToRestore, 0),
              userAccountingLine(buildUserFractionalLiabilityAccountId(uid),
                uid, 0, forfeitedRemainderToRestore),
            ],
          });
          const projection = wallets.projectJournal(uid, before, posting);
          transaction.set(wallets.walletRef(uid), projection.fields, { merge: true });
          const restorationLedger = wallets.ledgerRef("ledger_" + journalId);
          transaction.create(restorationLedger, {
            ledgerId: restorationLedger.id, userId: uid, currency: "NGN",
            type: "fractional_remainder_restored", ...projection.ledger, createdAt: now,
          });
        }
        writeDeletionCancellation();
        transaction.create(claimRef, claimData);
        transaction.create(pfaDepositRef, depositData);
        const wholeNaira = grossAmountKobo == null ? 0 : money.floorNaira(grossAmountKobo);
        if (wholeNaira > 0) {
          transaction.set(walletTransactionRef, {
            txId: walletTransactionRef.id,
            userId: uid,
            activityOwnerId: uid,
            activitySchemaVersion: 1,
            type: "deposit",
            direction: "credit",
            amount: wholeNaira,
            grossAmount: wholeNaira,
            grossAmountKobo,
            creditedAmount: 0,
            currency: "NGN",
            status: "review_required",
            credited: false,
            provider: "flutterwave",
            providerApiVersion: "v4",
            providerChargeId: chargeId,
            flutterwaveTransactionId: chargeId,
            providerTxRef: chargeReference,
            fundingMethod: "permanent_funding_account",
            source: "permanent_funding_account",
            permanentFundingAccountId: account.providerVirtualAccountId,
            reviewCode: reviewReason,
            reviewMessage: "This verified deposit is being reviewed before it is credited.",
            adminResolutionBucket: "unsafe_to_auto_credit",
            createdAt: now,
            updatedAt: now,
            verifiedAt: now,
          });
        }
        return {
          alreadyProcessed: false,
          status: "review_required",
          reviewReason,
          deletionCancelled: cancelActiveDeletion,
        };
      }

      const result = await writeCreditInTransaction({
        transaction,
        uid,
        account: freshAccount,
        chargeId,
        chargeReference,
        grossAmountKobo,
        providerFeeKobo,
        walletSnapshot,
        remainderSnapshot,
        daySnapshot,
        monthSnapshot,
        depositDocumentRef: pfaDepositRef,
        transactionDocumentRef: walletTransactionRef,
        ledgerDocumentRef: ledgerRef,
        dayRef,
        monthRef,
        approvedBy: forceApproveBy,
        allowDeletionPending: cancelActiveDeletion,
        restoredRemainderKobo: forfeitedRemainderToRestore,
        normalization: normalizedMoney,
      });
      writeDeletionCancellation({ remainderCredited: true });
      // The accounting journal helper performs transactional reads before its
      // writes. Keep the idempotency and deposit writes after it so Firestore
      // never observes a read-after-write transaction.
      transaction.create(claimRef, claimData);
      transaction.set(pfaDepositRef, depositData, { merge: true });
      // writeCreditInTransaction schedules the successful terminal state.
      // Re-assert it after the base metadata write so the latter cannot
      // overwrite credited=true/status=successful in the same transaction.
      transaction.set(
        pfaDepositRef,
        {
          status: "successful",
          credited: true,
          creditedAmount: result.creditedAmount,
          remainderBeforeKobo: result.remainderBefore,
          remainderAfterKobo: result.remainderAfter,
          approvedBy: forceApproveBy,
          approvedAt:
            forceApproveBy == null ? null : FieldValue.serverTimestamp(),
          creditedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return {
        alreadyProcessed: false,
        status: "successful",
        deletionCancelled: cancelActiveDeletion,
        ...result,
      };
    });
    return unwrapDeferredEvidence(result);
  }

  async function wasDeletionCancelledForFunds(uid) {
    const snapshot = await firestore
      .collection(ACCOUNT_DELETION_REQUESTS_COLLECTION)
      .doc(requireString(uid, "uid"))
      .get();
    return (
      snapshot.exists &&
      snapshot.data()?.status === "cancelled" &&
      snapshot.data()?.cancellationCode ===
        ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
    );
  }

  async function listReviewDeposits({ limit = 50 } = {}) {
    const snapshot = await deposits
      .where("status", "==", "review_required")
      .orderBy("createdAt", "asc")
      .limit(Math.max(1, Math.min(100, Number(limit) || 50)))
      .get();
    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
  }

  async function hasUnresolvedDeposits(uid) {
    const snapshot = await deposits
      .where("uid", "==", requireString(uid, "uid"))
      .where("status", "==", "review_required")
      .limit(1)
      .get();
    return !snapshot.empty;
  }

  async function listCustomerIdsForDeletion(uid) {
    const indexes = await customerIndexes.where("uid", "==", uid).get();
    return indexes.docs.map((snapshot) => {
      if (snapshot.get("providerCustomerId") !== snapshot.id) customerBindingError();
      return snapshot.id;
    });
  }

  async function hasFinalizedFundingDeletion(uid) {
    const snapshot = await firestore.collection(ACCOUNT_DELETION_REQUESTS_COLLECTION).doc(uid).get();
    return snapshot.get("fundingFinalizationAt") != null;
  }

  async function approveReviewDeposit({ chargeId, adminId, reason, reverifiedCharge = null } = {}) {
    const normalizedChargeId = requireString(chargeId, "chargeId");
    const normalizedAdminId = requireString(adminId, "adminId");
    const normalizedReason = requireString(reason, "reason");
    const pfaDepositRef = depositRef(normalizedChargeId);
    return firestore.runTransaction(async (transaction) => {
      const initialDepositSnapshot = await transaction.get(pfaDepositRef);
      if (!initialDepositSnapshot.exists) {
        const error = new Error("Permanent funding deposit not found.");
        error.code = "pfa/deposit-not-found";
        throw error;
      }
      const data = initialDepositSnapshot.data() ?? {};
      if (data.credited === true) {
        return { alreadyProcessed: true, status: "successful" };
      }
      if (data.status !== "review_required") {
        throw new Error("Permanent funding deposit is not awaiting review.");
      }
      if (data.reviewReason === "provider_money_invalid" && reverifiedCharge == null) {
        const error = new Error("Provider money evidence must be reverified before approval.");
        error.code = "PFA_MONEY_REVERIFICATION_REQUIRED";
        throw error;
      }
      let normalizedMoney = data.normalization == null ? null : money.validateFundingNormalization(data.normalization);
      let grossAmountKobo = data.grossAmountKobo;
      let providerFeeKobo = data.providerFeeKobo ?? 0;
      if (reverifiedCharge != null) {
        if (reverifiedCharge.id !== normalizedChargeId || reverifiedCharge.customer_id !== data.providerCustomerId ||
            reverifiedCharge.reference !== data.providerReference ||
            String(reverifiedCharge.status).toLowerCase() !== "succeeded" ||
            String(reverifiedCharge.currency).toUpperCase() !== "NGN" ||
            reverifiedCharge.payment_method_details?.type !== "bank_transfer" ||
            reverifiedCharge.refunded === true || reverifiedCharge.disputed === true) customerBindingError();
        const freshMoney = money.normalizeFunding(reverifiedCharge.amount, reverifiedCharge.fees);
        if (data.reviewReason !== "provider_money_invalid" &&
            (freshMoney.principal.amountKobo !== grossAmountKobo || freshMoney.providerFees.amountKobo !== providerFeeKobo ||
            (normalizedMoney && JSON.stringify(freshMoney) !== JSON.stringify(normalizedMoney)))) customerBindingError();
        normalizedMoney = freshMoney;
        grossAmountKobo = freshMoney.principal.amountKobo;
        providerFeeKobo = freshMoney.providerFees.amountKobo;
      }
      const uid = requireString(data.uid, "deposit.uid");
      const accountDocumentRef = accountRef(uid);
      const walletRef = wallets.walletRef(uid);
      const userRemainderRef = remainderRef(uid);
      const dayRef = dayCounterRef(uid, requireString(data.dayKey, "deposit.dayKey"));
      const monthRef = monthCounterRef(
        uid,
        requireString(data.monthKey, "deposit.monthKey")
      );
      const walletTransactionRef = wallets.transactionRef(`pfa_dep_${normalizedChargeId}`);
      const ledgerDocumentRef = wallets.ledgerRef(`ledger_pfa_dep_${normalizedChargeId}`);
      const [accountSnapshot, walletSnapshot, remainderSnapshot, daySnapshot, monthSnapshot, customerIndex, claim] =
        await Promise.all([
          transaction.get(accountDocumentRef),
          transaction.get(walletRef),
          transaction.get(userRemainderRef),
          transaction.get(dayRef),
          transaction.get(monthRef),
          transaction.get(customerIndexes.doc(requireString(data.providerCustomerId, "deposit.providerCustomerId"))),
          transaction.get(wallets.depositProviderTransactionClaimRef(`v4_${normalizedChargeId}`)),
        ]);
      const account = await readCustomerBinding(transaction, customerIndex, accountSnapshot);
      if (account.providerVirtualAccountId !== data.providerVirtualAccountId ||
          (data.accountVersion != null && data.accountVersion !== account.accountVersion) ||
          claim.get("userId") !== uid) customerBindingError();
      const result = await writeCreditInTransaction({
        transaction,
        uid,
        account,
        chargeId: normalizedChargeId,
        chargeReference: requireString(data.providerReference, "providerReference"),
        grossAmountKobo: money.kobo(grossAmountKobo),
        providerFeeKobo: money.kobo(providerFeeKobo),
        normalization: normalizedMoney,
        walletSnapshot,
        remainderSnapshot,
        daySnapshot,
        monthSnapshot,
        depositDocumentRef: pfaDepositRef,
        transactionDocumentRef: walletTransactionRef,
        ledgerDocumentRef,
        dayRef,
        monthRef,
        approvedBy: normalizedAdminId,
      });
      transaction.create(audits.doc(`approve_${normalizedChargeId}`), {
        action: "deposit_approved",
        chargeId: normalizedChargeId,
        uid,
        actorId: normalizedAdminId,
        reason: normalizedReason,
        previousReviewReason: data.reviewReason ?? null,
        originalMonetaryEvidence: data.monetaryEvidence ?? null,
        normalization: normalizedMoney,
        createdAt: FieldValue.serverTimestamp(),
      });
      return { alreadyProcessed: false, status: "successful", ...result };
    });
  }

  async function markDeactivationRequested(uid, reason = "suspension") {
    await accountRef(uid).set(
      {
        state: "DEACTIVATING",
        deactivationReason: reason,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  async function markDeactivated(
    uid,
    { reason = "suspension", actorId = null, actorReason = null } = {}
  ) {
    const ref = accountRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const accountVersion = Number(snapshot.data()?.accountVersion ?? 0);
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          state:
            reason === "account_deletion" || reason === "account_replacement"
              ? "DEACTIVATED"
              : "SUSPENDED",
          providerStatus: "inactive",
          deactivationReason: reason,
          suspendedAt: now,
          deactivatedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      if (asNonEmptyString(actorId) != null) {
        transaction.set(
          audits.doc(`account_${uid}_${accountVersion}_${reason}`),
          {
            action: reason,
            uid,
            accountVersion,
            actorId: asNonEmptyString(actorId),
            reason: safeMessage(actorReason),
            createdAt: now,
          },
          { merge: true }
        );
      }
    });
  }

  async function purgePiiForDeletion(uid) {
    const normalizedUid = requireString(uid, "uid");
    const ref = accountRef(normalizedUid);
    const deletionRef = firestore
      .collection(ACCOUNT_DELETION_REQUESTS_COLLECTION)
      .doc(normalizedUid);
    await firestore.runTransaction(async (transaction) => {
      const [accountSnapshot, deletionSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(deletionRef),
      ]);
      if (
        deletionSnapshot.data()?.status === "cancelled" &&
        deletionSnapshot.data()?.cancellationCode ===
          ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
      ) {
        throw new AccountDeletionCancelledFundsReceivedError();
      }
      if (!accountSnapshot.exists) return;
      if (deletionSnapshot.get("fundingFinalizationAt") != null) return;
      if (!isActiveAccountDeletionStatus(deletionSnapshot.get("status"))) {
        throw new Error("An active account deletion request is required before purging funding details.");
      }
      const account = accountSnapshot.data() ?? {};
      if (
        account.state !== "DEACTIVATED" ||
        account.deactivationReason !== "account_deletion" ||
        account.providerStatus !== "inactive"
      ) {
        const error = new Error(
          "Permanent funding account must be deactivated before deletion."
        );
        error.code = "PFA_DEACTIVATION_REQUIRED";
        error.statusCode = 409;
        throw error;
      }
      const claimId = asNonEmptyString(account.identityClaimId);
      let claimSnapshot = null;
      if (claimId != null) {
        claimSnapshot = await transaction.get(identityClaims.doc(claimId));
        if (claimSnapshot.exists && claimSnapshot.data()?.uid !== normalizedUid) {
          throw identityUnavailableError();
        }
      }
      const [unresolved, deferred] = await Promise.all([
        transaction.get(deposits.where("uid", "==", normalizedUid).where("status", "==", "review_required").limit(1)),
        transaction.get(firestore.collection(DEFERRED_PROVIDER_EVIDENCE_COLLECTION).where("uid", "==", normalizedUid)
          .where("dueAt", ">=", Timestamp.fromMillis(0)).limit(1)),
      ]);
      if (!unresolved.empty || !deferred.empty) {
        const error = new Error("A permanent funding deposit must be resolved before account deletion.");
        error.code = "PFA_DEPOSIT_REVIEW_REQUIRED";
        throw error;
      }
      const now = FieldValue.serverTimestamp();
      transaction.update(deletionRef, { fundingFinalizationAt: now, updatedAt: now });
      transaction.set(
        ref,
        {
          fullName: FieldValue.delete(),
          email: FieldValue.delete(),
          accountNumber: FieldValue.delete(),
          bankName: FieldValue.delete(),
          accountName: FieldValue.delete(),
          identityClaimId: FieldValue.delete(),
          identityClaimKeyVersion: FieldValue.delete(),
          piiPurgedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      if (claimSnapshot?.exists) transaction.delete(claimSnapshot.ref);
    });
  }

  async function reserveProviderCapacity({ permits = 1, limit = 400 } = {}) {
    const requested = Math.max(1, Math.min(10, Number(permits) || 1));
    const max = Math.max(requested, Math.min(450, Number(limit) || 400));
    const nowMs = Date.now();
    const minuteStartMs = Math.floor(nowMs / 60_000) * 60_000;
    // A single per-minute counter becomes a Firestore hot document under load.
    // Shards have fixed capacities whose sum is the global provider budget, so
    // spreading writes cannot allow the configured rate to be exceeded.
    const shardCount = Math.max(1, Math.min(20, Math.floor(max / 10)));
    const baseCapacity = Math.floor(max / shardCount);
    const extraCapacityShards = max % shardCount;
    const startingShard = crypto.randomInt(shardCount);
    for (let offset = 0; offset < shardCount; offset += 1) {
      const shard = (startingShard + offset) % shardCount;
      const shardCapacity = baseCapacity + (shard < extraCapacityShards ? 1 : 0);
      if (requested > shardCapacity) continue;
      const ref = providerRateLimits.doc(`${minuteStartMs}_${shard}`);
      const granted = await firestore.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(ref);
        const used = Number(snapshot.data()?.used ?? 0);
        if (used + requested > shardCapacity) return false;
        transaction.set(
          ref,
          {
            minuteStartMs,
            shard,
            used: used + requested,
            shardCapacity,
            globalLimit: max,
            expireAt: new Date(minuteStartMs + 10 * 60_000),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
        return true;
      });
      if (granted) return { granted: true, retryAfterMs: 0 };
    }
    return { granted: false, retryAfterMs: minuteStartMs + 60_000 - nowMs };
  }

  async function getProviderActivationCircuit() {
    const snapshot = await runtime.doc("provider_activation_circuit").get();
    const openUntilMs = snapshot.data()?.openUntil?.toMillis?.() ?? 0;
    return {
      open: openUntilMs > Date.now(),
      retryAfterMs: Math.max(0, openUntilMs - Date.now()),
    };
  }

  async function recordProviderActivationFailure({ code } = {}) {
    const ref = runtime.doc("provider_activation_circuit");
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.data() ?? {};
      const nowMs = Date.now();
      const windowStartedMs = data.windowStartedAt?.toMillis?.() ?? 0;
      const withinWindow = nowMs - windowStartedMs < 60_000;
      const failureCount = (withinWindow ? Number(data.failureCount ?? 0) : 0) + 1;
      const openUntilMs = failureCount >= 3 ? nowMs + 60_000 : 0;
      transaction.set(
        ref,
        {
          failureCount,
          windowStartedAt: withinWindow
            ? data.windowStartedAt
            : new Date(nowMs),
          openUntil: openUntilMs > 0 ? new Date(openUntilMs) : null,
          lastErrorCode: asNonEmptyString(code),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return {
        open: openUntilMs > nowMs,
        retryAfterMs: Math.max(0, openUntilMs - nowMs),
        failureCount,
      };
    });
  }

  async function claimChargeScan({
    workerId,
    leaseMs,
    lagMs,
    overlapMs,
    lookbackMs,
  } = {}) {
    const ref = runtime.doc("charge_reconciliation");
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.data() ?? {};
      const leaseExpiresMs = data.leaseExpiresAt?.toMillis?.() ?? 0;
      if (leaseExpiresMs > Date.now() && data.leaseOwner !== workerId) return null;
      const nextScanAtMs = data.nextScanAt?.toMillis?.() ?? 0;
      if (data.activeFromMs == null && nextScanAtMs > Date.now()) return null;
      const toMs = Number(data.activeToMs ?? Date.now() - lagMs);
      const fromMs = Number(
        data.activeFromMs ??
          (data.lastCompletedToMs == null
            ? toMs - lookbackMs
            : Number(data.lastCompletedToMs) - overlapMs)
      );
      if (fromMs >= toMs) return null;
      const leaseToken = crypto.randomUUID();
      const page = Math.max(1, Number(data.activePage ?? 1));
      transaction.set(
        ref,
        {
          activeFromMs: fromMs,
          activeToMs: toMs,
          activePage: page,
          leaseOwner: workerId,
          leaseToken,
          leaseExpiresAt: new Date(Date.now() + leaseMs),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { fromMs, toMs, page, leaseToken };
    });
  }

  async function advanceChargeScan({
    leaseToken,
    nextPage,
    completedToMs,
    nextScanAtMs,
  } = {}) {
    const ref = runtime.doc("charge_reconciliation");
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists || snapshot.data()?.leaseToken !== leaseToken) return;
      const completed = completedToMs != null;
      transaction.set(
        ref,
        completed
          ? {
              lastCompletedToMs: completedToMs,
              activeFromMs: FieldValue.delete(),
              activeToMs: FieldValue.delete(),
              activePage: FieldValue.delete(),
              leaseOwner: null,
              leaseToken: null,
              leaseExpiresAt: null,
              nextScanAt:
                nextScanAtMs == null ? new Date(Date.now() + 5 * 60_000) : new Date(nextScanAtMs),
              updatedAt: FieldValue.serverTimestamp(),
            }
          : {
              activePage: Math.max(1, Number(nextPage) || 1),
              leaseOwner: null,
              leaseToken: null,
              leaseExpiresAt: null,
              updatedAt: FieldValue.serverTimestamp(),
            },
        { merge: true }
      );
    });
  }

  return {
    collectionNames: {
      accounts: ACCOUNTS_COLLECTION,
      customerIndexes: CUSTOMER_INDEX_COLLECTION,
      virtualAccountIndexes: VIRTUAL_ACCOUNT_INDEX_COLLECTION,
      referenceIndexes: REFERENCE_INDEX_COLLECTION,
      webhookEvents: WEBHOOK_EVENTS_COLLECTION,
      deposits: DEPOSITS_COLLECTION,
      remainders: REMAINDERS_COLLECTION,
      counters: LIMIT_COUNTERS_COLLECTION,
      audits: AUDIT_COLLECTION,
      runtime: RUNTIME_COLLECTION,
      providerRateLimits: PROVIDER_RATE_LIMITS_COLLECTION,
      identityClaims: IDENTITY_CLAIMS_COLLECTION,
    },
    accountRef,
    getAccount,
    getPublicAccount,
    getRemainderKobo,
    reserveActivation,
    getProviderActivationCircuit,
    recordProviderActivationFailure,
    markCustomerCreated,
    markActive,
    markReconciliationPending,
    markRetryRequired,
    markProvisioningReview,
    markActionRequired,
    claimDueProvisioning,
    listProvisioningReviews,
    recordWebhookEvent,
    claimDueWebhookEvents,
    markWebhookProcessed,
    rescheduleWebhook,
    getAccountByCustomerId,
    hasDeposit,
    creditVerifiedCharge,
    listReviewDeposits,
    hasUnresolvedDeposits,
    listCustomerIdsForDeletion,
    hasFinalizedFundingDeletion,
    wasDeletionCancelledForFunds,
    approveReviewDeposit,
    markDeactivationRequested,
    markDeactivated,
    purgePiiForDeletion,
    reserveProviderCapacity,
    claimChargeScan,
    advanceChargeScan,
    publicAccount,
  };
}

module.exports = {
  ACCOUNTS_COLLECTION,
  AUDIT_COLLECTION,
  CUSTOMER_INDEX_COLLECTION,
  DEPOSITS_COLLECTION,
  LIMIT_COUNTERS_COLLECTION,
  IDENTITY_CLAIMS_COLLECTION,
  PROVIDER_RATE_LIMITS_COLLECTION,
  REFERENCE_INDEX_COLLECTION,
  REMAINDERS_COLLECTION,
  RUNTIME_COLLECTION,
  VIRTUAL_ACCOUNT_INDEX_COLLECTION,
  WEBHOOK_EVENTS_COLLECTION,
  assertPermanentFundingWalletReady,
  createPermanentFundingAccountStore,
  publicAccount,
  publicStatusForState,
  serializeAccount,
};
