const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");
const money = require("./money");

const {
  buildPendingDepositTransaction,
  provisionWalletInTransaction,
  DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION,
  WALLET_CURRENCY,
  WALLET_LEDGER_COLLECTION,
  WALLET_PROVIDER_FLUTTERWAVE,
} = require("./walletStore");

const FUNDING_INTENTS_COLLECTION = "funding_intents";
const PROVIDER_WEBHOOK_EVENTS_COLLECTION = "provider_webhook_events";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_COLLECTION = "wallets";
const FUNDING_REVIEW_AUDIT_COLLECTION = "funding_review_audit";
const FUNDING_NOTIFICATION_OUTBOX_COLLECTION = "funding_notification_outbox";
const FUNDING_SCHEMA_VERSION = 2;
const FUNDING_METHOD_BANK_TRANSFER = "bank_transfer";
const FUNDING_REVIEW_PRESENTATION_VERSION = 1;
const EARLY_PAYMENT_VERIFICATION_DELAY_MS = 15_000;
const ACTIVE_FUNDING_STATUSES = new Set([
  "INITIATING",
  "AWAITING_PAYMENT",
  "VERIFYING",
]);
const ATTENTION_FUNDING_STATUSES = new Set([
  "EXPIRED_INSTRUCTIONS",
  "REVIEW_REQUIRED",
]);
const UNRESOLVED_FUNDING_STATUSES = new Set([
  "INITIATING",
  "AWAITING_PAYMENT",
  "VERIFYING",
  "EXPIRED_INSTRUCTIONS",
  "REVIEW_REQUIRED",
]);

const REVIEW_CODES = Object.freeze({
  LEGACY_REVIEW: "LEGACY_REVIEW",
  PROVIDER_INSTRUCTIONS_INVALID: "PROVIDER_INSTRUCTIONS_INVALID",
  INITIATION_OUTCOME_UNKNOWN: "INITIATION_OUTCOME_UNKNOWN",
  PAYMENT_REFERENCE_MISMATCH: "PAYMENT_REFERENCE_MISMATCH",
  PAYMENT_CURRENCY_MISMATCH: "PAYMENT_CURRENCY_MISMATCH",
  PAYMENT_DETAILS_UNSAFE: "PAYMENT_DETAILS_UNSAFE",
  PROVIDER_TRANSACTION_CONFLICT: "PROVIDER_TRANSACTION_CONFLICT",
  ACCOUNT_DELETION_CONFLICT: "ACCOUNT_DELETION_CONFLICT",
  PAYMENT_UNRESOLVED: "PAYMENT_UNRESOLVED",
});

const FAILURE_CODES = Object.freeze({
  PROVIDER_INSTRUCTIONS_INVALID: "PROVIDER_INSTRUCTIONS_INVALID",
  INITIATION_RECOVERY_EXHAUSTED: "INITIATION_RECOVERY_EXHAUSTED",
});

const REVIEW_STAGES = Object.freeze({
  PRE_INSTRUCTIONS: "PRE_INSTRUCTIONS",
  POST_INSTRUCTIONS: "POST_INSTRUCTIONS",
});

function reviewMessageFor(intent) {
  if (intent?.reviewStage === REVIEW_STAGES.PRE_INSTRUCTIONS) {
    return "We couldn't prepare transfer details for this request. No account details were shown. You can start another top-up.";
  }
  return "We couldn't automatically confirm this top-up. Your wallet has not been credited yet. DigiCamp support can review it using the reference below.";
}

function safeFailureMessage(intent) {
  if (intent?.reviewResolution === "NO_PAYMENT_FOUND") {
    return "No payment was found for this top-up after review.";
  }
  if (intent?.failureCode === FAILURE_CODES.PROVIDER_INSTRUCTIONS_INVALID) {
    return "We couldn't create safe bank details. No account details were shown. Please try again.";
  }
  if (intent?.failureCode === FAILURE_CODES.INITIATION_RECOVERY_EXHAUSTED) {
    return "We couldn't finish creating bank details. No account details were shown. Please try again.";
  }
  return "This top-up was not completed. No money was added to your wallet.";
}

function legacyPreInstructionFailureCode(intent) {
  if (
    intent?.status !== "REVIEW_REQUIRED" ||
    intent?.reviewStage !== REVIEW_STAGES.PRE_INSTRUCTIONS
  ) {
    return null;
  }
  if (intent.reviewCode === REVIEW_CODES.PROVIDER_INSTRUCTIONS_INVALID) {
    return FAILURE_CODES.PROVIDER_INSTRUCTIONS_INVALID;
  }
  if (intent.reviewCode === REVIEW_CODES.INITIATION_OUTCOME_UNKNOWN) {
    return FAILURE_CODES.INITIATION_RECOVERY_EXHAUSTED;
  }
  return null;
}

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
    grossAmountKobo: data.grossAmountKobo ?? null,
    digiCampFeeKobo: data.digiCampFeeKobo ?? null,
    netDepositKobo: data.netDepositKobo ?? null,
    remainderBeforeKobo: data.remainderBeforeKobo ?? null,
    remainderAfterKobo: data.remainderAfterKobo ?? null,
    currency: data.currency ?? WALLET_CURRENCY,
    paymentInstructions: data.paymentInstructions ?? null,
    providerTransactionId: data.providerTransactionId ?? null,
    providerStatus: data.providerStatus ?? null,
    reviewReason: data.reviewReason ?? null,
    reviewCode: data.reviewCode ?? null,
    reviewStage: data.reviewStage ?? null,
    reviewOpenedAt: data.reviewOpenedAt ?? null,
    reviewPresentationVersion: Number(data.reviewPresentationVersion ?? 0),
    userAcknowledgedAt: data.userAcknowledgedAt ?? null,
    userAcknowledgementAction: data.userAcknowledgementAction ?? null,
    reviewResolvedAt: data.reviewResolvedAt ?? null,
    reviewResolution: data.reviewResolution ?? null,
    reviewResolvedBy: data.reviewResolvedBy ?? null,
    reviewResolutionNote: data.reviewResolutionNote ?? null,
    failureCode: data.failureCode ?? null,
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
  const hasReview = intent.reviewOpenedAt != null || intent.status === "REVIEW_REQUIRED";
  const isReview = intent.status === "REVIEW_REQUIRED";
  const reviewMessage = isReview ? reviewMessageFor(intent) : null;
  const failureMessage = intent.status === "FAILED" ? safeFailureMessage(intent) : null;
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
    ...(intent.grossAmountKobo == null ? {} : {
      grossAmountKobo: intent.grossAmountKobo, digiCampFeeKobo: intent.digiCampFeeKobo,
      netDepositKobo: intent.netDepositKobo, remainderBeforeKobo: intent.remainderBeforeKobo,
      remainderAfterKobo: intent.remainderAfterKobo,
    }),
    currency: intent.currency,
    paymentInstructions: intent.paymentInstructions,
    reviewCode: hasReview ? intent.reviewCode : null,
    reviewStage: hasReview ? intent.reviewStage : null,
    reviewMessage,
    // Kept temporarily for older Flutter builds. This is deliberately the
    // safe customer message, never the internal/provider diagnostic.
    reviewReason: reviewMessage,
    failureReason: failureMessage,
    supportReference: intent.txRef,
    userAcknowledgedAt:
      dateOrNull(intent.userAcknowledgedAt)?.toISOString() ?? null,
    attentionEligible:
      ATTENTION_FUNDING_STATUSES.has(intent.status) &&
      intent.reviewPresentationVersion === FUNDING_REVIEW_PRESENTATION_VERSION &&
      intent.userAcknowledgedAt == null,
    reviewOpenedAt: dateOrNull(intent.reviewOpenedAt)?.toISOString() ?? null,
    reviewResolvedAt: dateOrNull(intent.reviewResolvedAt)?.toISOString() ?? null,
    reviewResolution: intent.reviewResolution ?? null,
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
  const reviewAudit = firestore.collection(FUNDING_REVIEW_AUDIT_COLLECTION);
  const notificationOutbox = firestore.collection(
    FUNDING_NOTIFICATION_OUTBOX_COLLECTION
  );
  const walletLedger = firestore.collection(WALLET_LEDGER_COLLECTION);
  const providerClaims = firestore.collection(
    DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION
  );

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
            status: "INITIATING",
            initiationState: "UNKNOWN",
            reviewReason,
            nextVerificationAt: new Date(nowMs),
            creationLeaseOwner: null,
            creationLeaseExpiresAt: null,
            updatedAt: FieldValue.serverTimestamp(),
          };
          transaction.update(intentRef, update);
          transaction.set(
            walletTransactions.doc(intent.depositId),
            {
              fundingStatus: "INITIATING",
              status: "pending",
              failureReason: null,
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
        reviewCode: null,
        reviewStage: null,
        reviewOpenedAt: null,
        reviewPresentationVersion: 0,
        userAcknowledgedAt: null,
        userAcknowledgementAction: null,
        reviewResolvedAt: null,
        reviewResolution: null,
        reviewResolvedBy: null,
        reviewResolutionNote: null,
        failureCode: null,
        failureReason: null,
        creationLeaseOwner: worker,
        creationLeaseExpiresAt: leaseExpiresAt,
        creationAttemptCount: 1,
        nextVerificationAt: new Date(nowMs + 60_000),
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
        await provisionWalletInTransaction({ firestore, transaction, walletRef, userId: uid, role, timestamp });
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

  async function migrateLegacyPreInstructionReview(intent) {
    const failureCode = legacyPreInstructionFailureCode(intent);
    if (failureCode == null) return false;
    const intentRef = intents.doc(requireString(intent.intentId, "intent.intentId"));
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(intentRef);
      const current = serializeIntent(snapshot);
      const currentFailureCode = legacyPreInstructionFailureCode(current);
      if (currentFailureCode == null) return false;
      const timestamp = FieldValue.serverTimestamp();
      const initiationState =
        currentFailureCode === FAILURE_CODES.PROVIDER_INSTRUCTIONS_INVALID
          ? "PROVIDER_RESPONSE_INVALID"
          : "RECOVERY_EXHAUSTED";
      transaction.update(intentRef, {
        status: "FAILED",
        initiationState,
        failureCode: currentFailureCode,
        failureReason:
          current.reviewReason ?? "Legacy pre-instruction review reclassified by policy.",
        nextVerificationAt: null,
        creationLeaseOwner: null,
        creationLeaseExpiresAt: null,
        reconciliationLeaseOwner: null,
        reconciliationLeaseExpiresAt: null,
        reviewResolvedAt: timestamp,
        reviewResolution: "POLICY_RECLASSIFIED_SAFE_FAILURE",
        reviewResolvedBy: "system_policy_v2",
        reviewResolutionNote:
          "No usable bank instructions were shown; customer can safely retry.",
        updatedAt: timestamp,
      });
      transaction.set(
        walletTransactions.doc(current.depositId),
        {
          status: "failed",
          fundingStatus: "FAILED",
          failedAt: timestamp,
          failureReason: safeFailureMessage({ failureCode: currentFailureCode }),
          updatedAt: timestamp,
        },
        { merge: true }
      );
      return true;
    });
  }

  async function getIntentForUser({ intentId, userId } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    const uid = requireString(userId, "userId");
    let snapshot = await ref.get();
    let intent = serializeIntent(snapshot);
    if (intent?.userId !== uid) return null;
    if (await migrateLegacyPreInstructionReview(intent)) {
      snapshot = await ref.get();
      intent = serializeIntent(snapshot);
    }
    return intent;
  }

  async function repairCreditedIntent({ intentId, userId } = {}) {
    const normalizedIntentId = requireString(intentId, "intentId");
    const uid = requireString(userId, "userId");
    const intentRef = intents.doc(normalizedIntentId);
    const outcome = await firestore.runTransaction(async (transaction) => {
      const intentSnapshot = await transaction.get(intentRef);
      const intent = serializeIntent(intentSnapshot);
      if (!intent || intent.userId !== uid) return { found: false, repaired: false };
      if (intent.status === "CREDITED") return { found: true, repaired: false };

      const depositRef = walletTransactions.doc(intent.depositId);
      const depositSnapshot = await transaction.get(depositRef);
      const deposit = depositSnapshot.data() ?? {};
      const isBoundCreditedDeposit =
        depositSnapshot.exists &&
        deposit.userId === uid &&
        deposit.type === "deposit" &&
        deposit.fundingIntentId === normalizedIntentId &&
        (deposit.credited === true || deposit.status === "successful");
      if (!isBoundCreditedDeposit) return { found: true, repaired: false };

      const creditedAmount = (
        deposit.creditedAmount ?? deposit.settledAmount ?? deposit.amount
      );
      money.wholeNairaToKobo(creditedAmount);
      const timestamp = FieldValue.serverTimestamp();
      transaction.update(intentRef, {
        status: "CREDITED",
        initiationState: "COMPLETE",
        providerStatus: "successful",
        providerTransactionId:
          deposit.flutterwaveTransactionId ?? intent.providerTransactionId ?? null,
        creditedAmount,
        ...(deposit.grossAmountKobo == null ? {} : {
          grossAmountKobo: deposit.grossAmountKobo, digiCampFeeKobo: deposit.digiCampFeeKobo,
          netDepositKobo: deposit.netDepositKobo, remainderBeforeKobo: deposit.remainderBeforeKobo,
          remainderAfterKobo: deposit.remainderAfterKobo,
        }),
        creditedAt: deposit.creditedAt ?? timestamp,
        lastProviderVerifiedAt: deposit.verifiedAt ?? timestamp,
        nextVerificationAt: null,
        creationLeaseOwner: null,
        creationLeaseExpiresAt: null,
        reconciliationLeaseOwner: null,
        reconciliationLeaseExpiresAt: null,
        reviewReason: null,
        failureCode: null,
        failureReason: null,
        updatedAt: timestamp,
      });
      transaction.set(
        depositRef,
        { fundingStatus: "CREDITED", updatedAt: timestamp },
        { merge: true }
      );
      return { found: true, repaired: true };
    });
    if (!outcome.found) return null;
    return getIntentForUser({ intentId: normalizedIntentId, userId: uid });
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
      // Backward-compatible endpoint for old apps. Terminal attention states
      // are deliberately excluded so acknowledged/legacy reviews cannot be
      // resurrected as the next active top-up.
      .filter((intent) => ACTIVE_FUNDING_STATUSES.has(intent.status))
      .slice(0, safeLimit);
  }

  async function getRecoveryForUser({ userId, limit = 40, repairLegacy = true } = {}) {
    const uid = requireString(userId, "userId");
    const safeLimit = Number.isInteger(limit) ? Math.min(Math.max(limit, 10), 80) : 40;
    const snapshot = await intents
      .where("userId", "==", uid)
      .orderBy("createdAt", "desc")
      .limit(safeLimit)
      .get();
    const values = snapshot.docs.map(serializeIntent).filter(Boolean);
    if (repairLegacy) {
      const legacyPreInstructionReviews = values.filter(
        (intent) => legacyPreInstructionFailureCode(intent) != null
      );
      if (legacyPreInstructionReviews.length > 0) {
        await Promise.all(
          legacyPreInstructionReviews.map((intent) =>
            migrateLegacyPreInstructionReview(intent)
          )
        );
        return getRecoveryForUser({ userId: uid, limit: safeLimit, repairLegacy: false });
      }
    }
    const activeIntent = values.find((intent) => ACTIVE_FUNDING_STATUSES.has(intent.status)) ?? null;
    const newestCreditedAt = values.find((intent) => intent.status === "CREDITED")?.createdAt;
    const newestCreditedMs = dateOrNull(newestCreditedAt)?.getTime() ?? 0;
    const attentionIntent = values.find((intent) => {
      if (!ATTENTION_FUNDING_STATUSES.has(intent.status)) return false;
      if (intent.userAcknowledgedAt != null) return false;
      if (intent.reviewPresentationVersion !== FUNDING_REVIEW_PRESENTATION_VERSION) {
        return false;
      }
      if (intent.status === "REVIEW_REQUIRED") {
        const createdAtMs = dateOrNull(intent.createdAt)?.getTime() ?? 0;
        if (newestCreditedMs > createdAtMs) return false;
      }
      return true;
    }) ?? null;
    return { activeIntent, attentionIntent };
  }

  async function acknowledgeIntent({ intentId, userId, action } = {}) {
    const ref = intents.doc(requireString(intentId, "intentId"));
    const uid = requireString(userId, "userId");
    const normalizedAction = requireString(action, "action");
    if (!["START_ANOTHER", "OTHER_PAYMENT_METHOD"].includes(normalizedAction)) {
      const error = new Error("Unsupported funding acknowledgement action.");
      error.code = "funding/invalid-acknowledgement-action";
      throw error;
    }
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const intent = serializeIntent(snapshot);
      if (!intent || intent.userId !== uid) return null;
      if (!ATTENTION_FUNDING_STATUSES.has(intent.status)) {
        const error = new Error("Funding intent does not require acknowledgement.");
        error.code = "funding/not-acknowledgeable";
        throw error;
      }
      if (intent.userAcknowledgedAt != null) return intent;
      const acknowledgedAt = new Date();
      transaction.update(ref, {
        userAcknowledgedAt: acknowledgedAt,
        userAcknowledgementAction: normalizedAction,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {
        ...intent,
        userAcknowledgedAt: acknowledgedAt,
        userAcknowledgementAction: normalizedAction,
      };
    });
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
        nextVerificationAt: new Date(nowMs + EARLY_PAYMENT_VERIFICATION_DELAY_MS),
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
    reviewCode,
    reviewStage,
    reviewPresentationVersion,
    reviewResolution,
    reviewResolvedBy,
    reviewResolutionNote,
    failureCode,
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
      const depositRef = walletTransactions.doc(current.depositId);
      const depositSnapshot = await transaction.get(depositRef);
      const deposit = depositSnapshot.data();
      const committed = deposit?.credited === true;
      if (committed && normalizedStatus !== "CREDITED") return;
      let acceptedCredit;
      let acceptedProviderId = providerTransactionId;
      if (normalizedStatus === "CREDITED") {
        if (!committed || deposit.userId !== current.userId || deposit.fundingIntentId !== ref.id) {
          throw new Error("A committed, bound deposit is required to mark funding credited.");
        }
        acceptedCredit = deposit.creditedAmount;
        money.wholeNairaToKobo(acceptedCredit);
        acceptedProviderId = deposit.flutterwaveTransactionId;
      } else if (creditedAmount !== undefined) {
        throw new Error("Only a committed deposit can supply the credited amount.");
      }
      const shouldQueueResolutionNotification =
        ["CREDITED", "FAILED"].includes(normalizedStatus) &&
        Number(current.reviewPresentationVersion ?? 0) ===
          FUNDING_REVIEW_PRESENTATION_VERSION &&
        current.reviewOpenedAt != null;
      const outboxRef = shouldQueueResolutionNotification
        ? notificationOutbox.doc(
            `funding_${requireString(intentId, "intentId")}_${normalizedStatus.toLowerCase()}`
          )
        : null;
      const outboxSnapshot = outboxRef ? await transaction.get(outboxRef) : null;
      const update = {
        status: normalizedStatus,
        updatedAt: FieldValue.serverTimestamp(),
        lastProviderVerifiedAt: FieldValue.serverTimestamp(),
        creationLeaseOwner: null,
        creationLeaseExpiresAt: null,
      };
      if (initiationState !== undefined) update.initiationState = initiationState;
      if (providerStatus !== undefined) update.providerStatus = providerStatus;
      if (acceptedProviderId !== undefined) {
        update.providerTransactionId = acceptedProviderId;
      }
      if (acceptedCredit !== undefined) update.creditedAmount = acceptedCredit;
      if (reviewReason !== undefined) update.reviewReason = reviewReason;
      if (reviewCode !== undefined) update.reviewCode = reviewCode;
      if (reviewStage !== undefined) update.reviewStage = reviewStage;
      if (reviewPresentationVersion !== undefined) {
        update.reviewPresentationVersion = reviewPresentationVersion;
      }
      if (
        normalizedStatus === "REVIEW_REQUIRED" &&
        current.status !== "REVIEW_REQUIRED"
      ) {
        update.reviewOpenedAt = FieldValue.serverTimestamp();
        update.reviewPresentationVersion =
          reviewPresentationVersion ?? FUNDING_REVIEW_PRESENTATION_VERSION;
        update.userAcknowledgedAt = null;
        update.userAcknowledgementAction = null;
      }
      if (normalizedStatus === "EXPIRED_INSTRUCTIONS") {
        update.reviewPresentationVersion = FUNDING_REVIEW_PRESENTATION_VERSION;
        if (current.status !== "EXPIRED_INSTRUCTIONS") {
          update.userAcknowledgedAt = null;
          update.userAcknowledgementAction = null;
        }
      }
      if (["CREDITED", "FAILED"].includes(normalizedStatus) && current.reviewOpenedAt != null) {
        update.reviewResolvedAt = FieldValue.serverTimestamp();
        update.reviewResolution =
          reviewResolution ?? (normalizedStatus === "CREDITED" ? "CREDITED" : "PROVIDER_FAILED");
        update.reviewResolvedBy = reviewResolvedBy ?? "system";
        if (reviewResolutionNote !== undefined) {
          update.reviewResolutionNote = reviewResolutionNote;
        }
      }
      if (failureReason !== undefined) update.failureReason = failureReason;
      if (failureCode !== undefined) update.failureCode = failureCode;
      if (nextVerificationAt !== undefined) {
        update.nextVerificationAt = nextVerificationAt;
      } else if (!["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(normalizedStatus)) {
        update.nextVerificationAt = new Date(currentNow + 5 * 60_000);
      } else {
        update.nextVerificationAt = null;
      }
      if (normalizedStatus === "CREDITED") {
        update.creditedAt = FieldValue.serverTimestamp();
        update.failureCode = null;
        update.failureReason = null;
      }
      if (normalizedStatus === "REVIEW_REQUIRED") {
        update.failureCode = null;
        update.failureReason = null;
      }
      transaction.update(ref, update);
      const depositUpdate = {
        fundingStatus: normalizedStatus,
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (normalizedStatus === "FAILED") {
        const failedIntent = {
          ...current,
          ...update,
          failureCode: failureCode ?? current.failureCode ?? null,
        };
        depositUpdate.status = "failed";
        depositUpdate.failedAt = FieldValue.serverTimestamp();
        depositUpdate.failureReason = safeFailureMessage(failedIntent);
      } else if (normalizedStatus === "REVIEW_REQUIRED") {
        // Keep the underlying deposit pending so account deletion remains
        // fenced until operations resolves the potentially payable intent.
        depositUpdate.status = "pending";
        depositUpdate.reviewCode = reviewCode ?? current.reviewCode ?? null;
        depositUpdate.reviewStage = reviewStage ?? current.reviewStage ?? null;
        depositUpdate.reviewMessage = reviewMessageFor({
          reviewStage: reviewStage ?? current.reviewStage,
        });
        depositUpdate.failureReason = null;
      }
      if (["CREDITED", "FAILED"].includes(normalizedStatus) && current.reviewOpenedAt != null) {
        depositUpdate.reviewResolvedAt = FieldValue.serverTimestamp();
        depositUpdate.reviewResolution =
          reviewResolution ?? (normalizedStatus === "CREDITED" ? "CREDITED" : "PROVIDER_FAILED");
      }
      transaction.set(walletTransactions.doc(current.depositId), depositUpdate, {
        merge: true,
      });
      if (outboxRef && !outboxSnapshot.exists) {
        transaction.create(outboxRef, {
          eventId: outboxRef.id,
          type: "funding_review_resolution",
          schemaVersion: 1,
          userId: current.userId,
          intentId: current.intentId ?? ref.id,
          depositId: current.depositId,
          status: normalizedStatus,
          state: "pending",
          attempts: 0,
          nextAttemptAt: new Date(currentNow),
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: null,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          expireAt: new Date(currentNow + 90 * 24 * 60 * 60_000),
        });
      }
    });
  }

  async function markInitiationUnknown({ intentId, reason, now = Date.now } = {}) {
    return updateIntentState({
      intentId,
      status: "INITIATING",
      initiationState: "UNKNOWN",
      reviewReason: nonEmptyString(reason) ?? "Provider initiation outcome is unknown.",
      nextVerificationAt: new Date((typeof now === "function" ? now() : Date.now()) + 5_000),
      now,
    });
  }

  async function resolveReviewNoPayment({
    intentId,
    adminId,
    reason,
    requestId,
    providerOutcome,
    now = Date.now,
    coolingPeriodMs = 48 * 60 * 60_000,
  } = {}) {
    const normalizedIntentId = requireString(intentId, "intentId");
    const normalizedAdminId = requireString(adminId, "adminId");
    const normalizedReason = requireString(reason, "reason");
    const normalizedRequestId = requireString(requestId, "requestId");
    if (normalizedReason.length < 10 || normalizedReason.length > 500) {
      const error = new Error("reason must be between 10 and 500 characters.");
      error.code = "funding/invalid-resolution-reason";
      throw error;
    }
    if (providerOutcome !== "not_found") {
      const error = new Error("A fresh provider not-found result is required.");
      error.code = "funding/provider-outcome-unsafe";
      throw error;
    }
    const currentNow = typeof now === "function" ? now() : Date.now();
    const intentRef = intents.doc(normalizedIntentId);
    const auditId = `review_${crypto
      .createHash("sha256")
      .update(`${normalizedIntentId}\u0000${normalizedRequestId}`, "utf8")
      .digest("hex")}`;
    const auditRef = reviewAudit.doc(auditId);
    const outboxRef = notificationOutbox.doc(
      `funding_${normalizedIntentId}_failed`
    );

    return firestore.runTransaction(async (transaction) => {
      const [intentSnapshot, auditSnapshot, outboxSnapshot] = await Promise.all([
        transaction.get(intentRef),
        transaction.get(auditRef),
        transaction.get(outboxRef),
      ]);
      const intent = serializeIntent(intentSnapshot);
      if (!intent) return null;
      if (auditSnapshot.exists) return intent;
      if (intent.status !== "REVIEW_REQUIRED") {
        const error = new Error("Funding intent is no longer under review.");
        error.code = "funding/review-not-open";
        throw error;
      }
      const coolingAnchor = dateOrNull(intent.expiresAt) ?? dateOrNull(intent.createdAt);
      if (!coolingAnchor || currentNow - coolingAnchor.getTime() < coolingPeriodMs) {
        const error = new Error("The no-payment cooling period has not elapsed.");
        error.code = "funding/review-cooling-period";
        throw error;
      }

      const depositRef = walletTransactions.doc(intent.depositId);
      const ledgerRef = walletLedger.doc(`ledger_${intent.depositId}`);
      const [depositSnapshot, ledgerSnapshot] = await Promise.all([
        transaction.get(depositRef),
        transaction.get(ledgerRef),
      ]);
      const deposit = depositSnapshot.data() ?? {};
      const providerTransactionId =
        intent.providerTransactionId ??
        deposit.flutterwaveTransactionId ??
        deposit.providerTransactionId;
      const claimSnapshot = providerTransactionId == null
        ? null
        : await transaction.get(
            providerClaims.doc(`flutterwave_${String(providerTransactionId)}`)
          );
      if (
        deposit.credited === true ||
        deposit.status === "successful" ||
        ledgerSnapshot.exists ||
        claimSnapshot?.exists
      ) {
        const error = new Error("The deposit has financial evidence and cannot be closed.");
        error.code = "funding/review-has-financial-evidence";
        throw error;
      }

      const timestamp = FieldValue.serverTimestamp();
      transaction.update(intentRef, {
        status: "FAILED",
        providerStatus: "not_found",
        failureReason: "No payment was found after provider reverification.",
        reviewResolvedAt: timestamp,
        reviewResolution: "NO_PAYMENT_FOUND",
        reviewResolvedBy: normalizedAdminId,
        reviewResolutionNote: normalizedReason,
        nextVerificationAt: null,
        updatedAt: timestamp,
      });
      transaction.set(
        depositRef,
        {
          status: "failed",
          fundingStatus: "FAILED",
          failedAt: timestamp,
          failureReason: "No payment was found for this top-up after review.",
          reviewResolvedAt: timestamp,
          reviewResolution: "NO_PAYMENT_FOUND",
          updatedAt: timestamp,
        },
        { merge: true }
      );
      transaction.create(auditRef, {
        auditId,
        action: "RESOLVE_NO_PAYMENT",
        requestId: normalizedRequestId,
        intentId: normalizedIntentId,
        depositId: intent.depositId,
        userId: intent.userId,
        adminId: normalizedAdminId,
        reason: normalizedReason,
        providerOutcome,
        previousStatus: intent.status,
        createdAt: timestamp,
      });
      if (
        !outboxSnapshot.exists &&
        intent.reviewPresentationVersion === FUNDING_REVIEW_PRESENTATION_VERSION
      ) {
        transaction.create(outboxRef, {
          eventId: outboxRef.id,
          type: "funding_review_resolution",
          schemaVersion: 1,
          userId: intent.userId,
          intentId: normalizedIntentId,
          depositId: intent.depositId,
          status: "FAILED",
          state: "pending",
          attempts: 0,
          nextAttemptAt: new Date(currentNow),
          leaseOwner: null,
          leaseExpiresAt: null,
          lastError: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          expireAt: new Date(currentNow + 90 * 24 * 60 * 60_000),
        });
      }
      return {
        ...intent,
        status: "FAILED",
        providerStatus: "not_found",
        failureReason: "No payment was found after provider reverification.",
        reviewResolvedAt: new Date(currentNow),
        reviewResolution: "NO_PAYMENT_FOUND",
        reviewResolvedBy: normalizedAdminId,
        reviewResolutionNote: normalizedReason,
      };
    });
  }

  async function requestVerification({ intentId, userId, now = Date.now, throttleMs = 5_000 } = {}) {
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
    repairCreditedIntent,
    findIntentByTxRef,
    listUnresolvedIntentsForUser,
    getRecoveryForUser,
    acknowledgeIntent,
    completeInstructions,
    updateIntentState,
    markInitiationUnknown,
    resolveReviewNoPayment,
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
  FUNDING_REVIEW_PRESENTATION_VERSION,
  EARLY_PAYMENT_VERIFICATION_DELAY_MS,
  FUNDING_REVIEW_AUDIT_COLLECTION,
  FUNDING_NOTIFICATION_OUTBOX_COLLECTION,
  ACTIVE_FUNDING_STATUSES,
  ATTENTION_FUNDING_STATUSES,
  FAILURE_CODES,
  REVIEW_CODES,
  REVIEW_STAGES,
  UNRESOLVED_FUNDING_STATUSES,
  createFundingStore,
  intentIdFor,
  isStaleCreatingIntent,
  legacyPreInstructionFailureCode,
  publicIntent,
  serializeIntent,
  webhookEventIdFor,
};
