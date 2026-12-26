const { createHash } = require("crypto");

const { getAuth } = require("firebase-admin/auth");
const {
  FieldPath,
  FieldValue,
  Timestamp,
  getFirestore,
} = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const {
  requireDriverPhoneSignupSession,
  requireUsableAppSession,
} = require("./authSession");

const {
  WALLET_COLLECTION,
  assertValidExistingDriverWallet,
  buildDriverWalletDocument,
} = require("./driverWalletProvisioning");
const {
  DRIVER_PAYMENT_PROFILES_COLLECTION,
  assertValidExistingDriverPaymentProfile,
  buildInitialDriverPaymentProfile,
} = require("./driverPaymentProvisioning");
const {
  AUTH_CANCELLATIONS_COLLECTION,
  AUTH_IDENTITIES_COLLECTION,
  DRIVER_PHONE_ALIAS_HMAC_KEY,
  SIGNUP_ATTEMPTS_COLLECTION,
  assertValidSignupAttempt,
  buildSignupCredentialContext,
  projectIdFromEnvironment,
} = require("./driverPhoneAuth");
const { normalizeCompleteUserProfileInput } = require("./profileInput");
const { assertVerifiedEmailSignup } = require("./emailSignupAdmission");
const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  assertContactPhoneNotLinkedToAnotherAccount,
} = require("./accountPhoneReservations");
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
  return requireUsableAppSession(request);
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

async function provisionDriverRegistration({
  uid,
  profile,
  signupCredential = null,
  requirePhoneCredential = false,
  emailSignup = false,
  accountReservationSecretValue = null,
  firestore = getFirestore(),
  nowMs = Date.now(),
}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const paymentProfileRef = firestore
    .collection(DRIVER_PAYMENT_PROFILES_COLLECTION)
    .doc(uid);
  const operationRef = firestore.collection(OPERATIONS_COLLECTION).doc(uid);
  const authIdentityRef = firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(uid);
  const cancellationRef = firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid);
  const signupAttemptRef = signupCredential == null
    ? null
    : firestore
        .collection(SIGNUP_ATTEMPTS_COLLECTION)
        .doc(signupCredential.signupAttemptId);
  const reservationIds = reservationIdsForProfile(profile);
  const phoneRef = firestore
    .collection(RESERVATIONS_COLLECTION)
    .doc(reservationIds.phoneReservationId);
  const plateRef = firestore
    .collection(RESERVATIONS_COLLECTION)
    .doc(reservationIds.plateReservationId);
  const globalPhoneReservationId = accountReservationSecretValue == null
    ? null
    : accountPhoneReservationId(profile.phone, accountReservationSecretValue);
  const accountPhoneRef = globalPhoneReservationId == null
    ? null
    : firestore
        .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
        .doc(globalPhoneReservationId);

  return firestore.runTransaction(async (transaction) => {
    const [
      operationSnapshot,
      userSnapshot,
      walletSnapshot,
      paymentProfileSnapshot,
      authIdentitySnapshot,
      cancellationSnapshot,
      phoneSnapshot,
      plateSnapshot,
      signupAttemptSnapshot,
      accountPhoneSnapshot,
    ] =
      await Promise.all([
        transaction.get(operationRef),
        transaction.get(userRef),
        transaction.get(walletRef),
        transaction.get(paymentProfileRef),
        transaction.get(authIdentityRef),
        transaction.get(cancellationRef),
        transaction.get(phoneRef),
        transaction.get(plateRef),
        signupAttemptRef == null ? Promise.resolve(null) : transaction.get(signupAttemptRef),
        accountPhoneRef == null
          ? Promise.resolve({ exists: false, data: () => undefined })
          : transaction.get(accountPhoneRef),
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
    const newOperation = !operationSnapshot.exists;
    if (emailSignup && !newOperation && operation.source !== "email_password_verified_mobile") {
      throw new HttpsError("failed-precondition", "A different signup method owns this registration.");
    }
    if (emailSignup && authIdentitySnapshot.exists) {
      throw new HttpsError("failed-precondition", "A phone authentication identity already exists.");
    }
    if (newOperation && cancellationSnapshot.exists) {
      throw new HttpsError("failed-precondition", "This Driver signup was cancelled.");
    }
    if (newOperation && requirePhoneCredential) {
      if (signupCredential == null || signupAttemptSnapshot == null) {
        throw new HttpsError(
          "failed-precondition",
          "Update the app to create a Driver account.",
          { reason: "DRIVER_APP_UPDATE_REQUIRED", minimumVersion: "1.0.7+126" },
        );
      }
      if (signupCredential.phone !== profile.phone) {
        throw new HttpsError("permission-denied", "Driver signup identity does not match.");
      }
      assertValidSignupAttempt({
        snapshot: signupAttemptSnapshot,
        credential: signupCredential,
        uid,
        nowMs,
      });
      if (authIdentitySnapshot.exists) {
        throw new HttpsError("failed-precondition", "Driver authentication identity already exists.");
      }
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
    if (accountPhoneRef != null) {
      assertAccountPhoneReservationAvailable(accountPhoneSnapshot, uid);
    }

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
      transaction.create(firestore.collection("wallet_provisioning").doc(uid), {
        userId: uid, createdAt: now,
      });
      transaction.create(
        walletRef,
        buildDriverWalletDocument({ uid, timestamp: now }),
      );
    }

    if (paymentProfileSnapshot.exists) {
      assertValidExistingDriverPaymentProfile({
        uid,
        data: paymentProfileSnapshot.data(),
      });
    } else {
      transaction.create(
        paymentProfileRef,
        buildInitialDriverPaymentProfile({ uid, profile, timestamp: now }),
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
    if (accountPhoneRef != null) {
      transaction.set(accountPhoneRef, {
        schemaVersion: 1,
        ownerUid: uid,
        role: "rider",
        active: true,
        createdAt: accountPhoneSnapshot.data()?.createdAt ?? now,
        updatedAt: now,
      }, { merge: false });
    }
    if (newOperation && requirePhoneCredential) {
      transaction.create(authIdentityRef, {
        schemaVersion: 2,
        uid,
        identityType: "phone",
        primaryPhoneE164: profile.phone,
        phoneReservationId: reservationIds.phoneReservationId,
        verification: {
          status: "verified",
          verifiedAt: now,
          method: "firebase_phone_auth",
        },
        credential: {
          strategy: "firebase_password_alias_with_linked_phone",
          alias: signupCredential.alias,
          aliasVersion: signupCredential.aliasVersion,
        },
        createdAt: now,
        updatedAt: now,
      });
      transaction.update(signupAttemptRef, {
        state: "consumed",
        ownerUid: uid,
        consumedAt: now,
        updatedAt: now,
      });
    }
    transaction.set(
      userRef,
      {
        ...profileUpdate,
        ...(emailSignup ? { signupMethod: "email_password", contactPhoneVerified: false } : {}),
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
        source: newOperation && requirePhoneCredential
          ? "phone_password_sms_verified_mobile"
          : (emailSignup ? "email_password_verified_mobile" : (operation.source ?? "mobile_self_service")),
        attemptCount:
          (Number.isSafeInteger(operation.attemptCount) ? operation.attemptCount : 0) + 1,
        phoneReservationId: reservationIds.phoneReservationId,
        plateReservationId: reservationIds.plateReservationId,
        accountPhoneReservationId: globalPhoneReservationId,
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
      paymentProfileProvisioningResult: paymentProfileSnapshot.exists ? "existing" : "created",
      ...reservationIds,
    };
  });
}

async function finalizeDriverRegistrationAfterClaims({
  uid,
  firestore = getFirestore(),
  accountReservationSecretValue = null,
  requireOperation = false,
}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const paymentProfileRef = firestore
    .collection(DRIVER_PAYMENT_PROFILES_COLLECTION)
    .doc(uid);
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
    const accountPhoneId = asNonEmptyString(operation.accountPhoneReservationId);
    const accountPhoneRef = accountPhoneId == null
      ? null
      : firestore.collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION).doc(accountPhoneId);
    const [
      userSnapshot,
      walletSnapshot,
      paymentProfileSnapshot,
      phoneSnapshot,
      plateSnapshot,
      accountPhoneSnapshot,
    ] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
      transaction.get(paymentProfileRef),
      transaction.get(phoneRef),
      transaction.get(plateRef),
      accountPhoneRef == null
        ? Promise.resolve({ exists: false, data: () => undefined })
        : transaction.get(accountPhoneRef),
    ]);
    if (!userSnapshot.exists || normalizeUserProfileForClaims(uid, userSnapshot.data()).appRole !== "rider") {
      throw new HttpsError("failed-precondition", "Driver profile is missing or invalid.");
    }
    if (!walletSnapshot.exists) {
      throw new HttpsError("failed-precondition", "Driver wallet is missing.");
    }
    assertValidExistingDriverWallet({ uid, data: walletSnapshot.data() });
    if (!paymentProfileSnapshot.exists) {
      throw new HttpsError("failed-precondition", "Driver payment profile is missing.");
    }
    assertValidExistingDriverPaymentProfile({
      uid,
      data: paymentProfileSnapshot.data(),
    });
    assertOwnedActiveReservation(phoneSnapshot, uid, "phone");
    assertOwnedActiveReservation(plateSnapshot, uid, "plate");
    const userPhone = asNonEmptyString(userSnapshot.data()?.phone);
    if (accountReservationSecretValue != null) {
      const expectedAccountPhoneId = accountPhoneReservationId(
        userPhone,
        accountReservationSecretValue,
      );
      if (accountPhoneId !== expectedAccountPhoneId) {
        throw new HttpsError(
          "failed-precondition",
          "Driver account phone reservation is missing or invalid.",
        );
      }
    }
    if (accountPhoneId != null) {
      const accountPhone = accountPhoneSnapshot.data() ?? {};
      if (
        !accountPhoneSnapshot.exists ||
        accountPhone.schemaVersion !== 1 ||
        accountPhone.ownerUid !== uid ||
        accountPhone.role !== "rider" ||
        accountPhone.active !== true
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Driver account phone reservation is missing or invalid.",
        );
      }
    }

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
  signupCredential = null,
  requirePhoneCredential = false,
  emailSignup = false,
  auth = getAuth(),
  firestore = getFirestore(),
  accountReservationSecretValue = null,
}) {
  const authUser = await auth.getUser(uid);
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "This account is disabled.");
  }

  const provisioning = await provisionDriverRegistration({
    uid,
    profile,
    signupCredential,
    requirePhoneCredential,
    emailSignup,
    accountReservationSecretValue,
    firestore,
  });
  let stage = "claims";
  try {
    const claims = await syncClaimsForExistingProfile({ uid, auth, firestore });
    stage = "finalize";
    await finalizeDriverRegistrationAfterClaims({
      uid,
      firestore,
      accountReservationSecretValue,
      requireOperation: true,
    });
    logger.info("driver_registration_completed", {
      uid,
      idempotent: provisioning.idempotent,
      walletProvisioningResult: provisioning.walletProvisioningResult,
      paymentProfileProvisioningResult: provisioning.paymentProfileProvisioningResult,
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
  const uid = requireDriverPhoneSignupSession(request);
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
  const auth = getAuth();
  const firestore = getFirestore();
  const operationSnapshot = await firestore.collection(OPERATIONS_COLLECTION).doc(uid).get();
  let signupCredential = null;
  if (!operationSnapshot.exists) {
    const authUser = await auth.getUser(uid);
    signupCredential = buildSignupCredentialContext({
      data: request.data,
      authUser,
      secretValue: DRIVER_PHONE_ALIAS_HMAC_KEY.value(),
      projectId: projectIdFromEnvironment(),
    });
  }
  return completeDriverRegistrationCore({
    uid,
    profile,
    signupCredential,
    requirePhoneCredential: true,
    auth,
    firestore,
    accountReservationSecretValue: ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value(),
  });
}

async function handleCompleteEmailDriverRegistration(request) {
  const uid = requireUsableAppSession(request);
  if (!driverRegistrationEnabled()) {
    throw new HttpsError("unavailable", "Driver registration is temporarily unavailable.");
  }
  let profile;
  try {
    profile = normalizeDriverRegistrationInput(request.data, request.auth?.token ?? {});
  } catch (error) {
    throw new HttpsError("invalid-argument", error.message);
  }
  const auth = getAuth();
  const authUser = await auth.getUser(uid);
  assertVerifiedEmailSignup({ request, authUser, expectedUid: uid });
  await assertContactPhoneNotLinkedToAnotherAccount(auth, profile.phone, uid);
  return completeDriverRegistrationCore({
    uid, profile, emailSignup: true, auth, firestore: getFirestore(),
    accountReservationSecretValue: ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value(),
  });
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

const completeDriverRegistration = onCall(
  {
    secrets: [
      DRIVER_PHONE_ALIAS_HMAC_KEY,
      ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
      defineSecret("WALLET_INTEGRITY_KEYRING"),
    ],
    maxInstances: 20,
    enforceAppCheck: false,
  },
  handleCompleteDriverRegistration,
);
const completeEmailDriverRegistration = onCall({
  secrets: [ACCOUNT_PHONE_RESERVATION_HMAC_KEY, defineSecret("WALLET_INTEGRITY_KEYRING")],
  maxInstances: 20,
  enforceAppCheck: false,
}, handleCompleteEmailDriverRegistration);
const listDriverRegistrations = onCall(handleListDriverRegistrations);

module.exports = {
  OPERATIONS_COLLECTION,
  RESERVATIONS_COLLECTION,
  completeDriverRegistration,
  completeEmailDriverRegistration,
  completeDriverRegistrationCore,
  finalizeDriverRegistrationAfterClaims,
  handleCompleteDriverRegistration,
  handleCompleteEmailDriverRegistration,
  handleListDriverRegistrations,
  identityReservationId,
  listDriverRegistrations,
  listDriverRegistrationsCore,
  normalizeDriverRegistrationInput,
  provisionDriverRegistration,
  recordRegistrationFailure,
  reservationIdsForProfile,
};
