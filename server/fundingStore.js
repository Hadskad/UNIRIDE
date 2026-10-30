const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");

const {
  buildPendingDepositTransaction,
  buildWalletDocument,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
} = require("./walletStore");

const FUNDING_INTENTS_COLLECTION = "funding_intents";
const PROVIDER_WEBHOOK_EVENTS_COLLECTION = "provider_webhook_events";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_COLLECTION = "wallets";
const FUNDING_SCHEMA_VERSION = 1;
const FUNDING_METHOD_BANK_TRANSFER = "bank_transfer";
const UNRESOLVED_FUNDING_STATUSES = new Set([
  "INITIATING",
  "AWAITING_PAYMENT",
  "VERIFYING",
  "EXPIRED_INSTRUCTIONS",
  "REVIEW_REQUIRED",
]);

function nonEmptyString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function requireString(value, name) {
  const normalized = nonEmptyString(value);
  if (normalized == null) throw new Error(`${name} is required.`);
  return normalized;
}

function intentIdFor(userId, clientRequestId) {
  const uid = requireString(userId, "userId");
  const requestId = requireString(clientRequestId, "clientRequestId");
  const digest = crypto
    .createHash("sha256")
    .update(`${uid}\u0000${requestId}`, "utf8")
    .digest("hex");
  return `fund_${digest}`;
}

function webhookEventIdFor(rawBody, body = {}) {
  const providerWebhookId =
    nonEmptyString(body?.event_id?.toString?.()) ??
    nonEmptyString(body?.webhook_id?.toString?.()) ??
    nonEmptyString(body?.id?.toString?.());
  const eventType =
    nonEmptyString(body?.event?.toString?.()) ??
    nonEmptyString(body?.type?.toString?.()) ??
    "unknown";
  const transactionId =
    nonEmptyString(body?.data?.id?.toString?.()) ??
    nonEmptyString(body?.data?.transaction_id?.toString?.());
  const transactionStatus =
    nonEmptyString(body?.data?.status?.toString?.()) ?? "unknown";
  // Flutterwave v4 supplies a unique top-level webhook ID. Legacy v3
  // payloads generally do not, so use the documented event + transaction +
  // status identity before falling back to the exact raw request body.
  const providerIdentity =
    providerWebhookId ??
    (transactionId == null
      ? null
      : `${eventType}\u0000${transactionId}\u0000${transactionStatus}`);
  const source =
    providerIdentity ?? nonEmptyString(rawBody) ?? JSON.stringify(body ?? {});
  return `flw_evt_${crypto.createHash("sha256").update(source, "utf8").digest("hex")}`;
}

function isStaleCreatingIntent(data, nowMs) {
  if (data?.status !== "INITIATING" || data?.initiationState !== "CREATING") {
    return false;
  }
  const leaseExpiresAtMs = dateOrNull(data?.creationLeaseExpiresAt)?.getTime();
  return Number.isFinite(leaseExpiresAtMs) && leaseExpiresAtMs <= nowMs;
}

function dateOrNull(value) {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value?.toDate === "function") return value.toDate();
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function serializeIntent(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    intentId: data.intentId ?? snapshot.id,
    schemaVersion: Number(data.schemaVersion ?? FUNDING_SCHEMA_VERSION),
    userId: data.userId ?? null,
    clientRequestId: data.clientRequestId ?? null,
    depositId: data.depositId ?? null,
    txRef: data.txRef ?? null,
    method: data.method ?? null,
    provider: data.provider ?? null,
    status: data.status ?? "INITIATING",
    initiationState: data.initiationState ?? "CREATING",
    requestedAmount: Number(data.requestedAmount ?? 0),
    payableAmount: data.payableAmount == null ? null : Number(data.payableAmount),
    creditedAmount: data.creditedAmount == null ? null : Number(data.creditedAmount),
    currency: data.currency ?? WALLET_CURRENCY,
    paymentInstructions: data.paymentInstructions ?? null,
    providerTransactionId: data.providerTransactionId ?? null,
    providerStatus: data.providerStatus ?? null,
    reviewReason: data.reviewReason ?? null,
    failureReason: data.failureReason ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    instructionsCreatedAt: data.instructionsCreatedAt ?? null,
    expiresAt: data.expiresAt ?? null,
    lastProviderVerifiedAt: data.lastProviderVerifiedAt ?? null,
    lastVerificationRequestedAt: data.lastVerificationRequestedAt ?? null,
    creditedAt: data.creditedAt ?? null,
    nextVerificationAt: data.nextVerificationAt ?? null,
  };
}

function publicIntent(intent) {
  if (!intent) return null;
  return {
    intentId: intent.intentId,
    depositId: intent.depositId,
    clientRequestId: intent.clientRequestId,
    method: intent.method,
    status: intent.status,
    initiationState: intent.initiationState,
    requestedAmount: intent.requestedAmount,
    expectedWalletCreditAmount: intent.requestedAmount,
    payableAmount: intent.payableAmount,
    creditedAmount: intent.creditedAmount,
    currency: intent.currency,
    paymentInstructions: intent.paymentInstructions,
    reviewReason: intent.reviewReason,
    failureReason: intent.failureReason,
    createdAt: dateOrNull(intent.createdAt)?.toISOString() ?? null,
    updatedAt: dateOrNull(intent.updatedAt)?.toISOString() ?? null,
    instructionsCreatedAt:
      dateOrNull(intent.instructionsCreatedAt)?.toISOString() ?? null,
    expiresAt: dateOrNull(intent.expiresAt)?.toISOString() ?? null,
    creditedAt: dateOrNull(intent.creditedAt)?.toISOString() ?? null,
  };
}

function createFundingStore({ firestore } = {}) {
  if (!firestore) throw new Error("firestore is required.");
  const intents = firestore.collection(FUNDING_INTENTS_COLLECTION);
  const events = firestore.collection(PROVIDER_WEBHOOK_EVENTS_COLLECTION);
  const walletTransactions = firestore.collection(WALLET_TRANSACTIONS_COLLECTION);
  const wallets = firestore.collection(WALLET_COLLECTION);

  async function createOrLoadIntent({
    userId,
    role,
    clientRequestId,
    amount,
    currency = WALLET_CURRENCY,
    method = FUNDING_METHOD_BANK_TRANSFER,
    txRef,
    depositId,
    leaseOwner,
    leaseMs = 60_000,
    now = Date.now,
  } = {}) {
    const uid = requireString(userId, "userId");
    const requestId = requireString(clientRequestId, "clientRequestId");
    const reference = requireString(txRef, "txRef");
    const normalizedDepositId = requireString(depositId, "depositId");
    const worker = requireString(leaseOwner, "leaseOwner");
    if (!Number.isInteger(amount) || amount <= 0) throw new Error("amount must be positive.");
    if (currency !== WALLET_CURRENCY) throw new Error("Unsupported funding currency.");
    if (method !== FUNDING_METHOD_BANK_TRANSFER) throw new Error("Unsupported funding method.");

    const intentId = intentIdFor(uid, requestId);
    const intentRef = intents.doc(intentId);
    const depositRef = walletTransactions.doc(normalizedDepositId);
    const walletRef = wallets.doc(uid);
    const nowMs = typeof now === "function" ? now() : Date.now();
    const leaseExpiresAt = new Date(nowMs + leaseMs);

    return firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(intentRef);
      if (existing.exists) {
        const intent = serializeIntent(existing);
        if (
          intent.userId !== uid ||
          intent.clientRequestId !== requestId ||
          intent.requestedAmount !== amount ||
          intent.currency !== currency ||
          intent.method !== method
        ) {
          const error = new Error("clientRequestId is already bound to another funding request.");
          error.code = "funding/idempotency-conflict";
          throw error;
        }
        if (isStaleCreatingIntent(existing.data(), nowMs)) {
          const reviewReason =
            "Provider initiation did not complete before the server safety lease expired.";
          const update = {
            status: "REVIEW_REQUIRED",
            initiationState: "CREATION_LEASE_EXPIRED",
            reviewReason,
            nextVerificationAt: null,
            creationLeaseOwner: null,
            creationLeaseExpiresAt: null,
            updatedAt: FieldValue.serverTimestamp(),
          };
          transaction.update(intentRef, update);
          transaction.set(
            walletTransactions.doc(intent.depositId),
            {
              fundingStatus: "REVIEW_REQUIRED",
              status: "pending",
              failureReason: reviewReason,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
          return {
            intent: { ...intent, ...update, updatedAt: intent.updatedAt },
            created: false,
            ownsCreationLease: false,
          };
        }
        return { intent, created: false, ownsCreationLease: false };
      }

      const [walletSnapshot, depositSnapshot] = await Promise.all([
        transaction.get(walletRef),
        transaction.get(depositRef),
      ]);
      if (depositSnapshot.exists) {
        const error = new Error("Funding deposit already exists.");
        error.code = "funding/deposit-exists";
        throw error;
      }
      if (walletSnapshot.exists && walletSnapshot.data()?.accountDeletionPending === true) {
        const error = new Error("Account deletion is in progress.");
        error.code = "wallet/account-deletion-pending";
        throw error;
      }

      const timestamp = FieldValue.serverTimestamp();
      const intentData = {
        schemaVersion: FUNDING_SCHEMA_VERSION,
        intentId,
        userId: uid,
        clientRequestId: requestId,
        depositId: normalizedDepositId,
        txRef: reference,
        method,
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        status: "INITIATING",
        initiationState: "CREATING",
        requestedAmount: amount,
        payableAmount: null,
        creditedAmount: null,
        currency,
        paymentInstructions: null,
        providerTransactionId: null,
        providerStatus: null,
        reviewReason: null,
        failureReason: null,
        creationLeaseOwner: worker,
        creationLeaseExpiresAt: leaseExpiresAt,
        creationAttemptCount: 1,
        nextVerificationAt: new Date(nowMs + 120_000),
        createdAt: timestamp,
        updatedAt: timestamp,
        instructionsCreatedAt: null,
        expiresAt: null,
        lastProviderVerifiedAt: null,
        lastVerificationRequestedAt: null,
        creditedAt: null,
      };
      const deposit = {
        ...buildPendingDepositTransaction({
          txId: normalizedDepositId,
          userId: uid,
          amount,
          txRef: reference,
          source: "native_bank_transfer",
          timestamp,
        }),
        requestedAmount: amount,
        fundingIntentId: intentId,
        fundingMethod: method,
        fundingStatus: "INITIATING",
      };

      if (!walletSnapshot.exists) {
        transaction.create(walletRef, buildWalletDocument({ userId: uid, role, timestamp }));
      }
      transaction.create(depositRef, deposit);
      transaction.create(intentRef, intentData);
      return {
        intent: { ...intentData, createdAt: null, updatedAt: null },
        created: true,
        ownsCreationLease: true,
      };
    });
  }

  async function getIntentForUser({ intentId, userId } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    const snapshot = await ref.get();
    const intent = serializeIntent(snapshot);
    return intent?.userId === requireString(userId, "userId") ? intent : null;
  }

  async function findIntentByTxRef(txRef) {
    const reference = requireString(txRef, "txRef");
    const snapshot = await intents.where("txRef", "==", reference).limit(1).get();
    return snapshot.empty ? null : serializeIntent(snapshot.docs[0]);
  }

  async function listUnresolvedIntentsForUser({ userId, limit = 10 } = {}) {
    const uid = requireString(userId, "userId");
    const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 20) : 10;
    const snapshot = await intents
      .where("userId", "==", uid)
      .orderBy("createdAt", "desc")
      .limit(40)
      .get();
    return snapshot.docs
      .map(serializeIntent)
      .filter((intent) => UNRESOLVED_FUNDING_STATUSES.has(intent.status))
      .slice(0, safeLimit);
  }

  async function completeInstructions({
    intentId,
    payableAmount,
    paymentInstructions,
    expiresAt,
    now = Date.now,
  } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    if (!Number.isInteger(payableAmount) || payableAmount <= 0) {
      throw new Error("payableAmount must be a positive whole NGN amount.");
    }
    const bankName = requireString(paymentInstructions?.bankName, "paymentInstructions.bankName");
    const accountNumber = requireString(
      paymentInstructions?.accountNumber,
      "paymentInstructions.accountNumber"
    );
    const normalizedExpiry = dateOrNull(expiresAt);
    if (!normalizedExpiry) throw new Error("expiresAt is required.");
    const nowMs = typeof now === "function" ? now() : Date.now();

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Funding intent not found.");
      const data = snapshot.data() ?? {};
      if (data.status !== "INITIATING") return;
      const update = {
        status: "AWAITING_PAYMENT",
        initiationState: "COMPLETE",
        payableAmount,
        paymentInstructions: {
          bankName,
          accountNumber,
          note: nonEmptyString(paymentInstructions?.note),
        },
        expiresAt: normalizedExpiry,
        instructionsCreatedAt: FieldValue.serverTimestamp(),
        creationLeaseOwner: null,
        creationLeaseExpiresAt: null,
        reconciliationLeaseOwner: null,
        reconciliationLeaseExpiresAt: null,
        nextVerificationAt: new Date(nowMs + 120_000),
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.update(ref, update);
      transaction.set(
        walletTransactions.doc(data.depositId),
        {
          fundingStatus: "AWAITING_PAYMENT",
          payableAmount,
          fundingExpiresAt: normalizedExpiry,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  async function updateIntentState({
    intentId,
    status,
    initiationState,
    providerStatus,
    providerTransactionId,
    creditedAmount,
    reviewReason,
    failureReason,
    nextVerificationAt,
    now = Date.now,
  } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    const normalizedStatus = requireString(status, "status");
    const currentNow = typeof now === "function" ? now() : Date.now();
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Funding intent not found.");
      const current = snapshot.data() ?? {};
      if (current.status === "CREDITED" && normalizedStatus !== "CREDITED") return;
      const update = {
        status: normalizedStatus,
        updatedAt: FieldValue.serverTimestamp(),
        lastProviderVerifiedAt: FieldValue.serverTimestamp(),
        creationLeaseOwner: null,
        creationLeaseExpiresAt: null,
      };
      if (initiationState !== undefined) update.initiationState = initiationState;
      if (providerStatus !== undefined) update.providerStatus = providerStatus;
      if (providerTransactionId !== undefined) {
        update.providerTransactionId = providerTransactionId;
      }
      if (creditedAmount !== undefined) update.creditedAmount = creditedAmount;
      if (reviewReason !== undefined) update.reviewReason = reviewReason;
      if (failureReason !== undefined) update.failureReason = failureReason;
      if (nextVerificationAt !== undefined) {
        update.nextVerificationAt = nextVerificationAt;
      } else if (!["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(normalizedStatus)) {
        update.nextVerificationAt = new Date(currentNow + 5 * 60_000);
      } else {
        update.nextVerificationAt = null;
      }
      if (normalizedStatus === "CREDITED") update.creditedAt = FieldValue.serverTimestamp();
      transaction.update(ref, update);
      const depositUpdate = {
        fundingStatus: normalizedStatus,
        ...(creditedAmount === undefined ? {} : { settledAmount: creditedAmount }),
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (normalizedStatus === "FAILED") {
        depositUpdate.status = "failed";
        depositUpdate.failedAt = FieldValue.serverTimestamp();
        depositUpdate.failureReason =
          nonEmptyString(failureReason) ?? "Funding request failed.";
      } else if (normalizedStatus === "REVIEW_REQUIRED") {
        // Keep the underlying deposit pending so account deletion remains
        // fenced until operations resolves the potentially payable intent.
        depositUpdate.status = "pending";
        depositUpdate.failureReason =
          nonEmptyString(reviewReason) ?? "Funding request requires review.";
      }
      transaction.set(walletTransactions.doc(current.depositId), depositUpdate, {
        merge: true,
      });
    });
  }

  async function markInitiationUnknown({ intentId, reason, now = Date.now } = {}) {
    return updateIntentState({
      intentId,
      status: "INITIATING",
      initiationState: "UNKNOWN",
      reviewReason: nonEmptyString(reason) ?? "Provider initiation outcome is unknown.",
      nextVerificationAt: new Date((typeof now === "function" ? now() : Date.now()) + 120_000),
      now,
    });
  }

  async function requestVerification({ intentId, userId, now = Date.now, throttleMs = 30_000 } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    const uid = requireString(userId, "userId");
    const currentNow = typeof now === "function" ? now() : Date.now();
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const intent = serializeIntent(snapshot);
      if (!intent || intent.userId !== uid) return null;
      const terminal = ["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(
        intent.status
      );
      const lastRequestedMs =
        dateOrNull(intent.lastVerificationRequestedAt)?.getTime() ?? 0;
      const throttled =
        lastRequestedMs > 0 && currentNow - lastRequestedMs < throttleMs;
      if (!terminal && !throttled) {
        transaction.update(ref, {
          nextVerificationAt: new Date(currentNow),
          lastVerificationRequestedAt: new Date(currentNow),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
      return { intent, scheduled: !terminal && !throttled };
    });
  }

  async function claimDueIntents({
    workerId,
    now = Date.now,
    limit = 25,
    leaseMs = 60_000,
  } = {}) {
    const worker = requireString(workerId, "workerId");
    const currentNow = typeof now === "function" ? now() : Date.now();
    const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 100) : 25;
    const snapshot = await intents
      .where("nextVerificationAt", "<=", new Date(currentNow))
      .orderBy("nextVerificationAt", "asc")
      .limit(safeLimit)
      .get();
    const claimed = [];
    for (const document of snapshot.docs) {
      const value = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(document.ref);
        const intent = serializeIntent(fresh);
        if (!intent || ["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(intent.status)) {
          return null;
        }
        const leaseExpiry = dateOrNull(
          fresh.data()?.reconciliationLeaseExpiresAt
        )?.getTime() ?? 0;
        if (leaseExpiry > currentNow && fresh.data()?.reconciliationLeaseOwner !== worker) {
          return null;
        }
        transaction.update(document.ref, {
          reconciliationLeaseOwner: worker,
          reconciliationLeaseExpiresAt: new Date(currentNow + leaseMs),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return intent;
      });
      if (value) claimed.push(value);
    }
    return claimed;
  }

  async function recordWebhookEvent({ rawBody, body, txRef, transactionId } = {}) {
    const eventId = webhookEventIdFor(rawBody, body);
    const ref = events.doc(eventId);
    await firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(ref);
      if (existing.exists) return;
      transaction.create(ref, {
        eventId,
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        eventType: nonEmptyString(body?.event) ?? nonEmptyString(body?.["event.type"]),
        txRef: nonEmptyString(txRef),
        providerTransactionId: nonEmptyString(transactionId?.toString?.()),
        providerStatus: nonEmptyString(body?.data?.status?.toString?.()),
        state: "pending",
        attempts: 0,
        nextAttemptAt: new Date(),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        processedAt: null,
        expireAt: new Date(Date.now() + 90 * 24 * 60 * 60_000),
      });
    });
    return { eventId };
  }

  async function claimDueWebhookEvents({ workerId, now = Date.now, limit = 25, leaseMs = 60_000 } = {}) {
    const worker = requireString(workerId, "workerId");
    const currentNow = typeof now === "function" ? now() : Date.now();
    const snapshot = await events
      .where("state", "==", "pending")
      .where("nextAttemptAt", "<=", new Date(currentNow))
      .orderBy("nextAttemptAt", "asc")
      .limit(Math.min(Math.max(limit, 1), 100))
      .get();
    const claimed = [];
    for (const document of snapshot.docs) {
      const value = await firestore.runTransaction(async (transaction) => {
        const fresh = await transaction.get(document.ref);
        if (!fresh.exists || fresh.data()?.state !== "pending") return null;
        const leaseExpiry = dateOrNull(fresh.data()?.leaseExpiresAt)?.getTime() ?? 0;
        if (leaseExpiry > currentNow && fresh.data()?.leaseOwner !== worker) return null;
        transaction.update(document.ref, {
          leaseOwner: worker,
          leaseExpiresAt: new Date(currentNow + leaseMs),
          attempts: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { eventId: fresh.id, ...(fresh.data() ?? {}) };
      });
      if (value) claimed.push(value);
    }
    return claimed;
  }

  async function completeWebhookEvent({ eventId } = {}) {
    await events.doc(requireString(eventId, "eventId")).set(
      {
        state: "processed",
        processedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: null,
      },
      { merge: true }
    );
  }

  async function retryWebhookEvent({ eventId, error, retryAt } = {}) {
    await events.doc(requireString(eventId, "eventId")).set(
      {
        state: "pending",
        nextAttemptAt: dateOrNull(retryAt) ?? new Date(Date.now() + 60_000),
        leaseOwner: null,
        leaseExpiresAt: null,
        lastError: nonEmptyString(error?.message ?? `${error}`)?.slice(0, 300) ?? "Unknown error",
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  return {
    createOrLoadIntent,
    getIntentForUser,
    findIntentByTxRef,
    listUnresolvedIntentsForUser,
    completeInstructions,
    updateIntentState,
    markInitiationUnknown,
    requestVerification,
    claimDueIntents,
    recordWebhookEvent,
    claimDueWebhookEvents,
    completeWebhookEvent,
    retryWebhookEvent,
  };
}

module.exports = {
  FUNDING_INTENTS_COLLECTION,
  PROVIDER_WEBHOOK_EVENTS_COLLECTION,
  FUNDING_METHOD_BANK_TRANSFER,
  FUNDING_SCHEMA_VERSION,
  UNRESOLVED_FUNDING_STATUSES,
  createFundingStore,
  intentIdFor,
  isStaleCreatingIntent,
  publicIntent,
  serializeIntent,
  webhookEventIdFor,
};
