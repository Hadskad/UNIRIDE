const { createHash, randomUUID } = require("crypto");

const { FieldValue } = require("firebase-admin/firestore");
const {
  ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED,
  AccountDeletionCancelledFundsReceivedError,
  isActiveAccountDeletionStatus,
} = require("./accountDeletionPolicy");

const {
  createWalletStore,
  buildUserFractionalLiabilityAccountId,
  buildPlatformFeeRevenueAccountId,
  userAccountingLine,
  platformAccountingLine,
} = require("./walletStore");

const ACCOUNT_DELETION_REQUESTS_COLLECTION = "account_deletion_requests";
const DRIVER_REGISTRATION_OPERATIONS_COLLECTION = "driver_registration_operations";
const DRIVER_IDENTITY_RESERVATIONS_COLLECTION = "driver_identity_reservations";
const DRIVER_AUTH_IDENTITIES_COLLECTION = "driver_auth_identities";
const STUDENT_REGISTRATION_OPERATIONS_COLLECTION = "student_registration_operations";
const STUDENT_AUTH_IDENTITIES_COLLECTION = "student_auth_identities";
const ACCOUNT_PHONE_RESERVATIONS_COLLECTION = "account_phone_reservations";
const PERMANENT_FUNDING_DEPOSITS_COLLECTION = "permanent_funding_deposits";
const PERMANENT_FUNDING_REMAINDERS_COLLECTION = "permanent_funding_remainders";
const PERMANENT_FUNDING_AUDIT_COLLECTION = "permanent_funding_audit";

class WalletAccountNotEmptyError extends Error {
  constructor(details) {
    super("Wallet funds or an active withdrawal must be resolved before account deletion.");
    this.name = "WalletAccountNotEmptyError";
    this.code = "WALLET_ACCOUNT_NOT_EMPTY";
    this.details = details;
  }
}

class FractionalRemainderConsentRequiredError extends Error {
  constructor(amountKobo) {
    super("Confirm forfeiture of the remaining fractional funding balance before deletion.");
    this.name = "FractionalRemainderConsentRequiredError";
    this.code = "FRACTIONAL_REMAINDER_CONSENT_REQUIRED";
    this.amountKobo = amountKobo;
  }
}

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function moneyValue(data, field) {
  const value = data?.[field] ?? 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 ||
      value > Math.floor(Number.MAX_SAFE_INTEGER / 100)) {
    const error = new Error(`Wallet ${field} is invalid.`);
    error.code = "WALLET_STATE_INVALID";
    throw error;
  }
  return value;
}

function toMillis(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function driverIdentityReservationId(type, value) {
  const normalized = asNonEmptyString(value);
  if (normalized == null) return null;
  return `${type}:${createHash("sha256").update(normalized, "utf8").digest("hex")}`;
}

function serializeRequest(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    uid: data.uid ?? snapshot.id,
    status: data.status ?? null,
    step: data.step ?? null,
    attemptCount: Number(data.attemptCount ?? 0),
    nextAttemptAt: data.nextAttemptAt ?? null,
    requestedAt: data.requestedAt ?? null,
    updatedAt: data.updatedAt ?? null,
    completedAt: data.completedAt ?? null,
    cancelledAt: data.cancelledAt ?? null,
    cancellationCode: data.cancellationCode ?? null,
    cancellationChargeId: data.cancellationChargeId ?? null,
    lastErrorCode: data.lastErrorCode ?? null,
    lastErrorMessage: data.lastErrorMessage ?? null,
  };
}

function paymentProfileRestoreSnapshot(snapshot) {
  if (!snapshot.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    isActive: data.isActive === true,
    canReceivePayment: data.canReceivePayment === true,
    displayName: asNonEmptyString(data.displayName),
    vehicleLabel: asNonEmptyString(data.vehicleLabel),
    plateNumberLast4: asNonEmptyString(data.plateNumberLast4),
    photoUrl: asNonEmptyString(data.photoUrl),
    disabledReason: asNonEmptyString(data.disabledReason),
  };
}

function createAccountDeletionStore({ firestore, walletStore = createWalletStore({ firestore }) } = {}) {
  if (!firestore) throw new Error("firestore is required.");
  const requests = firestore.collection(ACCOUNT_DELETION_REQUESTS_COLLECTION);
  const wallets = firestore.collection("wallets");
  const walletTransactions = firestore.collection("wallet_transactions");
  const paymentProfiles = firestore.collection("driver_payment_profiles");
  const bankAccounts = firestore.collection("driver_bank_accounts");
  const walletSecurity = firestore.collection("wallet_security");
  const permanentFundingDeposits = firestore.collection(
    PERMANENT_FUNDING_DEPOSITS_COLLECTION
  );
  const permanentFundingRemainders = firestore.collection(
    PERMANENT_FUNDING_REMAINDERS_COLLECTION
  );
  const permanentFundingAudit = firestore.collection(
    PERMANENT_FUNDING_AUDIT_COLLECTION
  );
  const users = firestore.collection("users");
  const driverRegistrationOperations = firestore.collection(
    DRIVER_REGISTRATION_OPERATIONS_COLLECTION
  );
  const driverIdentityReservations = firestore.collection(
    DRIVER_IDENTITY_RESERVATIONS_COLLECTION
  );
  const driverAuthIdentities = firestore.collection(DRIVER_AUTH_IDENTITIES_COLLECTION);
  const studentRegistrationOperations = firestore.collection(
    STUDENT_REGISTRATION_OPERATIONS_COLLECTION
  );
  const studentAuthIdentities = firestore.collection(STUDENT_AUTH_IDENTITIES_COLLECTION);
  const accountPhoneReservations = firestore.collection(
    ACCOUNT_PHONE_RESERVATIONS_COLLECTION
  );

  function requestRef(uid) {
    return requests.doc(requireNonEmptyString(uid, "uid"));
  }

  async function begin(
    uid,
    { forfeitFractionalRemainder = false, forfeitureConsentVersion = null } = {}
  ) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const requestId = randomUUID();
    const result = await firestore.runTransaction(async (transaction) => {
      const ref = requestRef(normalizedUid);
      const walletRef = wallets.doc(normalizedUid);
      const profileRef = paymentProfiles.doc(normalizedUid);
      const pendingDepositsQuery = walletTransactions
        .where("userId", "==", normalizedUid)
        .where("type", "==", "deposit")
        .where("status", "==", "pending")
        .limit(1);
      const pendingPermanentFundingQuery = permanentFundingDeposits
        .where("uid", "==", normalizedUid)
        .where("status", "==", "review_required")
        .limit(1);
      const permanentFundingRemainderRef = permanentFundingRemainders.doc(normalizedUid);
      const [
        requestSnapshot,
        walletSnapshot,
        profileSnapshot,
        pendingDepositsSnapshot,
        pendingPermanentFundingSnapshot,
        permanentFundingRemainderSnapshot,
      ] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletRef),
        transaction.get(profileRef),
        transaction.get(pendingDepositsQuery),
        transaction.get(pendingPermanentFundingQuery),
        transaction.get(permanentFundingRemainderRef),
      ]);

      const existing = serializeRequest(requestSnapshot);
      if (existing?.status === "completed") return existing;
      if (isActiveAccountDeletionStatus(existing?.status)) return existing;

      if (!walletSnapshot.exists) {
        const error = new Error("Wallet is missing and must be reviewed before deletion.");
        error.code = "WALLET_STATE_INVALID";
        throw error;
      }
      const wallet = walletSnapshot.data();
      const before = walletStore.requireProjection(normalizedUid, wallet, {
        fractionalMirror: permanentFundingRemainderSnapshot.data()?.amountKobo ?? 0,
      });
      const details = {
        availableBalance: moneyValue(wallet, "availableBalance"),
        pendingBalance: moneyValue(wallet, "pendingBalance"),
        pendingWithdrawalBalance: moneyValue(wallet, "pendingWithdrawalBalance"),
        activeWithdrawalId: asNonEmptyString(wallet.activeWithdrawalId),
        pendingDepositId: pendingDepositsSnapshot.empty
          ? null
          : pendingDepositsSnapshot.docs[0].id,
        pendingPermanentFundingChargeId: pendingPermanentFundingSnapshot.empty
          ? null
          : pendingPermanentFundingSnapshot.docs[0].id,
      };
      if (
        details.availableBalance !== 0 ||
        details.pendingBalance !== 0 ||
        details.pendingWithdrawalBalance !== 0 ||
        details.activeWithdrawalId != null ||
        details.pendingDepositId != null ||
        details.pendingPermanentFundingChargeId != null
      ) {
        throw new WalletAccountNotEmptyError(details);
      }

      const fractionalRemainderKobo = before.fractionalKobo;
      if (fractionalRemainderKobo > 0 && forfeitFractionalRemainder !== true) {
        throw new FractionalRemainderConsentRequiredError(fractionalRemainderKobo);
      }

      const now = FieldValue.serverTimestamp();
      let projection;
      if (fractionalRemainderKobo > 0) {
        const journalId = "deletion_remainder_" + requestId;
        const posting = await walletStore.postAccountingJournalInTransaction({
          transaction,
          journal: {
            journalId,
            sourceType: "fractional_remainder_forfeited",
            sourceId: requestId,
            idempotencyKey: journalId,
            currency: "NGN",
            metadata: { uid: normalizedUid },
          },
          entries: [
            userAccountingLine(buildUserFractionalLiabilityAccountId(normalizedUid),
              normalizedUid, fractionalRemainderKobo, 0),
            platformAccountingLine(buildPlatformFeeRevenueAccountId("fractional_forfeiture"),
              "revenue", 0, fractionalRemainderKobo),
          ],
        });
        projection = walletStore.projectJournal(normalizedUid, before, posting);
        const ledger = walletStore.ledgerRef("ledger_" + journalId);
        transaction.create(ledger, {
          ledgerId: ledger.id, userId: normalizedUid, currency: "NGN",
          type: "fractional_remainder_forfeited", ...projection.ledger, createdAt: now,
        });
      }

      transaction.set(
        ref,
        {
          uid: normalizedUid,
          requestId,
          status: "processing",
          step: "eligibility_confirmed",
          attemptCount: 0,
          nextAttemptAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          requestedAt: now,
          fractionalRemainderForfeitedKobo:
            fractionalRemainderKobo > 0 ? fractionalRemainderKobo : 0,
          forfeitureConsentVersion:
            fractionalRemainderKobo > 0
              ? requireNonEmptyString(forfeitureConsentVersion, "forfeitureConsentVersion")
              : null,
          paymentProfileBeforeDeletion:
            paymentProfileRestoreSnapshot(profileSnapshot),
          updatedAt: now,
        },
        { merge: false }
      );
      // All wallet mutation transactions already read this document. The
      // deletion fence prevents a deposit, payment, or withdrawal from racing
      // account removal after the zero-balance eligibility check commits.
      transaction.set(
        walletRef,
        {
          ...projection?.fields,
          accountDeletionPending: true,
          accountDeletionRequestedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      if (fractionalRemainderKobo > 0) {
        transaction.set(
          permanentFundingRemainderRef,
          {
            uid: normalizedUid,
            amountKobo: 0,
            forfeitedKobo: FieldValue.increment(fractionalRemainderKobo),
            forfeitedAt: now,
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.set(
          permanentFundingAudit.doc(`deletion_remainder_forfeiture_${normalizedUid}`),
          {
            action: "fractional_remainder_forfeited_for_deletion",
            uid: normalizedUid,
            amountKobo: fractionalRemainderKobo,
            consentVersion: requireNonEmptyString(
              forfeitureConsentVersion,
              "forfeitureConsentVersion"
            ),
            createdAt: now,
          },
          { merge: false }
        );
      }
      if (profileSnapshot.exists) {
        transaction.set(
          profileRef,
          {
            isActive: false,
            canReceivePayment: false,
            disabledReason: "account_deletion",
            displayName: "Deleted Account",
            vehicleLabel: FieldValue.delete(),
            plateNumberLast4: FieldValue.delete(),
            photoUrl: FieldValue.delete(),
            updatedAt: now,
          },
          { merge: true }
        );
      }
      return { uid: normalizedUid, status: "processing", step: "eligibility_confirmed" };
    });
    return result;
  }

  async function get(uid) {
    return serializeRequest(await requestRef(uid).get());
  }

  async function markStep(uid, step) {
    const ref = requestRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.data() ?? {};
      if (
        data.status === "cancelled" &&
        data.cancellationCode === ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
      ) {
        throw new AccountDeletionCancelledFundsReceivedError();
      }
      if (!snapshot.exists || !isActiveAccountDeletionStatus(data.status)) {
        const error = new Error("Account deletion is no longer active.");
        error.code = "ACCOUNT_DELETION_NOT_ACTIVE";
        throw error;
      }
      transaction.set(
        ref,
        {
          status: "processing",
          step: requireNonEmptyString(step, "step"),
          nextAttemptAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  async function disablePaymentProfile(uid) {
    const ref = paymentProfiles.doc(requireNonEmptyString(uid, "uid"));
    const snapshot = await ref.get();
    if (!snapshot.exists) return;
    await ref.set(
      {
        isActive: false,
        canReceivePayment: false,
        disabledReason: "account_deletion",
        displayName: "Deleted Account",
        vehicleLabel: FieldValue.delete(),
        plateNumberLast4: FieldValue.delete(),
        photoUrl: FieldValue.delete(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  async function deleteBankAccounts(uid, { batchSize = 100 } = {}) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const safeBatchSize = Math.max(1, Math.min(500, Number(batchSize) || 100));
    let deletedCount = 0;
    while (true) {
      const snapshot = await bankAccounts
        .where("userId", "==", normalizedUid)
        .limit(safeBatchSize)
        .get();
      if (snapshot.empty) break;
      const batch = firestore.batch();
      for (const doc of snapshot.docs) batch.delete(doc.ref);
      await batch.commit();
      deletedCount += snapshot.size;
      if (snapshot.size < safeBatchSize) break;
    }
    return { deletedCount };
  }

  async function deleteWalletSecurity(uid) {
    await walletSecurity.doc(requireNonEmptyString(uid, "uid")).delete();
  }

  async function anonymizeUser(uid) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const ref = users.doc(normalizedUid);
    const snapshot = await ref.get();
    if (!snapshot.exists) return;
    await ref.set(
      {
        name: "Deleted Account",
        phone: FieldValue.delete(),
        plateNumber: FieldValue.delete(),
        fcmTokens: FieldValue.delete(),
        fcmPlatform: FieldValue.delete(),
        fcmUpdatedAt: FieldValue.delete(),
        deleted: true,
        deletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  async function releaseDriverIdentityReservations(uid) {
    const normalizedUid = requireNonEmptyString(uid, "uid");
    const ownedAccountReservations = await accountPhoneReservations
      .where("ownerUid", "==", normalizedUid)
      .get();
    const userRef = users.doc(normalizedUid);
    const operationRef = driverRegistrationOperations.doc(normalizedUid);
    const authIdentityRef = driverAuthIdentities.doc(normalizedUid);
    const studentOperationRef = studentRegistrationOperations.doc(normalizedUid);
    const studentAuthIdentityRef = studentAuthIdentities.doc(normalizedUid);
    await firestore.runTransaction(async (transaction) => {
      const [
        userSnapshot,
        operationSnapshot,
        authIdentitySnapshot,
        studentOperationSnapshot,
        studentAuthIdentitySnapshot,
      ] = await Promise.all([
        transaction.get(userRef),
        transaction.get(operationRef),
        transaction.get(authIdentityRef),
        transaction.get(studentOperationRef),
        transaction.get(studentAuthIdentityRef),
      ]);
      const user = userSnapshot.data() ?? {};
      const operation = operationSnapshot.data() ?? {};
      const studentOperation = studentOperationSnapshot.data() ?? {};
      const studentIdentity = studentAuthIdentitySnapshot.data() ?? {};
      const reservationIds = new Set(
        [
          asNonEmptyString(operation.phoneReservationId),
          asNonEmptyString(operation.plateReservationId),
          driverIdentityReservationId("phone", user.phone),
          driverIdentityReservationId("plate", user.plateNumber),
        ].filter(Boolean)
      );
      const reservationRefs = [...reservationIds].map((id) =>
        driverIdentityReservations.doc(id)
      );
      const reservationSnapshots = await Promise.all(
        reservationRefs.map((ref) => transaction.get(ref))
      );
      const accountReservationIds = new Set(
        [
          asNonEmptyString(operation.accountPhoneReservationId),
          asNonEmptyString(studentOperation.phoneReservationId),
          asNonEmptyString(studentIdentity.phoneReservationId),
          ...ownedAccountReservations.docs.map((document) => document.id),
        ].filter(Boolean)
      );
      const accountReservationRefs = [...accountReservationIds].map((id) =>
        accountPhoneReservations.doc(id)
      );
      const accountReservationSnapshots = await Promise.all(
        accountReservationRefs.map((ref) => transaction.get(ref))
      );

      for (let index = 0; index < reservationRefs.length; index += 1) {
        const snapshot = reservationSnapshots[index];
        if (snapshot.exists && snapshot.data()?.ownerUid === normalizedUid) {
          transaction.delete(reservationRefs[index]);
        }
      }
      for (let index = 0; index < accountReservationRefs.length; index += 1) {
        const snapshot = accountReservationSnapshots[index];
        if (snapshot.exists && snapshot.data()?.ownerUid === normalizedUid) {
          transaction.delete(accountReservationRefs[index]);
        }
      }
      if (authIdentitySnapshot.exists) transaction.delete(authIdentityRef);
      if (studentAuthIdentitySnapshot.exists) transaction.delete(studentAuthIdentityRef);
      if (operationSnapshot.exists) {
        transaction.set(
          operationRef,
          {
            status: "deleted",
            deletedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      if (studentOperationSnapshot.exists) {
        transaction.set(
          studentOperationRef,
          {
            status: "deleted",
            deletedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
    });
  }

  async function markCompleted(uid) {
    const ref = requestRef(uid);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const data = snapshot.data() ?? {};
      if (
        data.status === "cancelled" &&
        data.cancellationCode === ACCOUNT_DELETION_CANCELLED_FUNDS_RECEIVED
      ) {
        throw new AccountDeletionCancelledFundsReceivedError();
      }
      if (!snapshot.exists || !isActiveAccountDeletionStatus(data.status)) {
        const error = new Error("Account deletion is no longer active.");
        error.code = "ACCOUNT_DELETION_NOT_ACTIVE";
        throw error;
      }
      transaction.set(
        ref,
        {
          status: "completed",
          step: "completed",
          nextAttemptAt: null,
          lastErrorCode: null,
          lastErrorMessage: null,
          paymentProfileBeforeDeletion: FieldValue.delete(),
          completedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });
  }

  async function scheduleRetry(uid, { attemptCount, nextAttemptAt, error } = {}) {
    const safeMessage = `${error?.message ?? error ?? "Unknown error"}`.slice(0, 300);
    const safeCode = asNonEmptyString(error?.code)?.slice(0, 100) ?? "ACCOUNT_DELETION_FAILED";
    const ref = requestRef(uid);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const status = snapshot.data()?.status;
      if (!snapshot.exists || !isActiveAccountDeletionStatus(status)) {
        return { scheduled: false, status: status ?? null };
      }
      transaction.set(
        ref,
        {
          status: "retry_scheduled",
          attemptCount: Math.max(1, Number(attemptCount) || 1),
          nextAttemptAt: new Date(nextAttemptAt),
          lastErrorCode: safeCode,
          lastErrorMessage: safeMessage,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return { scheduled: true, status: "retry_scheduled" };
    });
  }

  async function listDue({ nowMs = Date.now(), limit = 25 } = {}) {
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 25));
    const [processing, retrying] = await Promise.all([
      requests.where("status", "==", "processing").limit(safeLimit).get(),
      requests
        .where("status", "==", "retry_scheduled")
        .where("nextAttemptAt", "<=", new Date(nowMs))
        .limit(safeLimit)
        .get(),
    ]);
    const byUid = new Map();
    for (const doc of [...processing.docs, ...retrying.docs]) {
      const request = serializeRequest(doc);
      if (request != null) byUid.set(request.uid, request);
      if (byUid.size >= safeLimit) break;
    }
    return [...byUid.values()];
  }

  return {
    begin,
    get,
    markStep,
    disablePaymentProfile,
    deleteBankAccounts,
    deleteWalletSecurity,
    releaseDriverIdentityReservations,
    anonymizeUser,
    markCompleted,
    scheduleRetry,
    listDue,
  };
}

module.exports = {
  ACCOUNT_DELETION_REQUESTS_COLLECTION,
  WalletAccountNotEmptyError,
  FractionalRemainderConsentRequiredError,
  createAccountDeletionStore,
  serializeRequest,
  toMillis,
};
