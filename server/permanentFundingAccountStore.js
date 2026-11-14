const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");

const {
  lagosLimitKeys,
  parseNgnToKobo,
  parseProviderFeesToKobo,
} = require("./permanentFundingMoney");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  AccountDeletionCancelledFundsReceivedError,
  isActiveAccountDeletionStatus,
} = require("./accountDeletionPolicy");
const {
  ACCOUNT_DELETION_REQUESTS_COLLECTION,
} = require("./accountDeletionStore");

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
const PROVIDER_RATE_LIMITS_COLLECTION = "permanent_funding_provider_rate_limits";
const IDENTITY_CLAIMS_COLLECTION = "permanent_funding_identity_claims";
const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";
const IDENTITY_UNAVAILABLE_MESSAGE =
  "We could not confirm the identity link for this account. Contact DigiCamp support.";

const PENDING_ACCOUNT_STATES = new Set([
  "PROVISIONING_CUSTOMER",
  "PROVISIONING_ACCOUNT",
  "RECONCILING_CREATE",
]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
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
    accountNumber: data.accountNumber ?? null,
    bankName: data.bankName ?? null,
    accountName: data.accountName ?? null,
    currency: data.currency ?? "NGN",
    attemptCount: Number(data.attemptCount ?? 0),
    nextAttemptAt: data.nextAttemptAt ?? null,
    lastErrorCode: data.lastErrorCode ?? null,
    lastErrorMessage: data.lastErrorMessage ?? null,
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
  const result = {
    status: account.publicStatus,
    accountVersion: account.accountVersion,
    identityType: account.identityType,
    fractionalRemainderKobo: Math.max(0, Number(fractionalRemainderKobo) || 0),
    updatedAt: timestampToIso(account.updatedAt),
  };
  if (account.publicStatus === "active") {
    result.account = {
      accountNumber: account.accountNumber,
      bankName: account.bankName,
      accountName: account.accountName,
      currency: account.currency,
    };
  }
  if (account.publicStatus === "action_required") {
    result.message =
      account.lastErrorMessage ??
      "We could not finish creating your account. Please enter your details again.";
  }
  if (account.publicStatus === "suspended") {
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
      if (PENDING_ACCOUNT_STATES.has(existing?.state)) {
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
        accountNumber: null,
        bankName: null,
        accountName: null,
        currency: "NGN",
        attemptCount: 0,
        nextAttemptAt: null,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        lastErrorCode: null,
        lastErrorMessage: null,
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
        !new Set(["PROVISIONING_CUSTOMER", "PROVISIONING_ACCOUNT"]).has(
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
      if (indexSnapshot.exists && indexSnapshot.data()?.uid !== normalizedUid) {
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
    if (currency !== "NGN" || providerAccount?.account_type !== "static") {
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
      if (account.state !== "ACTIVE" && !PENDING_ACCOUNT_STATES.has(account.state)) {
        const error = new Error(
          "Permanent funding account provisioning is no longer active."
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
      if (indexSnapshot.exists && indexSnapshot.data()?.uid !== normalizedUid) {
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
        throw new Error("Flutterwave account reference does not match the reservation.");
      }
      if (
        asNonEmptyString(providerAccount?.customer_id) !==
        asNonEmptyString(account.providerCustomerId)
      ) {
        throw new Error("Flutterwave account customer does not match the reservation.");
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          state: "ACTIVE",
          providerVirtualAccountId,
          providerStatus: "active",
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
          createdAt: now,
        });
      }
    });
    return getAccount(normalizedUid);
  }

  async function markReconciliationPending({ uid, code, message, delayMs = 5000 } = {}) {
    const ref = accountRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      if (!PENDING_ACCOUNT_STATES.has(snapshot.data()?.state)) return;
      const attempts = Math.max(0, Number(snapshot.data()?.attemptCount ?? 0)) + 1;
      transaction.set(
        ref,
        {
          state: "RECONCILING_CREATE",
          attemptCount: attempts,
          nextAttemptAt: new Date(Date.now() + Math.max(1000, delayMs)),
          lastErrorCode: asNonEmptyString(code) ?? "PROVIDER_OUTCOME_UNKNOWN",
          lastErrorMessage:
            safeMessage(message) ?? "Checking whether Flutterwave created the account.",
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

  async function markActionRequired({ uid, code, message } = {}) {
    const ref = accountRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Permanent funding account not found.");
      if (!PENDING_ACCOUNT_STATES.has(snapshot.data()?.state)) return;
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
    });
    return getAccount(uid);
  }

  async function claimDueProvisioning({ workerId, limit = 25, leaseMs = 60_000 } = {}) {
    const now = new Date();
    const snapshot = await accounts
      .where("state", "==", "RECONCILING_CREATE")
      .where("nextAttemptAt", "<=", now)
      .limit(Math.max(1, Math.min(100, Number(limit) || 25)))
      .get();
    const claimed = [];
    for (const candidate of snapshot.docs) {
      const leaseToken = crypto.randomUUID();
      const account = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(candidate.ref);
        const data = fresh.data() ?? {};
        const leaseExpiresMs = data.leaseExpiresAt?.toMillis?.() ?? 0;
        if (
          data.state !== "RECONCILING_CREATE" ||
          (leaseExpiresMs > Date.now() && data.leaseOwner !== workerId)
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
    const uid = asNonEmptyString(index.data()?.uid);
    return uid == null ? null : getAccount(uid);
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
    const remainderBefore =
      Number(remainderSnapshot.data()?.amountKobo ?? 0) +
      Number(restoredRemainderKobo ?? 0);
    if (!Number.isSafeInteger(remainderBefore) || remainderBefore < 0 || remainderBefore > 99) {
      throw new Error("Permanent funding remainder is invalid.");
    }
    const combinedKobo = remainderBefore + grossAmountKobo;
    const creditedAmount = Math.floor(combinedKobo / 100);
    const remainderAfter = combinedKobo % 100;
    const availableBefore = Number(wallet.availableBalance ?? 0);
    if (!Number.isSafeInteger(availableBefore) || availableBefore < 0) {
      throw new Error("Wallet balance is invalid.");
    }
    const balanceAfter = availableBefore + creditedAmount;
    const now = FieldValue.serverTimestamp();
    const netProviderKobo = grossAmountKobo - providerFeeKobo;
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
    accountingEntries.push({
        accountId: wallets.buildUserAvailableLiabilityAccountId(uid),
        accountType: "liability",
        ownerType: "user",
        userId: uid,
        debitMinor: 0,
        creditMinor: grossAmountKobo,
        currency: "NGN",
      });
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
    await wallets.postAccountingJournalInTransaction({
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
          creditedAmount,
          remainderBefore,
          remainderAfter,
        },
      },
      entries: accountingEntries,
    });

    transaction.set(
      wallets.walletRef(uid),
      {
        availableBalance: balanceAfter,
        totalDeposited: Number(wallet.totalDeposited ?? 0) + creditedAmount,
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
        grossAmountKobo: Number(daySnapshot.data()?.grossAmountKobo ?? 0) + grossAmountKobo,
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
          Number(monthSnapshot.data()?.grossAmountKobo ?? 0) + grossAmountKobo,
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
      transaction.create(ledgerDocumentRef, {
        ledgerId: ledgerDocumentRef.id,
        userId: uid,
        walletTransactionId: transactionDocumentRef.id,
        type: "deposit",
        direction: "credit",
        amount: creditedAmount,
        grossAmountKobo,
        providerFeeKobo,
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
    }
    return { creditedAmount, remainderBefore, remainderAfter, balanceAfter };
  }

  async function creditVerifiedCharge({
    account,
    charge,
    config,
    forceApproveBy = null,
  } = {}) {
    const uid = requireString(account?.uid, "account.uid");
    const chargeId = requireString(charge?.id, "charge.id");
    const chargeReference = requireString(charge?.reference, "charge.reference");
    const grossAmountKobo = parseNgnToKobo(charge?.amount, "charge.amount");
    const providerFeeKobo = parseProviderFeesToKobo(charge?.fees);
    const { dayKey, monthKey } = lagosLimitKeys(
      charge?.created_datetime ? new Date(charge.created_datetime) : new Date()
    );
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

    return firestore.runTransaction(async (transaction) => {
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
      ]);
      if (claimSnapshot.exists || existingDeposit.data()?.credited === true) {
        return {
          alreadyProcessed: true,
          status: existingDeposit.data()?.status ?? "successful",
          creditedAmount: Number(existingDeposit.data()?.creditedAmount ?? 0),
        };
      }
      const freshAccount = serializeAccount(accountSnapshot);
      if (
        freshAccount == null ||
        freshAccount.providerCustomerId !== account.providerCustomerId
      ) {
        throw new Error("Permanent funding account mapping changed during verification.");
      }

      const dayUsedKobo = Number(daySnapshot.data()?.grossAmountKobo ?? 0);
      const monthUsedKobo = Number(monthSnapshot.data()?.grossAmountKobo ?? 0);
      const perLimitKobo = Number(config.perTransactionLimitNaira) * 100;
      const dailyLimitKobo = Number(config.dailyLimitNaira) * 100;
      const monthlyLimitKobo = Number(config.monthlyLimitNaira) * 100;
      const deletionPending =
        walletSnapshot.data()?.accountDeletionPending === true;
      const cancelActiveDeletion =
        deletionPending &&
        accountDeletionSnapshot.exists &&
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
      if (providerFeeKobo > grossAmountKobo) reviewReason = "provider_fee_invalid";
      else if (deletionPending && !cancelActiveDeletion) {
        reviewReason = "account_deletion_pending";
      } else if (forceApproveBy == null && config.processingMode !== "auto") {
        reviewReason = "processing_hold";
      } else if (forceApproveBy == null && grossAmountKobo > perLimitKobo) {
        reviewReason = "per_transaction_limit";
      } else if (forceApproveBy == null && dayUsedKobo + grossAmountKobo > dailyLimitKobo) {
        reviewReason = "daily_limit";
      } else if (
        forceApproveBy == null &&
        monthUsedKobo + grossAmountKobo > monthlyLimitKobo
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
        providerCustomerId: account.providerCustomerId,
        providerVirtualAccountId: account.providerVirtualAccountId,
        providerReference: chargeReference,
        grossAmountKobo,
        providerFeeKobo,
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
        writeDeletionCancellation();
        transaction.create(claimRef, claimData);
        transaction.create(pfaDepositRef, depositData);
        const wholeNaira = Math.floor(grossAmountKobo / 100);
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

  async function approveReviewDeposit({ chargeId, adminId, reason } = {}) {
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
      const [accountSnapshot, walletSnapshot, remainderSnapshot, daySnapshot, monthSnapshot] =
        await Promise.all([
          transaction.get(accountDocumentRef),
          transaction.get(walletRef),
          transaction.get(userRemainderRef),
          transaction.get(dayRef),
          transaction.get(monthRef),
        ]);
      const account = serializeAccount(accountSnapshot);
      if (account == null) throw new Error("Permanent funding account not found.");
      const result = await writeCreditInTransaction({
        transaction,
        uid,
        account,
        chargeId: normalizedChargeId,
        chargeReference: requireString(data.providerReference, "providerReference"),
        grossAmountKobo: Number(data.grossAmountKobo),
        providerFeeKobo: Number(data.providerFeeKobo ?? 0),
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
          piiPurgedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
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
    markCustomerCreated,
    markActive,
    markReconciliationPending,
    markActionRequired,
    claimDueProvisioning,
    recordWebhookEvent,
    claimDueWebhookEvents,
    markWebhookProcessed,
    rescheduleWebhook,
    getAccountByCustomerId,
    hasDeposit,
    creditVerifiedCharge,
    listReviewDeposits,
    hasUnresolvedDeposits,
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
