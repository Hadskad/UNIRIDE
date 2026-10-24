const { createHash } = require("crypto");

const { getAuth } = require("firebase-admin/auth");
const {
  FieldPath,
  FieldValue,
  Timestamp,
  getFirestore,
} = require("firebase-admin/firestore");
const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");

const {
  WALLET_COLLECTION,
  assertValidExistingDriverWallet,
  buildDriverWalletDocument,
} = require("./driverWalletProvisioning");
const { normalizeCompleteUserProfileInput, normalizePhone, normalizePlateNumber } = require("./profileInput");
const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  CLAIMS_SYNC_STATES,
  normalizeUserProfileForClaims,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");

const OPERATIONS_COLLECTION = "driver_registration_operations";
const RESERVATIONS_COLLECTION = "driver_identity_reservations";
const VALID_OPERATION_STATUSES = new Set([
  "claims_pending",
  "active",
  "failed",
  "deleted",
]);
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 50;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function requireAuthenticated(request) {
  const uid = asNonEmptyString(request.auth?.uid);
  if (uid == null) {
    throw new HttpsError("unauthenticated", "Authentication is required.");
  }
  return uid;
}

function requireAdmin(request) {
  const uid = requireAuthenticated(request);
  if (request.auth?.token?.is_admin !== true) {
    throw new HttpsError("permission-denied", "Admin access is required.");
  }
  return uid;
}

function driverRegistrationEnabled() {
  return process.env.DRIVER_SELF_REGISTRATION_ENABLED !== "false";
}

function identityReservationId(type, normalizedValue) {
  if (type !== "phone" && type !== "plate") {
    throw new TypeError("Unsupported Driver identity type.");
  }
  const value = asNonEmptyString(normalizedValue);
  if (value == null) throw new TypeError("A normalized identity value is required.");
  const digest = createHash("sha256").update(value, "utf8").digest("hex");
  return `${type}:${digest}`;
}

function normalizeDriverRegistrationInput(data, authToken = {}) {
  return normalizeCompleteUserProfileInput(
    {
      ...(data && typeof data === "object" ? data : {}),
      appRole: "rider",
    },
    authToken,
  );
}

function reservationIdsForProfile(profile) {
  return {
    phoneReservationId: identityReservationId("phone", profile.phone),
    plateReservationId: identityReservationId("plate", profile.plateNumber),
  };
}

function assertReservationAvailable(snapshot, uid, field, conflicts) {
  if (!snapshot.exists) return;
  const data = snapshot.data() ?? {};
  if (data.active === true && data.ownerUid !== uid) conflicts.push(field);
}

function assertOwnedActiveReservation(snapshot, uid, type) {
  const data = snapshot.data() ?? {};
  if (!snapshot.exists || data.ownerUid !== uid || data.type !== type || data.active !== true) {
    throw new HttpsError(
      "failed-precondition",
      "Driver identity reservation is missing or invalid.",
    );
  }
}

function conflictError(fields) {
  return new HttpsError(
    "already-exists",
    "A Driver account already uses the submitted identity.",
    { reason: "DRIVER_IDENTITY_CONFLICT", fields },
  );
}

async function provisionDriverRegistration({ uid, profile, firestore = getFirestore() }) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(uid);
  const reservationIds = reservationIdsForProfile(profile);
  const phoneRef = firestore
    .collection(RESERVATIONS_COLLECTION)
    .doc(reservationIds.phoneReservationId);
  const plateRef = firestore
    .collection(RESERVATIONS_COLLECTION)
    .doc(reservationIds.plateReservationId);

  return firestore.runTransaction(async (transaction) => {
    const [operationSnapshot, userSnapshot, walletSnapshot, phoneSnapshot, plateSnapshot] =
      await Promise.all([
        transaction.get(operationRef),
        transaction.get(userRef),
        transaction.get(walletRef),
        transaction.get(phoneRef),
        transaction.get(plateRef),
      ]);
    const operation = operationSnapshot.data() ?? {};
    if (
      operationSnapshot.exists &&
      !VALID_OPERATION_STATUSES.has(operation.status)
    ) {
      throw new HttpsError(
        "failed-precondition",
        "The existing Driver registration operation is invalid.",
      );
    }
    if (operation.status === "deleted") {
      throw new HttpsError("failed-precondition", "This Driver account was deleted.");
    }
    if (
      operationSnapshot.exists &&
      (operation.phoneReservationId !== reservationIds.phoneReservationId ||
        operation.plateReservationId !== reservationIds.plateReservationId)
    ) {
      throw new HttpsError(
        "failed-precondition",
        "Driver registration details cannot change while registration is being completed.",
      );
    }

    const conflicts = [];
    assertReservationAvailable(phoneSnapshot, uid, "phone", conflicts);
    assertReservationAvailable(plateSnapshot, uid, "plateNumber", conflicts);
    if (conflicts.length > 0) throw conflictError(conflicts);

    const now = FieldValue.serverTimestamp();
    const userData = userSnapshot.data() ?? {};
    const profileUpdate = buildUserProfileUpdate({
      existing: userData,
      profile,
      serverTimestamp: now,
    });
    if (userData.deleted === true) {
      throw new HttpsError("failed-precondition", "This account was deleted.");
    }

    if (walletSnapshot.exists) {
      assertValidExistingDriverWallet({ uid, data: walletSnapshot.data() });
    } else {
      transaction.create(
        walletRef,
        buildDriverWalletDocument({ uid, timestamp: now }),
      );
    }

    const reservationDocument = (type, snapshot) => ({
      type,
      ownerUid: uid,
      active: true,
      createdAt: snapshot.data()?.createdAt ?? now,
      updatedAt: now,
    });
    transaction.set(phoneRef, reservationDocument("phone", phoneSnapshot), { merge: false });
    transaction.set(plateRef, reservationDocument("plate", plateSnapshot), { merge: false });
    transaction.set(
      userRef,
      {
        ...profileUpdate,
        claimsSync: {
          state: CLAIMS_SYNC_STATES.pending,
          errorMessage: null,
          updatedAt: now,
        },
      },
      { merge: true },
    );
    transaction.set(
      operationRef,
      {
        uid,
        status: "claims_pending",
        source: "mobile_self_service",
        attemptCount:
          (Number.isSafeInteger(operation.attemptCount) ? operation.attemptCount : 0) + 1,
        phoneReservationId: reservationIds.phoneReservationId,
        plateReservationId: reservationIds.plateReservationId,
        createdAt: operation.createdAt ?? now,
        updatedAt: now,
        completedAt: operation.completedAt ?? null,
        lastFailureCode: null,
        lastFailureStage: null,
      },
      { merge: false },
    );

    return {
      idempotent: operation.status === "active",
      walletProvisioningResult: walletSnapshot.exists ? "existing" : "created",
      ...reservationIds,
    };
  });
}

async function finalizeDriverRegistrationAfterClaims({
  uid,
  firestore = getFirestore(),
  requireOperation = false,
}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(uid);

  return firestore.runTransaction(async (transaction) => {
    const operationSnapshot = await transaction.get(operationRef);
    if (!operationSnapshot.exists) {
      if (requireOperation) {
        throw new HttpsError("failed-precondition", "Driver registration operation is missing.");
      }
      return false;
    }
    const operation = operationSnapshot.data() ?? {};
    if (operation.status === "deleted") return false;
    const phoneId = asNonEmptyString(operation.phoneReservationId);
    const plateId = asNonEmptyString(operation.plateReservationId);
    if (phoneId == null || plateId == null) {
      throw new HttpsError("failed-precondition", "Driver registration operation is invalid.");
    }
    const phoneRef = firestore.collection(RESERVATIONS_COLLECTION).doc(phoneId);
    const plateRef = firestore.collection(RESERVATIONS_COLLECTION).doc(plateId);
    const [userSnapshot, walletSnapshot, phoneSnapshot, plateSnapshot] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
      transaction.get(phoneRef),
      transaction.get(plateRef),
    ]);
    if (!userSnapshot.exists || normalizeUserProfileForClaims(uid, userSnapshot.data()).appRole !== "rider") {
      throw new HttpsError("failed-precondition", "Driver profile is missing or invalid.");
    }
    if (!walletSnapshot.exists) {
      throw new HttpsError("failed-precondition", "Driver wallet is missing.");
    }
    assertValidExistingDriverWallet({ uid, data: walletSnapshot.data() });
    assertOwnedActiveReservation(phoneSnapshot, uid, "phone");
    assertOwnedActiveReservation(plateSnapshot, uid, "plate");

    const now = FieldValue.serverTimestamp();
    transaction.update(operationRef, {
      status: "active",
      completedAt: operation.completedAt ?? now,
      updatedAt: now,
      lastFailureCode: null,
      lastFailureStage: null,
    });
    return true;
  });
}

function safeFailureCode(error) {
  return (asNonEmptyString(error?.code) ?? "internal")
    .replace(/^functions\//, "")
    .slice(0, 80);
}

async function recordRegistrationFailure({ uid, stage, error, firestore = getFirestore() }) {
  const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(uid);
  try {
    const snapshot = await operationRef.get();
    if (!snapshot.exists || snapshot.data()?.status === "deleted") return;
    await operationRef.set(
      {
        status: "failed",
        lastFailureCode: safeFailureCode(error),
        lastFailureStage: stage,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    await persistClaimsSyncState({
      uid,
      state: CLAIMS_SYNC_STATES.failed,
      errorMessage: "Driver role synchronization failed.",
      firestore,
    });
  } catch (recordError) {
    logger.error("driver_registration_failure_record_failed", {
      uid,
      code: safeFailureCode(recordError),
    });
  }
}

async function completeDriverRegistrationCore({
  uid,
  profile,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  const authUser = await auth.getUser(uid);
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "This account is disabled.");
  }

  const provisioning = await provisionDriverRegistration({ uid, profile, firestore });
  let stage = "claims";
  try {
    const claims = await syncClaimsForExistingProfile({ uid, auth, firestore });
    stage = "finalize";
    await finalizeDriverRegistrationAfterClaims({ uid, firestore, requireOperation: true });
    logger.info("driver_registration_completed", {
      uid,
      idempotent: provisioning.idempotent,
      walletProvisioningResult: provisioning.walletProvisioningResult,
    });
    return {
      ok: true,
      status: "active",
      appRole: claims.appRole,
      claimsUpdated: claims.claimsUpdated,
      idempotent: provisioning.idempotent,
    };
  } catch (error) {
    await recordRegistrationFailure({ uid, stage, error, firestore });
    logger.error("driver_registration_completion_failed", {
      uid,
      stage,
      code: safeFailureCode(error),
    });
    throw new HttpsError(
      "internal",
      "Your Driver profile was saved, but activation could not finish. Please try again.",
    );
  }
}

async function handleCompleteDriverRegistration(request) {
  const uid = requireAuthenticated(request);
  if (!driverRegistrationEnabled()) {
    throw new HttpsError(
      "unavailable",
      "Driver registration is temporarily unavailable. Please try again later.",
      { reason: "DRIVER_REGISTRATION_DISABLED" },
    );
  }
  let profile;
  try {
    profile = normalizeDriverRegistrationInput(request.data, request.auth?.token ?? {});
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }
  return completeDriverRegistrationCore({ uid, profile });
}

function timestampMillis(value) {
  if (value && typeof value.toMillis === "function") return value.toMillis();
  if (value instanceof Date) return value.getTime();
  return Number.isFinite(value) ? Number(value) : null;
}

function encodeCursor(snapshot, status) {
  const createdAt = timestampMillis(snapshot.data()?.createdAt);
  if (createdAt == null) return null;
  return Buffer.from(
    JSON.stringify({ version: 1, createdAt, uid: snapshot.id, status }),
  ).toString("base64url");
}

function decodeCursor(value, expectedStatus) {
  const encoded = asNonEmptyString(value);
  if (encoded == null) return null;
  try {
    const decoded = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (
      decoded?.version !== 1 ||
      !Number.isFinite(decoded.createdAt) ||
      asNonEmptyString(decoded.uid) == null ||
      decoded.status !== expectedStatus
    ) {
      throw new Error("invalid cursor");
    }
    return { createdAt: Timestamp.fromMillis(decoded.createdAt), uid: decoded.uid };
  } catch (_) {
    throw new HttpsError("invalid-argument", "The pagination cursor is invalid.");
  }
}

function normalizeListInput(data) {
  const payload = data && typeof data === "object" ? data : {};
  const status = asNonEmptyString(payload.status)?.toLowerCase() ?? "all";
  if (status !== "all" && !VALID_OPERATION_STATUSES.has(status)) {
    throw new HttpsError("invalid-argument", "The registration status filter is invalid.");
  }
  const rawLimit = Number(payload.limit);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), MAX_PAGE_SIZE)
    : DEFAULT_PAGE_SIZE;
  return { status, limit, cursor: decodeCursor(payload.cursor, status) };
}

async function listDriverRegistrationsCore({ data, firestore = getFirestore() }) {
  const { status, limit, cursor } = normalizeListInput(data);
  let query = firestore.collection(OPERATIONS_COLLECTION);
  if (status !== "all") query = query.where("status", "==", status);
  query = query.orderBy("createdAt", "desc").orderBy(FieldPath.documentId(), "desc");
  if (cursor) query = query.startAfter(cursor.createdAt, cursor.uid);
  const snapshot = await query.limit(limit + 1).get();
  const operationDocuments = snapshot.docs.slice(0, limit);
  const profileSnapshots = operationDocuments.length === 0
    ? []
    : await firestore.getAll(
        ...operationDocuments.map((document) => firestore.collection("users").doc(document.id)),
      );
  const profileByUid = new Map(profileSnapshots.map((profile) => [profile.id, profile]));
  const registrations = operationDocuments.map((document) => {
    const operation = document.data() ?? {};
    const profile = profileByUid.get(document.id)?.data() ?? {};
    return {
      uid: document.id,
      name: asNonEmptyString(profile.name),
      phone: asNonEmptyString(profile.phone),
      plateNumber: asNonEmptyString(profile.plateNumber),
      status: VALID_OPERATION_STATUSES.has(operation.status) ? operation.status : "failed",
      source: asNonEmptyString(operation.source),
      attemptCount: Number.isSafeInteger(operation.attemptCount) ? operation.attemptCount : 0,
      createdAt: timestampMillis(operation.createdAt),
      updatedAt: timestampMillis(operation.updatedAt),
      completedAt: timestampMillis(operation.completedAt),
      lastFailureCode: asNonEmptyString(operation.lastFailureCode),
      lastFailureStage: asNonEmptyString(operation.lastFailureStage),
    };
  });
  const hasMore = snapshot.docs.length > limit;
  const lastDocument = operationDocuments.at(-1);
  return {
    registrations,
    pageInfo: {
      hasMore,
      nextCursor: hasMore && lastDocument ? encodeCursor(lastDocument, status) : null,
    },
  };
}

async function handleListDriverRegistrations(request) {
  requireAdmin(request);
  return listDriverRegistrationsCore({ data: request.data });
}

function sameIdentityValues(data, expected) {
  return data?.phone === expected.phone && data?.plateNumber === expected.plateNumber;
}

async function reconcileDriverIdentityUpdate({ uid, before, after, firestore = getFirestore() }) {
  if (after?.role !== "rider" || after?.deleted === true) return { action: "ignored" };
  if (before?.phone === after?.phone && before?.plateNumber === after?.plateNumber) {
    return { action: "ignored" };
  }

  const oldPhone = normalizePhone(before?.phone);
  const oldPlate = normalizePlateNumber(before?.plateNumber);
  const newPhone = normalizePhone(after?.phone);
  const newPlate = normalizePlateNumber(after?.plateNumber);
  const userRef = firestore.collection("users").doc(uid);
  const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(uid);

  if (oldPhone == null || oldPlate == null) {
    logger.error("driver_identity_reconciliation_invalid_previous_identity", { uid });
    return { action: "ignored" };
  }
  if (newPhone == null || newPlate == null) {
    await userRef.set({ phone: oldPhone, plateNumber: oldPlate }, { merge: true });
    return { action: "reverted", reason: "invalid" };
  }

  const oldIds = {
    phone: identityReservationId("phone", oldPhone),
    plate: identityReservationId("plate", oldPlate),
  };
  const newIds = {
    phone: identityReservationId("phone", newPhone),
    plate: identityReservationId("plate", newPlate),
  };
  const refs = {
    oldPhone: firestore.collection(RESERVATIONS_COLLECTION).doc(oldIds.phone),
    oldPlate: firestore.collection(RESERVATIONS_COLLECTION).doc(oldIds.plate),
    newPhone: firestore.collection(RESERVATIONS_COLLECTION).doc(newIds.phone),
    newPlate: firestore.collection(RESERVATIONS_COLLECTION).doc(newIds.plate),
  };

  return firestore.runTransaction(async (transaction) => {
    const [currentUser, operation, oldPhoneSnapshot, oldPlateSnapshot, newPhoneSnapshot, newPlateSnapshot] =
      await Promise.all([
        transaction.get(userRef),
        transaction.get(operationRef),
        transaction.get(refs.oldPhone),
        transaction.get(refs.oldPlate),
        transaction.get(refs.newPhone),
        transaction.get(refs.newPlate),
      ]);
    if (!currentUser.exists || !sameIdentityValues(currentUser.data(), after)) {
      return { action: "stale" };
    }
    if (!operation.exists || operation.data()?.status === "deleted") {
      return { action: "ignored" };
    }
    const conflicts = [];
    assertReservationAvailable(newPhoneSnapshot, uid, "phone", conflicts);
    assertReservationAvailable(newPlateSnapshot, uid, "plateNumber", conflicts);
    if (conflicts.length > 0) {
      transaction.set(
        userRef,
        { phone: oldPhone, plateNumber: oldPlate },
        { merge: true },
      );
      return { action: "reverted", reason: "conflict", fields: conflicts };
    }

    const now = FieldValue.serverTimestamp();
    const setReservation = (ref, snapshot, type) => {
      transaction.set(
        ref,
        {
          type,
          ownerUid: uid,
          active: true,
          createdAt: snapshot.data()?.createdAt ?? now,
          updatedAt: now,
        },
        { merge: false },
      );
    };
    setReservation(refs.newPhone, newPhoneSnapshot, "phone");
    setReservation(refs.newPlate, newPlateSnapshot, "plate");
    if (oldIds.phone !== newIds.phone && oldPhoneSnapshot.data()?.ownerUid === uid) {
      transaction.delete(refs.oldPhone);
    }
    if (oldIds.plate !== newIds.plate && oldPlateSnapshot.data()?.ownerUid === uid) {
      transaction.delete(refs.oldPlate);
    }
    transaction.update(operationRef, {
      phoneReservationId: newIds.phone,
      plateReservationId: newIds.plate,
      updatedAt: now,
    });
    if (after.phone !== newPhone || after.plateNumber !== newPlate) {
      transaction.set(userRef, { phone: newPhone, plateNumber: newPlate }, { merge: true });
    }
    return { action: "updated" };
  });
}

async function handleDriverIdentityUpdate(event) {
  const before = event.data?.before?.data();
  const after = event.data?.after?.data();
  if (!before || !after) return;
  const uid = event.params?.uid;
  if (!asNonEmptyString(uid)) return;
  const result = await reconcileDriverIdentityUpdate({ uid, before, after });
  if (result.action === "reverted") {
    logger.warn("driver_identity_update_reverted", {
      uid,
      reason: result.reason,
      fields: result.fields ?? [],
    });
  }
}

const completeDriverRegistration = onCall(handleCompleteDriverRegistration);
const listDriverRegistrations = onCall(handleListDriverRegistrations);
const reconcileDriverIdentity = onDocumentUpdated("users/{uid}", handleDriverIdentityUpdate);

module.exports = {
  OPERATIONS_COLLECTION,
  RESERVATIONS_COLLECTION,
  completeDriverRegistration,
  completeDriverRegistrationCore,
  finalizeDriverRegistrationAfterClaims,
  handleCompleteDriverRegistration,
  handleDriverIdentityUpdate,
  handleListDriverRegistrations,
  identityReservationId,
  listDriverRegistrations,
  listDriverRegistrationsCore,
  normalizeDriverRegistrationInput,
  provisionDriverRegistration,
  recordRegistrationFailure,
  reconcileDriverIdentity,
  reconcileDriverIdentityUpdate,
  reservationIdsForProfile,
};
