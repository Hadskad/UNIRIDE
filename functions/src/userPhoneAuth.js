const { randomBytes, randomUUID } = require("crypto");

const { getAuth } = require("firebase-admin/auth");
const { FieldValue, Timestamp, getFirestore } = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { requireUserPhoneSignupSession } = require("./authSession");

const {
  consumeRateLimits,
  decodeHmacSecret,
  fingerprint,
  hashAttemptToken,
  hmacDigest,
  isPasswordAliasUser,
  isSmsVerifiedPasswordAliasUser,
  normalizeNigeriaPhoneNumber,
  projectIdFromEnvironment,
  requestIp,
  safeEqual,
} = require("./driverPhoneAuth");
const {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  assertPhoneAvailableForSignup,
} = require("./accountPhoneReservations");
const { buildUserProfileUpdate } = require("./profileUpdate");
const {
  WALLET_COLLECTION,
  assertValidExistingStudentWallet,
  buildStudentWalletDocument,
} = require("./studentWalletProvisioning");
const {
  CLAIMS_SYNC_STATES,
  normalizeUserProfileForClaims,
  persistClaimsSyncState,
  syncClaimsForExistingProfile,
} = require("./userProfileClaims");

const USER_PHONE_ALIAS_HMAC_KEY = defineSecret("USER_PHONE_ALIAS_HMAC_KEY");

const AUTH_IDENTITIES_COLLECTION = "student_auth_identities";
const SIGNUP_ATTEMPTS_COLLECTION = "student_auth_signup_attempts";
const AUTH_CANCELLATIONS_COLLECTION = "student_auth_cancellations";
const REGISTRATION_OPERATIONS_COLLECTION = "student_registration_operations";
const AUTH_RATE_LIMITS_COLLECTION = "account_phone_auth_rate_limits";
const ALIAS_VERSION = 1;
const MINIMUM_USER_BUILD_NUMBER = 127;
const SIGNUP_ATTEMPT_TTL_MS = 15 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RETRYABLE_REGISTRATION_STATUSES = new Set([
  "claims_pending",
  "failed",
  "active",
]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeName(value) {
  const name = asNonEmptyString(value);
  if (name == null || name.length < 2 || name.length > 120) {
    throw new HttpsError("invalid-argument", "Enter your full name.");
  }
  return name;
}

function assertCompatibleRegistrationClaims({ authUser, operationExists }) {
  const claims = authUser?.customClaims;
  if (claims == null) return;
  if (typeof claims !== "object" || Array.isArray(claims)) {
    throw new HttpsError(
      "failed-precondition",
      "User account claims are invalid.",
    );
  }
  if (!operationExists && Object.keys(claims).length > 0) {
    throw new HttpsError(
      "failed-precondition",
      "This account already has incompatible User claims.",
    );
  }
  if (
    (claims.role != null && claims.role !== "authenticated") ||
    (claims.app_role != null && claims.app_role !== "student")
  ) {
    throw new HttpsError(
      "failed-precondition",
      "This account already has an incompatible role.",
    );
  }
}

function assertValidRegistrationIdentity({
  snapshot,
  uid,
  phone,
  alias,
  phoneReservationId,
}) {
  const identity = snapshot.data() ?? {};
  if (
    !snapshot.exists ||
    identity.schemaVersion !== 2 ||
    identity.uid !== uid ||
    identity.identityType !== "phone" ||
    identity.primaryPhoneE164 !== phone ||
    identity.phoneReservationId !== phoneReservationId ||
    identity.verification?.status !== "verified" ||
    identity.verification?.method !== "firebase_phone_auth" ||
    identity.credential?.strategy !== "firebase_password_alias_with_linked_phone" ||
    identity.credential?.aliasVersion !== ALIAS_VERSION ||
    `${identity.credential?.alias ?? ""}`.toLowerCase() !== alias.toLowerCase()
  ) {
    throw new HttpsError(
      "failed-precondition",
      "User registration identity is missing or invalid.",
    );
  }
  return identity;
}

function assertOwnedActivePhoneReservation({ snapshot, uid, role = "student" }) {
  const reservation = snapshot.data() ?? {};
  if (
    !snapshot.exists ||
    reservation.schemaVersion !== 1 ||
    reservation.ownerUid !== uid ||
    reservation.role !== role ||
    reservation.active !== true
  ) {
    throw new HttpsError(
      "failed-precondition",
      "User phone reservation is missing or invalid.",
    );
  }
  return reservation;
}

function userPhoneSignupEnabled() {
  return process.env.USER_PHONE_SIGNUP_ENABLED === "true";
}

function deriveUserAlias({ phone, secret, projectId }) {
  const normalizedPhone = normalizeNigeriaPhoneNumber(phone);
  const normalizedProjectId = asNonEmptyString(projectId)?.toLowerCase();
  if (normalizedProjectId == null || !/^[a-z0-9-]+$/.test(normalizedProjectId)) {
    throw new TypeError("A valid Firebase project ID is required.");
  }
  const digest = hmacDigest(secret, "student-phone-alias", normalizedPhone);
  return `student-v${ALIAS_VERSION}-${digest}@${normalizedProjectId}.firebaseapp.com`;
}

function parsePrepareInput(data) {
  const payload = data && typeof data === "object" ? data : {};
  const mode = asNonEmptyString(payload.mode)?.toLowerCase();
  if (mode !== "sign_in" && mode !== "sign_up") {
    throw new HttpsError("invalid-argument", "A valid authentication mode is required.");
  }
  const phone = normalizeNigeriaPhoneNumber(payload.phone);
  const buildNumber = Number(payload.appBuildNumber);
  if (
    mode === "sign_up" &&
    (!Number.isSafeInteger(buildNumber) || buildNumber < MINIMUM_USER_BUILD_NUMBER)
  ) {
    throw new HttpsError(
      "failed-precondition",
      "Update DigiCamp to create a User account.",
      { reason: "USER_APP_UPDATE_REQUIRED", minimumBuildNumber: MINIMUM_USER_BUILD_NUMBER },
    );
  }
  return { mode, phone };
}

async function createSignupAttempt({
  phone,
  alias,
  secret,
  firestore,
  nowMs,
  ownerUid = null,
}) {
  const signupAttemptId = randomUUID();
  const signupAttemptToken = randomBytes(32).toString("base64url");
  await firestore.collection(SIGNUP_ATTEMPTS_COLLECTION).doc(signupAttemptId).create({
    schemaVersion: 1,
    mode: "sign_up",
    state: "prepared",
    phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
    aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
    aliasVersion: ALIAS_VERSION,
    tokenHash: hashAttemptToken(signupAttemptToken),
    ownerUid,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
    expiresAt: Timestamp.fromMillis(nowMs + SIGNUP_ATTEMPT_TTL_MS),
    consumedAt: null,
  });
  return { signupAttemptId, signupAttemptToken };
}

async function prepareUserPhoneAuthCore({
  data,
  request,
  secretValue,
  reservationSecretValue,
  auth = null,
  firestore = getFirestore(),
  now = Date.now,
  projectId = projectIdFromEnvironment(),
}) {
  const { mode, phone } = parsePrepareInput(data);
  if (mode === "sign_up" && !userPhoneSignupEnabled()) {
    throw new HttpsError(
      "unavailable",
      "User registration is temporarily unavailable. Please try again later.",
      { reason: "USER_PHONE_SIGNUP_DISABLED" },
    );
  }
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveUserAlias({ phone, secret, projectId });
  const nowMs = now();
  const limits = mode === "sign_up"
    ? [
        {
          kind: "user-signup-ip",
          fingerprint: fingerprint(secret, "student-auth-ip", requestIp(request)),
          maximum: 20,
        },
        {
          kind: "user-signup-phone",
          fingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
          maximum: 5,
        },
      ]
    : [{
        kind: "user-signin-ip",
        fingerprint: fingerprint(secret, "student-auth-ip", requestIp(request)),
        maximum: 120,
      }];
  await consumeRateLimits({
    limits,
    firestore,
    nowMs,
    collection: AUTH_RATE_LIMITS_COLLECTION,
  });

  const result = { internalAlias: alias, aliasVersion: ALIAS_VERSION };
  if (mode === "sign_up") {
    await assertPhoneAvailableForSignup({
      auth: auth ?? getAuth(),
      firestore,
      phone,
      expectedAlias: alias,
      reservationSecretValue,
    });
    Object.assign(result, await createSignupAttempt({
      phone,
      alias,
      secret,
      firestore,
      nowMs,
    }));
  }
  logger.info("user_phone_auth_prepared", {
    mode,
    appCheckPresent: request.app != null,
  });
  return result;
}

function buildSignupCredentialContext({ data, authUser, secretValue, projectId }) {
  const payload = data && typeof data === "object" ? data : {};
  const phone = normalizeNigeriaPhoneNumber(payload.phone);
  const signupAttemptId = asNonEmptyString(payload.signupAttemptId);
  const signupAttemptToken = asNonEmptyString(payload.signupAttemptToken);
  if (signupAttemptId == null || signupAttemptToken == null) {
    throw new HttpsError(
      "failed-precondition",
      "Update DigiCamp to create a User account.",
      { reason: "USER_APP_UPDATE_REQUIRED", minimumBuildNumber: MINIMUM_USER_BUILD_NUMBER },
    );
  }
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveUserAlias({ phone, secret, projectId });
  if (!isSmsVerifiedPasswordAliasUser(authUser, alias, phone)) {
    throw new HttpsError(
      "permission-denied",
      "The User phone number must be verified before registration can finish.",
      { reason: "USER_PHONE_VERIFICATION_REQUIRED" },
    );
  }
  return {
    phone,
    alias,
    aliasVersion: ALIAS_VERSION,
    phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
    aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
    signupAttemptId,
    signupAttemptTokenHash: hashAttemptToken(signupAttemptToken),
  };
}

function assertValidSignupAttempt({ snapshot, credential, uid, nowMs }) {
  if (!snapshot?.exists) {
    throw new HttpsError("failed-precondition", "User signup session has expired. Start again.");
  }
  const attempt = snapshot.data() ?? {};
  const expiresAtMs = attempt.expiresAt?.toMillis?.() ?? 0;
  if (
    attempt.schemaVersion !== 1 ||
    attempt.mode !== "sign_up" ||
    attempt.state !== "prepared" ||
    expiresAtMs <= nowMs ||
    (attempt.ownerUid != null && attempt.ownerUid !== uid) ||
    attempt.aliasVersion !== credential.aliasVersion ||
    !safeEqual(attempt.phoneFingerprint, credential.phoneFingerprint) ||
    !safeEqual(attempt.aliasFingerprint, credential.aliasFingerprint) ||
    !safeEqual(attempt.tokenHash, credential.signupAttemptTokenHash)
  ) {
    throw new HttpsError("failed-precondition", "User signup session has expired. Start again.");
  }
  return attempt;
}

async function provisionUserRegistration({
  uid,
  name,
  credential,
  reservationSecretValue,
  firestore = getFirestore(),
  nowMs = Date.now(),
}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const walletProvisioningRef = firestore.collection("wallet_provisioning").doc(uid);
  const operationRef = firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(uid);
  const identityRef = firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(uid);
  const cancellationRef = firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid);
  const attemptRef = credential.signupAttemptId == null
    ? null
    : firestore.collection(SIGNUP_ATTEMPTS_COLLECTION).doc(credential.signupAttemptId);
  const phoneReservationId = accountPhoneReservationId(
    credential.phone,
    reservationSecretValue,
  );
  const reservationRef = firestore
    .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
    .doc(phoneReservationId);

  return firestore.runTransaction(async (transaction) => {
    const [
      userSnapshot,
      walletSnapshot,
      walletProvisioningSnapshot,
      operationSnapshot,
      identitySnapshot,
      cancellationSnapshot,
      attemptSnapshot,
      reservationSnapshot,
    ] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
      transaction.get(walletProvisioningRef),
      transaction.get(operationRef),
      transaction.get(identityRef),
      transaction.get(cancellationRef),
      attemptRef == null
        ? Promise.resolve({ exists: false, data: () => undefined })
        : transaction.get(attemptRef),
      transaction.get(reservationRef),
    ]);
    const operation = operationSnapshot.data() ?? {};
    if (operation.status === "deleted") {
      throw new HttpsError("failed-precondition", "This User account was deleted.");
    }
    if (cancellationSnapshot.exists) {
      throw new HttpsError("failed-precondition", "This User signup was cancelled.");
    }
    assertAccountPhoneReservationAvailable(reservationSnapshot, uid);
    if (reservationSnapshot.exists) {
      assertOwnedActivePhoneReservation({
        snapshot: reservationSnapshot,
        uid,
      });
    }

    if (!operationSnapshot.exists) {
      assertValidSignupAttempt({
        snapshot: attemptSnapshot,
        credential,
        uid,
        nowMs,
      });
      if (
        identitySnapshot.exists ||
        userSnapshot.exists ||
        walletSnapshot.exists ||
        walletProvisioningSnapshot.exists
      ) {
        throw new HttpsError(
          "failed-precondition",
          "This account already has incompatible User resources.",
        );
      }
    } else {
      if (
        operation.schemaVersion !== 1 ||
        operation.uid !== uid ||
        !RETRYABLE_REGISTRATION_STATUSES.has(operation.status) ||
        operation.source !== "phone_password_sms_verified_mobile" ||
        operation.alias !== credential.alias ||
        operation.phoneReservationId !== phoneReservationId ||
        operation.phone !== credential.phone ||
        operation.name !== name
      ) {
        throw new HttpsError(
          "failed-precondition",
          "User registration details cannot change while setup is being completed.",
        );
      }
      assertValidRegistrationIdentity({
        snapshot: identitySnapshot,
        uid,
        phone: credential.phone,
        alias: credential.alias,
        phoneReservationId,
      });
      assertOwnedActivePhoneReservation({
        snapshot: reservationSnapshot,
        uid,
      });
      const existingProfile = userSnapshot.data() ?? {};
      if (
        !userSnapshot.exists ||
        existingProfile.deleted === true ||
        existingProfile.role !== "student" ||
        existingProfile.phone !== credential.phone ||
        existingProfile.name !== name
      ) {
        throw new HttpsError(
          "failed-precondition",
          "User registration profile is missing or invalid.",
        );
      }
      if (
        !walletSnapshot.exists ||
        !walletProvisioningSnapshot.exists ||
        walletProvisioningSnapshot.data()?.userId !== uid
      ) {
        throw new HttpsError(
          "failed-precondition",
          "User wallet provisioning state is missing or invalid.",
        );
      }
      assertValidExistingStudentWallet({ uid, data: walletSnapshot.data() });
    }

    const now = FieldValue.serverTimestamp();
    const profile = {
      appRole: "student",
      name,
      phone: credential.phone,
      plateNumber: null,
    };
    const profileUpdate = buildUserProfileUpdate({
      existing: userSnapshot.data() ?? {},
      profile,
      serverTimestamp: now,
    });
    if (userSnapshot.data()?.deleted === true) {
      throw new HttpsError("failed-precondition", "This account was deleted.");
    }

    if (!operationSnapshot.exists) {
      transaction.create(walletProvisioningRef, {
        userId: uid,
        createdAt: now,
      });
      transaction.create(walletRef, buildStudentWalletDocument({ uid, timestamp: now }));
    }

    transaction.set(userRef, {
      ...profileUpdate,
      claimsSync: {
        state: CLAIMS_SYNC_STATES.pending,
        errorMessage: null,
        updatedAt: now,
      },
    }, { merge: true });
    transaction.set(reservationRef, {
      schemaVersion: 1,
      ownerUid: uid,
      role: "student",
      active: true,
      createdAt: reservationSnapshot.data()?.createdAt ?? now,
      updatedAt: now,
    }, { merge: false });

    if (!operationSnapshot.exists) {
      transaction.create(identityRef, {
        schemaVersion: 2,
        uid,
        identityType: "phone",
        primaryPhoneE164: credential.phone,
        phoneReservationId,
        verification: {
          status: "verified",
          verifiedAt: now,
          method: "firebase_phone_auth",
        },
        credential: {
          strategy: "firebase_password_alias_with_linked_phone",
          alias: credential.alias,
          aliasVersion: credential.aliasVersion,
        },
        createdAt: now,
        updatedAt: now,
      });
      transaction.update(attemptRef, {
        state: "consumed",
        ownerUid: uid,
        consumedAt: now,
        updatedAt: now,
      });
    }
    transaction.set(operationRef, {
      schemaVersion: 1,
      uid,
      status: operation.status === "active" ? "active" : "claims_pending",
      source: "phone_password_sms_verified_mobile",
      alias: credential.alias,
      name,
      phone: credential.phone,
      phoneReservationId,
      createdAt: operation.createdAt ?? now,
      updatedAt: now,
      completedAt: operation.completedAt ?? null,
      lastFailureCode: null,
      lastFailureStage: null,
    }, { merge: false });

    return {
      idempotent: operation.status === "active",
      walletProvisioningResult: walletSnapshot.exists ? "existing" : "created",
      phoneReservationId,
    };
  });
}

async function finalizeUserRegistration({
  uid,
  firestore = getFirestore(),
  requireOperation = true,
}) {
  const userRef = firestore.collection("users").doc(uid);
  const walletRef = firestore.collection(WALLET_COLLECTION).doc(uid);
  const walletProvisioningRef = firestore.collection("wallet_provisioning").doc(uid);
  const operationRef = firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(uid);
  const identityRef = firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(uid);
  return firestore.runTransaction(async (transaction) => {
    const [
      userSnapshot,
      walletSnapshot,
      walletProvisioningSnapshot,
      operationSnapshot,
      identitySnapshot,
    ] = await Promise.all([
      transaction.get(userRef),
      transaction.get(walletRef),
      transaction.get(walletProvisioningRef),
      transaction.get(operationRef),
      transaction.get(identityRef),
    ]);
    if (!operationSnapshot.exists) {
      if (requireOperation) {
        throw new HttpsError("failed-precondition", "User registration operation is missing.");
      }
      return false;
    }
    const operation = operationSnapshot.data() ?? {};
    if (operation.status === "deleted") {
      return false;
    }
    if (
      operation.schemaVersion !== 1 ||
      operation.uid !== uid ||
      !RETRYABLE_REGISTRATION_STATUSES.has(operation.status) ||
      operation.source !== "phone_password_sms_verified_mobile" ||
      asNonEmptyString(operation.alias) == null ||
      asNonEmptyString(operation.phone) == null ||
      asNonEmptyString(operation.name) == null ||
      !/^[A-Za-z0-9_-]{43}$/.test(operation.phoneReservationId ?? "")
    ) {
      throw new HttpsError("failed-precondition", "User registration operation is invalid.");
    }
    const reservationRef = firestore
      .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
      .doc(operation.phoneReservationId);
    const reservationSnapshot = await transaction.get(reservationRef);
    assertValidRegistrationIdentity({
      snapshot: identitySnapshot,
      uid,
      phone: operation.phone,
      alias: operation.alias,
      phoneReservationId: operation.phoneReservationId,
    });
    assertOwnedActivePhoneReservation({
      snapshot: reservationSnapshot,
      uid,
    });
    const user = userSnapshot.data() ?? {};
    if (
      !userSnapshot.exists ||
      normalizeUserProfileForClaims(uid, user).appRole !== "student" ||
      user.phone !== operation.phone ||
      user.name !== operation.name
    ) {
      throw new HttpsError("failed-precondition", "User profile is missing or invalid.");
    }
    if (!walletSnapshot.exists) {
      throw new HttpsError("failed-precondition", "User wallet is missing.");
    }
    assertValidExistingStudentWallet({ uid, data: walletSnapshot.data() });
    if (
      !walletProvisioningSnapshot.exists ||
      walletProvisioningSnapshot.data()?.userId !== uid
    ) {
      throw new HttpsError(
        "failed-precondition",
        "User wallet provisioning state is missing or invalid.",
      );
    }
    const now = FieldValue.serverTimestamp();
    transaction.set(operationRef, {
      status: "active",
      completedAt: operation.completedAt ?? now,
      updatedAt: now,
      lastFailureCode: null,
      lastFailureStage: null,
    }, { merge: true });
    return true;
  });
}

async function recordRegistrationFailure({ uid, stage, error, firestore }) {
  const ref = firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(uid);
  try {
    const snapshot = await ref.get();
    if (!snapshot.exists || snapshot.data()?.status === "deleted") return;
    await ref.set({
      status: "failed",
      lastFailureCode: asNonEmptyString(error?.code)?.slice(0, 80) ?? "internal",
      lastFailureStage: stage,
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    await persistClaimsSyncState({
      uid,
      state: CLAIMS_SYNC_STATES.failed,
      errorMessage: "User role synchronization failed.",
      firestore,
    });
  } catch (recordError) {
    logger.error("user_registration_failure_record_failed", {
      uid,
      code: asNonEmptyString(recordError?.code) ?? "internal",
    });
  }
}

async function completeUserPhoneRegistrationCore({
  uid,
  data,
  aliasSecretValue,
  reservationSecretValue,
  auth = getAuth(),
  firestore = getFirestore(),
  now = Date.now,
  projectId = projectIdFromEnvironment(),
}) {
  const name = normalizeName(data?.name);
  const authUser = await auth.getUser(uid);
  if (authUser.disabled) {
    throw new HttpsError("permission-denied", "This account is disabled.");
  }
  const existingOperation = await firestore
    .collection(REGISTRATION_OPERATIONS_COLLECTION)
    .doc(uid)
    .get();
  assertCompatibleRegistrationClaims({
    authUser,
    operationExists: existingOperation.exists,
  });
  let credential;
  if (existingOperation.exists) {
    const phone = normalizeNigeriaPhoneNumber(data?.phone);
    const secret = decodeHmacSecret(aliasSecretValue);
    const alias = deriveUserAlias({ phone, secret, projectId });
    if (!isSmsVerifiedPasswordAliasUser(authUser, alias, phone)) {
      throw new HttpsError(
        "permission-denied",
        "The User phone number must be verified before registration can finish.",
        { reason: "USER_PHONE_VERIFICATION_REQUIRED" },
      );
    }
    credential = {
      phone,
      alias,
      aliasVersion: ALIAS_VERSION,
      phoneFingerprint: fingerprint(secret, "student-phone-fingerprint", phone),
      aliasFingerprint: fingerprint(secret, "student-alias-fingerprint", alias),
      signupAttemptId: null,
      signupAttemptTokenHash: null,
    };
  } else {
    credential = buildSignupCredentialContext({
      data,
      authUser,
      secretValue: aliasSecretValue,
      projectId,
    });
  }
  const provisioning = await provisionUserRegistration({
    uid,
    name,
    credential,
    reservationSecretValue,
    firestore,
    nowMs: now(),
  });
  let stage = "claims";
  try {
    const claims = await syncClaimsForExistingProfile({ uid, auth, firestore });
    stage = "finalize";
    await finalizeUserRegistration({ uid, firestore });
    logger.info("user_phone_registration_completed", {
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
    logger.error("user_phone_registration_completion_failed", {
      uid,
      stage,
      code: asNonEmptyString(error?.code)?.slice(0, 80) ?? "internal",
    });
    throw new HttpsError(
      "internal",
      "Your User profile was saved, but activation could not finish. Please try again.",
    );
  }
}

async function resumeUserPhoneSignupCore({
  uid,
  phone,
  secretValue,
  auth = getAuth(),
  firestore = getFirestore(),
  now = Date.now,
  projectId = projectIdFromEnvironment(),
}) {
  const normalizedPhone = normalizeNigeriaPhoneNumber(phone);
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveUserAlias({ phone: normalizedPhone, secret, projectId });
  const user = await auth.getUser(uid);
  if (!isPasswordAliasUser(user, alias)) {
    throw new HttpsError("permission-denied", "Unable to resume User account setup.");
  }
  const [profile, operation, cancellation] = await Promise.all([
    firestore.collection("users").doc(uid).get(),
    firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(uid).get(),
    firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid).get(),
  ]);
  if (cancellation.exists) {
    throw new HttpsError("failed-precondition", "This User signup was cancelled.");
  }
  if (operation.exists) {
    if (operation.data()?.status === "active") {
      await finalizeUserRegistration({ uid, firestore });
    }
    return {
      alreadyProvisioned: operation.data()?.status === "active",
      registrationRetryRequired: operation.data()?.status !== "active",
      aliasVersion: ALIAS_VERSION,
    };
  }
  if (profile.exists) {
    throw new HttpsError(
      "failed-precondition",
      "User setup is inconsistent. Contact support before retrying.",
    );
  }
  const nowMs = now();
  await consumeRateLimits({
    limits: [{
      kind: "user-resume-uid",
      fingerprint: fingerprint(secret, "student-signup-resume", uid),
      maximum: 20,
    }],
    firestore,
    nowMs,
    collection: AUTH_RATE_LIMITS_COLLECTION,
  });
  return {
    alreadyProvisioned: false,
    aliasVersion: ALIAS_VERSION,
    ...(await createSignupAttempt({
      phone: normalizedPhone,
      alias,
      secret,
      firestore,
      nowMs,
      ownerUid: uid,
    })),
  };
}

function passwordRecoveryUnavailable() {
  return new HttpsError(
    "failed-precondition",
    "SMS password recovery is unavailable for this account.",
    { reason: "USER_PHONE_RECOVERY_UNAVAILABLE" },
  );
}

async function prepareUserPasswordRecoveryCore({
  data,
  request,
  secretValue,
  auth = getAuth(),
  firestore = getFirestore(),
  now = Date.now,
  projectId = projectIdFromEnvironment(),
}) {
  const phone = normalizeNigeriaPhoneNumber(data?.phone);
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveUserAlias({ phone, secret, projectId });
  await consumeRateLimits({
    limits: [
      {
        kind: "user-recovery-ip",
        fingerprint: fingerprint(secret, "student-auth-ip", requestIp(request)),
        maximum: 20,
      },
      {
        kind: "user-recovery-phone",
        fingerprint: fingerprint(secret, "student-phone-recovery", phone),
        maximum: 5,
      },
    ],
    firestore,
    nowMs: now(),
    collection: AUTH_RATE_LIMITS_COLLECTION,
  });

  let user;
  try {
    user = await auth.getUserByEmail(alias);
  } catch (error) {
    if (error?.code === "auth/user-not-found") throw passwordRecoveryUnavailable();
    throw error;
  }
  if (!isSmsVerifiedPasswordAliasUser(user, alias, phone)) {
    throw passwordRecoveryUnavailable();
  }
  const [identitySnapshot, profileSnapshot, operationSnapshot] = await Promise.all([
    firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(user.uid).get(),
    firestore.collection("users").doc(user.uid).get(),
    firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(user.uid).get(),
  ]);
  const identity = identitySnapshot.data() ?? {};
  const profile = profileSnapshot.data() ?? {};
  const operation = operationSnapshot.data() ?? {};
  const phoneReservationId = asNonEmptyString(identity.phoneReservationId);
  const reservationSnapshot = phoneReservationId == null
    ? null
    : await firestore
        .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
        .doc(phoneReservationId)
        .get();
  const reservation = reservationSnapshot?.data() ?? {};
  if (
    !identitySnapshot.exists ||
    identity.schemaVersion !== 2 ||
    identity.uid !== user.uid ||
    identity.identityType !== "phone" ||
    identity.primaryPhoneE164 !== phone ||
    identity.verification?.status !== "verified" ||
    identity.verification?.method !== "firebase_phone_auth" ||
    identity.verification?.verifiedAt == null ||
    identity.credential?.strategy !== "firebase_password_alias_with_linked_phone" ||
    identity.credential?.aliasVersion !== ALIAS_VERSION ||
    `${identity.credential?.alias ?? ""}`.toLowerCase() !== alias.toLowerCase() ||
    !profileSnapshot.exists ||
    profile.role !== "student" ||
    profile.phone !== phone ||
    profile.deleted === true ||
    !operationSnapshot.exists ||
    operation.schemaVersion !== 1 ||
    operation.uid !== user.uid ||
    operation.status !== "active" ||
    operation.source !== "phone_password_sms_verified_mobile" ||
    operation.alias !== alias ||
    operation.phone !== phone ||
    operation.phoneReservationId !== phoneReservationId ||
    reservationSnapshot?.exists !== true ||
    reservation.schemaVersion !== 1 ||
    reservation.ownerUid !== user.uid ||
    reservation.role !== "student" ||
    reservation.active !== true
  ) {
    throw passwordRecoveryUnavailable();
  }
  logger.info("user_password_recovery_prepared", {
    appCheckPresent: request.app != null,
  });
  return { eligible: true };
}

async function hasQueryResult(query) {
  const snapshot = await query.limit(1).get();
  return !snapshot.empty;
}

async function cancelUnprovisionedUserSignupCore({
  uid,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  const user = await auth.getUser(uid);
  const alias = asNonEmptyString(user.email)?.toLowerCase();
  if (
    alias == null ||
    !/^student-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/.test(alias) ||
    !isPasswordAliasUser(user, alias)
  ) {
    throw new HttpsError("permission-denied", "This account is not an unprovisioned User signup.");
  }
  if (Object.keys(user.customClaims ?? {}).length > 0) {
    throw new HttpsError(
      "failed-precondition",
      "User setup has already created account claims. Use normal account deletion.",
    );
  }
  const directRefs = [
    firestore.collection("users").doc(uid),
    firestore.collection("wallets").doc(uid),
    firestore.collection("wallet_provisioning").doc(uid),
    firestore.collection(REGISTRATION_OPERATIONS_COLLECTION).doc(uid),
    firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(uid),
    firestore.collection("wallet_security").doc(uid),
    firestore.collection("account_deletion_requests").doc(uid),
    firestore.collection("permanent_funding_accounts").doc(uid),
    firestore.collection("permanent_funding_remainders").doc(uid),
  ];
  await firestore.runTransaction(async (transaction) => {
    const cancellationRef = firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid);
    const snapshots = await Promise.all([
      ...directRefs.map((ref) => transaction.get(ref)),
      transaction.get(cancellationRef),
    ]);
    if (snapshots.slice(0, directRefs.length).some((snapshot) => snapshot.exists)) {
      throw new HttpsError(
        "failed-precondition",
        "User setup has already created account resources. Use normal account deletion.",
      );
    }
    transaction.set(cancellationRef, {
      uid,
      state: "deletion_pending",
      createdAt: snapshots.at(-1).data()?.createdAt ?? FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: false });
  });

  const checks = [
    ["wallet_ledger", "userId"],
    ["wallet_transactions", "userId"],
    ["wallet_transactions", "fromUserId"],
    ["wallet_transactions", "toUserId"],
    ["wallet_transactions", "activityOwnerId"],
    ["wallet_payment_attempts", "studentId"],
    ["account_phone_reservations", "ownerUid"],
    ["funding_intents", "userId"],
    ["funding_notification_outbox", "userId"],
    ["funding_review_audit", "userId"],
    ["permanent_funding_deposits", "uid"],
    ["permanent_funding_audit", "uid"],
  ];
  const hasResources = (await Promise.all(checks.map(([collection, field]) =>
    hasQueryResult(firestore.collection(collection).where(field, "==", uid)),
  ))).some(Boolean);
  if (hasResources) {
    await firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid).set({
      state: "blocked_financial_resources",
      updatedAt: FieldValue.serverTimestamp(),
    }, { merge: true });
    throw new HttpsError(
      "failed-precondition",
      "User setup has account resources. Use normal account deletion.",
    );
  }
  await auth.deleteUser(uid);
  await firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid).set({
    state: "deleted",
    deletedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  logger.info("unprovisioned_user_signup_cancelled", { uid });
  return { ok: true };
}

async function handlePrepareUserPhoneAuth(request) {
  return prepareUserPhoneAuthCore({
    data: request.data,
    request,
    secretValue: USER_PHONE_ALIAS_HMAC_KEY.value(),
    reservationSecretValue: ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value(),
  });
}

async function handleResumeUserPhoneSignup(request) {
  return resumeUserPhoneSignupCore({
    uid: requireUserPhoneSignupSession(request),
    phone: request.data?.phone,
    secretValue: USER_PHONE_ALIAS_HMAC_KEY.value(),
  });
}

async function handleCompleteUserPhoneRegistration(request) {
  const uid = requireUserPhoneSignupSession(request);
  return completeUserPhoneRegistrationCore({
    uid,
    data: request.data,
    aliasSecretValue: USER_PHONE_ALIAS_HMAC_KEY.value(),
    reservationSecretValue: ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value(),
  });
}

async function handlePrepareUserPasswordRecovery(request) {
  return prepareUserPasswordRecoveryCore({
    data: request.data,
    request,
    secretValue: USER_PHONE_ALIAS_HMAC_KEY.value(),
  });
}

async function handleCancelUnprovisionedUserSignup(request) {
  return cancelUnprovisionedUserSignupCore({
    uid: requireUserPhoneSignupSession(request),
  });
}

const aliasOptions = {
  secrets: [USER_PHONE_ALIAS_HMAC_KEY],
  maxInstances: 20,
  enforceAppCheck: false,
};

const prepareUserPhoneAuth = onCall({
  ...aliasOptions,
  secrets: [USER_PHONE_ALIAS_HMAC_KEY, ACCOUNT_PHONE_RESERVATION_HMAC_KEY],
}, handlePrepareUserPhoneAuth);
const resumeUserPhoneSignup = onCall(aliasOptions, handleResumeUserPhoneSignup);
const prepareUserPasswordRecovery = onCall(
  aliasOptions,
  handlePrepareUserPasswordRecovery,
);
const completeUserPhoneRegistration = onCall(
  {
    secrets: [
      USER_PHONE_ALIAS_HMAC_KEY,
      ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
      defineSecret("WALLET_INTEGRITY_KEYRING"),
    ],
    maxInstances: 20,
    enforceAppCheck: false,
  },
  handleCompleteUserPhoneRegistration,
);
const cancelUnprovisionedUserSignup = onCall(
  { maxInstances: 20, enforceAppCheck: false },
  handleCancelUnprovisionedUserSignup,
);

module.exports = {
  ALIAS_VERSION,
  AUTH_CANCELLATIONS_COLLECTION,
  AUTH_IDENTITIES_COLLECTION,
  AUTH_RATE_LIMITS_COLLECTION,
  MINIMUM_USER_BUILD_NUMBER,
  REGISTRATION_OPERATIONS_COLLECTION,
  SIGNUP_ATTEMPTS_COLLECTION,
  USER_PHONE_ALIAS_HMAC_KEY,
  assertValidSignupAttempt,
  buildSignupCredentialContext,
  cancelUnprovisionedUserSignup,
  cancelUnprovisionedUserSignupCore,
  completeUserPhoneRegistration,
  completeUserPhoneRegistrationCore,
  deriveUserAlias,
  finalizeUserRegistration,
  prepareUserPasswordRecovery,
  prepareUserPasswordRecoveryCore,
  prepareUserPhoneAuth,
  prepareUserPhoneAuthCore,
  provisionUserRegistration,
  resumeUserPhoneSignup,
  resumeUserPhoneSignupCore,
};
