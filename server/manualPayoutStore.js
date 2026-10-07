const crypto = require("node:crypto");
const { FieldValue } = require("firebase-admin/firestore");

const firebase = require("./firebase");
const { writeWithdrawalActivityProjection } = require("./walletActivityProjection");

const MANUAL_PAYOUT_INTENTS_COLLECTION = "manual_payout_intents";
const MANUAL_PAYOUT_LOCKS_COLLECTION = "manual_payout_locks";
const MANUAL_PAYOUT_IDEMPOTENCY_COLLECTION = "manual_payout_idempotency";
const MANUAL_PAYOUT_REFERENCE_INDEX_COLLECTION = "manual_payout_reference_index";
const WALLET_CURRENCY = "NGN";

function requestError(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function requiredString(value, fieldName) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw requestError(`${fieldName} is required.`);
  return normalized;
}

function optionalString(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  return normalized || null;
}

function normalizeClientRequestId(value) {
  const normalized = requiredString(value, "clientRequestId");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(normalized)) {
    throw requestError(
      "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens."
    );
  }
  return normalized;
}

function normalizeTransferReference(value) {
  const display = requiredString(value, "transferReference");
  if (display.length > 128 || /[\u0000-\u001f\u007f]/.test(display)) {
    throw requestError("transferReference must be at most 128 printable characters.");
  }
  return { display, canonical: display.normalize("NFKC").toLowerCase() };
}

function hash(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function serializeIntent(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    intentId: data.intentId ?? snapshot.id,
    driverId: data.driverId,
    bankAccountId: data.bankAccountId,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? WALLET_CURRENCY,
    status: data.status ?? "pending",
    bankName: data.bankName ?? null,
    bankCode: data.bankCode ?? null,
    accountNumberLast4: data.accountNumberLast4 ?? null,
    accountName: data.accountName ?? null,
    clientRequestId: data.clientRequestId ?? null,
    transferReference: data.transferReference ?? null,
    withdrawalId: data.withdrawalId ?? null,
    reviewReason: data.reviewReason ?? null,
    createdByAdminId: data.createdByAdminId ?? null,
    confirmedByAdminId: data.confirmedByAdminId ?? null,
    lastConfirmationAttemptByAdminId:
      data.lastConfirmationAttemptByAdminId ?? null,
    lastConfirmationAttemptAt: data.lastConfirmationAttemptAt ?? null,
    cancelledByAdminId: data.cancelledByAdminId ?? null,
    cancellationReason: data.cancellationReason ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    confirmedAt: data.confirmedAt ?? null,
    cancelledAt: data.cancelledAt ?? null,
  };
}

function serializeLock(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    driverId: data.driverId ?? snapshot.id,
    intentId: data.intentId ?? null,
    amount: Number(data.amount ?? 0),
    active: data.active === true,
    status: data.status ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializeBankAccount(snapshot, { includeSecret = false } = {}) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    bankAccountId: data.bankAccountId ?? snapshot.id,
    userId: data.userId,
    bankName: data.bankName ?? null,
    bankCode: data.bankCode ?? null,
    accountNumberLast4: data.accountNumberLast4 ?? null,
    accountName: data.accountName ?? null,
    isVerified: data.isVerified === true,
    isDefault: data.isDefault === true,
    isDeleted: data.isDeleted === true,
    ...(includeSecret ? { encryptedAccountNumber: data.encryptedAccountNumber } : {}),
  };
}

function serializeWithdrawal(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    withdrawalId: data.withdrawalId ?? snapshot.id,
    driverId: data.driverId,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? WALLET_CURRENCY,
    status: data.status,
    channel: data.channel ?? null,
    manualPayoutIntentId: data.manualPayoutIntentId ?? null,
    manualTransferReference: data.manualTransferReference ?? null,
    completedAt: data.completedAt ?? null,
  };
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createManualPayoutStore({ firestore = firebase.firestore() } = {}) {
  const wallets = firestore.collection("wallets");
  const profiles = firestore.collection("driver_payment_profiles");
  const banks = firestore.collection("driver_bank_accounts");
  const withdrawals = firestore.collection("withdrawals");
  const attempts = firestore.collection("withdrawal_attempts");
  const ledger = firestore.collection("wallet_ledger");
  const intents = firestore.collection(MANUAL_PAYOUT_INTENTS_COLLECTION);
  const locks = firestore.collection(MANUAL_PAYOUT_LOCKS_COLLECTION);
  const idempotency = firestore.collection(MANUAL_PAYOUT_IDEMPOTENCY_COLLECTION);
  const references = firestore.collection(MANUAL_PAYOUT_REFERENCE_INDEX_COLLECTION);

  const intentRef = (intentId) => intents.doc(requiredString(intentId, "intentId"));
  const lockRef = (driverId) => locks.doc(requiredString(driverId, "driverId"));

  async function getIntent(intentId) {
    return serializeIntent(await intentRef(intentId).get());
  }

  async function getLock(driverId) {
    return serializeLock(await lockRef(driverId).get());
  }

  async function startIntent({
    intentId,
    adminId,
    driverId,
    bankAccountId,
    clientRequestId,
  } = {}) {
    const cleanIntentId = requiredString(intentId, "intentId");
    const cleanAdminId = requiredString(adminId, "adminId");
    const cleanDriverId = requiredString(driverId, "driverId");
    const cleanBankAccountId = requiredString(bankAccountId, "bankAccountId");
    const cleanRequestId = normalizeClientRequestId(clientRequestId);
    const requestRef = idempotency.doc(hash(`${cleanAdminId}:${cleanRequestId}`));
    const documentRef = intentRef(cleanIntentId);
    const driverLockRef = lockRef(cleanDriverId);
    const walletRef = wallets.doc(cleanDriverId);
    const profileRef = profiles.doc(cleanDriverId);
    const bankRef = banks.doc(cleanBankAccountId);

    return firestore.runTransaction(async (transaction) => {
      const requestSnapshot = await transaction.get(requestRef);
      if (requestSnapshot.exists) {
        const request = requestSnapshot.data() ?? {};
        if (
          request.adminId !== cleanAdminId ||
          request.driverId !== cleanDriverId ||
          request.bankAccountId !== cleanBankAccountId
        ) {
          throw codedError(
            "wallet/manual-payout-idempotency-conflict",
            "Manual payout request conflicts with a previous request."
          );
        }
        const existingSnapshot = await transaction.get(intentRef(request.intentId));
        return { idempotent: true, intent: serializeIntent(existingSnapshot) };
      }

      const [intentSnapshot, lockSnapshot, walletSnapshot, profileSnapshot, bankSnapshot] =
        await Promise.all([
          transaction.get(documentRef),
          transaction.get(driverLockRef),
          transaction.get(walletRef),
          transaction.get(profileRef),
          transaction.get(bankRef),
        ]);
      if (intentSnapshot.exists) {
        throw codedError("wallet/manual-payout-intent-exists", "Payout intent already exists.");
      }
      const activeLock = serializeLock(lockSnapshot);
      if (activeLock?.active) {
        throw codedError(
          "wallet/manual-payout-active",
          "The driver already has an active manual payout."
        );
      }
      if (!walletSnapshot.exists) {
        throw codedError("wallet/driver-wallet-not-found", "Driver wallet not found.");
      }
      const wallet = walletSnapshot.data() ?? {};
      const availableBalance = Number(wallet.availableBalance ?? 0);
      const pendingWithdrawalBalance = Number(wallet.pendingWithdrawalBalance ?? 0);
      const activeWithdrawalId = optionalString(wallet.activeWithdrawalId);
      if (
        (wallet.currency ?? WALLET_CURRENCY) !== WALLET_CURRENCY ||
        !Number.isSafeInteger(availableBalance) ||
        !Number.isSafeInteger(pendingWithdrawalBalance) ||
        availableBalance < 0 ||
        pendingWithdrawalBalance < 0
      ) {
        throw codedError("wallet/negative-balance", "Driver wallet balance requires review.");
      }
      if (availableBalance === 0) {
        throw codedError("wallet/no-payout-balance", "Driver has no available payout balance.");
      }
      if (pendingWithdrawalBalance !== 0 || activeWithdrawalId != null) {
        throw codedError(
          "wallet/pending-withdrawal-active",
          "Driver has a withdrawal already in progress."
        );
      }
      const profile = profileSnapshot.exists ? profileSnapshot.data() ?? {} : null;
      if (!profile || profile.isActive !== true || profile.canReceivePayment !== true) {
        throw codedError(
          "wallet/driver-withdrawal-disabled",
          "Driver account is not active for withdrawals."
        );
      }
      const bank = serializeBankAccount(bankSnapshot, { includeSecret: true });
      if (
        !bank ||
        bank.userId !== cleanDriverId ||
        bank.isVerified !== true ||
        bank.isDeleted === true ||
        !bank.encryptedAccountNumber
      ) {
        throw codedError(
          "wallet/bank-account-not-verified",
          "Verified bank account not found."
        );
      }

      const now = FieldValue.serverTimestamp();
      const document = {
        intentId: cleanIntentId,
        driverId: cleanDriverId,
        bankAccountId: cleanBankAccountId,
        amount: availableBalance,
        currency: WALLET_CURRENCY,
        status: "pending",
        bankName: bank.bankName,
        bankCode: bank.bankCode,
        accountNumberLast4: bank.accountNumberLast4,
        accountName: bank.accountName,
        clientRequestId: cleanRequestId,
        transferReference: null,
        transferReferenceHash: null,
        withdrawalId: null,
        reviewReason: null,
        createdByAdminId: cleanAdminId,
        confirmedByAdminId: null,
        cancelledByAdminId: null,
        cancellationReason: null,
        createdAt: now,
        updatedAt: now,
        confirmedAt: null,
        cancelledAt: null,
      };
      transaction.create(documentRef, document);
      transaction.set(driverLockRef, {
        driverId: cleanDriverId,
        intentId: cleanIntentId,
        amount: availableBalance,
        active: true,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      });
      transaction.create(requestRef, {
        adminId: cleanAdminId,
        clientRequestId: cleanRequestId,
        intentId: cleanIntentId,
        driverId: cleanDriverId,
        bankAccountId: cleanBankAccountId,
        createdAt: now,
      });
      return {
        idempotent: false,
        intent: serializeIntent({ exists: true, id: cleanIntentId, data: () => document }),
        bankAccount: bank,
      };
    });
  }

  async function confirmIntent({ intentId, adminId, transferReference } = {}) {
    const cleanIntentId = requiredString(intentId, "intentId");
    const cleanAdminId = requiredString(adminId, "adminId");
    const reference = normalizeTransferReference(transferReference);
    const referenceHash = hash(reference.canonical);
    const documentRef = intentRef(cleanIntentId);
    const referenceRef = references.doc(referenceHash);

    return firestore.runTransaction(async (transaction) => {
      const intentSnapshot = await transaction.get(documentRef);
      const intent = serializeIntent(intentSnapshot);
      const rawIntent = intentSnapshot.data?.() ?? {};
      if (!intent) {
        throw codedError("wallet/manual-payout-not-found", "Manual payout intent not found.");
      }
      if (
        typeof intent.driverId !== "string" ||
        !intent.driverId.trim() ||
        !Number.isSafeInteger(intent.amount) ||
        intent.amount <= 0 ||
        intent.currency !== WALLET_CURRENCY ||
        !["pending", "review_required", "confirmed", "cancelled"].includes(
          intent.status
        )
      ) {
        throw codedError(
          "wallet/manual-payout-invalid",
          "Manual payout intent data requires review."
        );
      }
      const withdrawalId = intent.withdrawalId ?? `manual_${cleanIntentId}`;
      const attemptId = `${withdrawalId}_attempt_1`;
      const driverLockRef = lockRef(intent.driverId);
      const walletRef = wallets.doc(intent.driverId);
      const withdrawalRef = withdrawals.doc(withdrawalId);
      const attemptRef = attempts.doc(attemptId);
      const ledgerRef = ledger.doc(`ledger_${withdrawalId}_manual_payout`);
      const [lockSnapshot, walletSnapshot, referenceSnapshot, withdrawalSnapshot] =
        await Promise.all([
          transaction.get(driverLockRef),
          transaction.get(walletRef),
          transaction.get(referenceRef),
          transaction.get(withdrawalRef),
        ]);

      if (intent.status === "confirmed") {
        if (rawIntent.transferReferenceHash !== referenceHash) {
          throw codedError(
            "wallet/manual-payout-reference-conflict",
            "Manual payout was confirmed with a different reference."
          );
        }
        return {
          idempotent: true,
          reviewRequired: false,
          intent,
          withdrawal: serializeWithdrawal(withdrawalSnapshot),
        };
      }
      if (intent.status === "cancelled") {
        throw codedError(
          "wallet/manual-payout-cancelled",
          "Cancelled manual payouts cannot be confirmed."
        );
      }
      if (!["pending", "review_required"].includes(intent.status)) {
        throw codedError(
          "wallet/manual-payout-status-invalid",
          "Manual payout status does not allow confirmation."
        );
      }
      if (
        intent.status === "review_required" &&
        rawIntent.transferReferenceHash !== referenceHash
      ) {
        throw codedError(
          "wallet/manual-payout-reference-conflict",
          "Use the reference already recorded for this payout."
        );
      }
      const lock = serializeLock(lockSnapshot);
      if (!lock?.active || lock.intentId !== cleanIntentId) {
        throw codedError(
          "wallet/manual-payout-lock-missing",
          "Manual payout lock is missing or no longer active."
        );
      }
      if (
        referenceSnapshot.exists &&
        referenceSnapshot.data()?.intentId !== cleanIntentId
      ) {
        throw codedError(
          "wallet/manual-payout-reference-used",
          "Transfer reference has already been used."
        );
      }
      if (!walletSnapshot.exists) {
        throw codedError("wallet/driver-wallet-not-found", "Driver wallet not found.");
      }
      const wallet = walletSnapshot.data() ?? {};
      const availableBefore = Number(wallet.availableBalance ?? 0);
      const pendingBefore = Number(wallet.pendingWithdrawalBalance ?? 0);
      const activeWithdrawalId = optionalString(wallet.activeWithdrawalId);
      const totalWithdrawnBefore = Number(wallet.totalWithdrawn ?? 0);
      if (
        (wallet.currency ?? WALLET_CURRENCY) !== WALLET_CURRENCY ||
        !Number.isSafeInteger(availableBefore) ||
        !Number.isSafeInteger(pendingBefore) ||
        !Number.isSafeInteger(totalWithdrawnBefore) ||
        availableBefore < 0 ||
        pendingBefore < 0 ||
        totalWithdrawnBefore < 0 ||
        !Number.isSafeInteger(totalWithdrawnBefore + intent.amount)
      ) {
        throw codedError("wallet/negative-balance", "Driver wallet balance requires review.");
      }
      const now = FieldValue.serverTimestamp();
      const reviewReason =
        availableBefore < intent.amount
          ? "Available wallet balance is below the captured payout amount."
          : pendingBefore !== 0 || activeWithdrawalId != null
            ? "Driver wallet has another pending withdrawal."
            : null;
      if (reviewReason != null) {
        if (!referenceSnapshot.exists) {
          transaction.create(referenceRef, {
            referenceHash,
            intentId: cleanIntentId,
            driverId: intent.driverId,
            createdAt: now,
          });
        }
        transaction.set(
          documentRef,
          {
            status: "review_required",
            transferReference: reference.display,
            transferReferenceHash: referenceHash,
            reviewReason,
            lastConfirmationAttemptByAdminId: cleanAdminId,
            lastConfirmationAttemptAt: now,
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.set(
          driverLockRef,
          { status: "review_required", updatedAt: now },
          { merge: true }
        );
        return {
          idempotent: false,
          reviewRequired: true,
          intent: {
            ...intent,
            status: "review_required",
            transferReference: reference.display,
            reviewReason,
          },
          withdrawal: null,
        };
      }
      if (withdrawalSnapshot.exists) {
        throw codedError(
          "wallet/manual-payout-record-conflict",
          "Manual payout withdrawal record already exists."
        );
      }

      const availableAfter = availableBefore - intent.amount;
      const withdrawalDocument = {
        withdrawalId,
        driverId: intent.driverId,
        bankAccountId: intent.bankAccountId,
        amount: intent.amount,
        currency: WALLET_CURRENCY,
        feeAmount: 0,
        netAmount: intent.amount,
        status: "successful",
        channel: "manual",
        manualPayoutIntentId: cleanIntentId,
        manualTransferReference: reference.display,
        bankCode: intent.bankCode,
        bankName: intent.bankName,
        accountNumberLast4: intent.accountNumberLast4,
        accountName: intent.accountName,
        activeAttemptId: attemptId,
        finalizedAttemptId: attemptId,
        flutterwaveTransferId: null,
        flutterwaveReference: null,
        flutterwaveStatus: null,
        idempotencyKey: null,
        clientRequestId: intent.clientRequestId,
        failureReason: null,
        reviewReason: null,
        dayKey: null,
        retryCount: 0,
        createdAt: intent.createdAt ?? now,
        updatedAt: now,
        sentToFlutterwaveAt: null,
        completedAt: now,
        reversedAt: null,
      };
      const attemptDocument = {
        attemptId,
        withdrawalId,
        driverId: intent.driverId,
        attemptNumber: 1,
        provider: "manual",
        providerTransferId: null,
        providerReference: reference.display,
        providerIdempotencyKey: null,
        providerStatus: "successful",
        traceId: cleanIntentId,
        status: "successful",
        dispatchStatus: "manual_confirmed",
        failureReason: null,
        reviewReason: null,
        amount: intent.amount,
        currency: WALLET_CURRENCY,
        createdBy: "admin",
        createdByAdminId: cleanAdminId,
        retryOfAttemptId: null,
        rawSafeProviderResponse: null,
        createdAt: now,
        updatedAt: now,
        sentAt: now,
        verifiedAt: now,
        terminalAt: now,
      };
      transaction.set(
        walletRef,
        {
          availableBalance: availableAfter,
          totalWithdrawn: totalWithdrawnBefore + intent.amount,
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );
      transaction.create(withdrawalRef, withdrawalDocument);
      writeWithdrawalActivityProjection({
        firestore,
        writer: transaction,
        withdrawal: withdrawalDocument,
        projectedAt: now,
      });
      transaction.create(attemptRef, attemptDocument);
      transaction.create(ledgerRef, {
        ledgerId: `ledger_${withdrawalId}_manual_payout`,
        userId: intent.driverId,
        withdrawalId,
        manualPayoutIntentId: cleanIntentId,
        type: "manual_payout",
        direction: "debit_available",
        amount: intent.amount,
        currency: WALLET_CURRENCY,
        balanceBefore: availableBefore,
        balanceAfter: availableAfter,
        pendingWithdrawalBefore: pendingBefore,
        pendingWithdrawalAfter: pendingBefore,
        createdAt: now,
      });
      if (!referenceSnapshot.exists) {
        transaction.create(referenceRef, {
          referenceHash,
          intentId: cleanIntentId,
          driverId: intent.driverId,
          withdrawalId,
          createdAt: now,
        });
      }
      transaction.set(
        documentRef,
        {
          status: "confirmed",
          transferReference: reference.display,
          transferReferenceHash: referenceHash,
          withdrawalId,
          reviewReason: null,
          confirmedByAdminId: cleanAdminId,
          confirmedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      transaction.set(
        driverLockRef,
        { active: false, status: "confirmed", updatedAt: now },
        { merge: true }
      );
      return {
        idempotent: false,
        reviewRequired: false,
        intent: {
          ...intent,
          status: "confirmed",
          transferReference: reference.display,
          withdrawalId,
          confirmedByAdminId: cleanAdminId,
          confirmedAt: now,
          updatedAt: now,
        },
        withdrawal: serializeWithdrawal({
          exists: true,
          id: withdrawalId,
          data: () => withdrawalDocument,
        }),
      };
    });
  }

  async function cancelIntent({ intentId, adminId, reason } = {}) {
    const cleanIntentId = requiredString(intentId, "intentId");
    const cleanAdminId = requiredString(adminId, "adminId");
    const cleanReason = requiredString(reason, "reason");
    if (cleanReason.length > 240) {
      throw requestError("reason must be at most 240 characters.");
    }
    const documentRef = intentRef(cleanIntentId);

    return firestore.runTransaction(async (transaction) => {
      const intentSnapshot = await transaction.get(documentRef);
      const intent = serializeIntent(intentSnapshot);
      if (!intent) {
        throw codedError("wallet/manual-payout-not-found", "Manual payout intent not found.");
      }
      if (intent.status === "cancelled") return { idempotent: true, intent };
      if (intent.status !== "pending") {
        throw codedError(
          "wallet/manual-payout-not-cancellable",
          "Only pending manual payouts can be cancelled."
        );
      }
      const driverLockRef = lockRef(intent.driverId);
      const lock = serializeLock(await transaction.get(driverLockRef));
      if (!lock?.active || lock.intentId !== cleanIntentId) {
        throw codedError(
          "wallet/manual-payout-lock-missing",
          "Manual payout lock is missing or no longer active."
        );
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        documentRef,
        {
          status: "cancelled",
          cancellationReason: cleanReason,
          cancelledByAdminId: cleanAdminId,
          cancelledAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      transaction.set(
        driverLockRef,
        { active: false, status: "cancelled", updatedAt: now },
        { merge: true }
      );
      return {
        idempotent: false,
        intent: {
          ...intent,
          status: "cancelled",
          cancellationReason: cleanReason,
          cancelledByAdminId: cleanAdminId,
          cancelledAt: now,
          updatedAt: now,
        },
      };
    });
  }

  return { getIntent, getLock, startIntent, confirmIntent, cancelIntent };
}

module.exports = {
  MANUAL_PAYOUT_IDEMPOTENCY_COLLECTION,
  MANUAL_PAYOUT_INTENTS_COLLECTION,
  MANUAL_PAYOUT_LOCKS_COLLECTION,
  MANUAL_PAYOUT_REFERENCE_INDEX_COLLECTION,
  createManualPayoutStore,
  normalizeTransferReference,
  serializeIntent,
};
