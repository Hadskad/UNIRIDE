const {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} = require("crypto");

const { getAuth } = require("firebase-admin/auth");
const {
  FieldValue,
  Timestamp,
  getFirestore,
} = require("firebase-admin/firestore");
const { defineSecret } = require("firebase-functions/params");
const { HttpsError, onCall } = require("firebase-functions/v2/https");
const logger = require("firebase-functions/logger");
const { requireDriverPhoneSignupSession } = require("./authSession");
const {
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  assertPhoneAvailableForSignup,
} = require("./accountPhoneReservations");

const DRIVER_PHONE_ALIAS_HMAC_KEY = defineSecret("DRIVER_PHONE_ALIAS_HMAC_KEY");

const AUTH_IDENTITIES_COLLECTION = "driver_auth_identities";
const SIGNUP_ATTEMPTS_COLLECTION = "driver_auth_signup_attempts";
const AUTH_RATE_LIMITS_COLLECTION = "driver_auth_rate_limits";
const AUTH_CANCELLATIONS_COLLECTION = "driver_auth_cancellations";
const ALIAS_VERSION = 1;
const MINIMUM_DRIVER_BUILD_NUMBER = 126;
const SIGNUP_ATTEMPT_TTL_MS = 15 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const NIGERIA_PHONE_PATTERN = /^\+234[789]\d{9}$/;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeNigeriaPhoneNumber(value) {
  const compact = asNonEmptyString(value)?.replace(/[\s\-().]/g, "") ?? "";
  let normalized = compact;
  if (/^0[789]\d{9}$/.test(compact)) normalized = `+234${compact.slice(1)}`;
  else if (/^234[789]\d{9}$/.test(compact)) normalized = `+${compact}`;
  if (!NIGERIA_PHONE_PATTERN.test(normalized)) {
    throw new HttpsError("invalid-argument", "Enter a valid Nigerian phone number.");
  }
  return normalized;
}

function decodeHmacSecret(value) {
  const encoded = asNonEmptyString(value);
  if (encoded == null) throw new Error("DRIVER_PHONE_ALIAS_HMAC_KEY is not configured.");
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
  ) {
    throw new Error("DRIVER_PHONE_ALIAS_HMAC_KEY must use standard base64 encoding.");
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.length < 32) {
    throw new Error("DRIVER_PHONE_ALIAS_HMAC_KEY must be base64-encoded and at least 32 bytes.");
  }
  return decoded;
}

function hmacDigest(secret, purpose, value) {
  return createHmac("sha256", secret)
    .update(`uniride:${purpose}:v1\0${value}`, "utf8")
    .digest("base64url");
}

function projectIdFromEnvironment(env = process.env) {
  const explicit = asNonEmptyString(env.GCLOUD_PROJECT) ?? asNonEmptyString(env.GCP_PROJECT);
  if (explicit != null) return explicit.toLowerCase();
  const firebaseConfig = asNonEmptyString(env.FIREBASE_CONFIG);
  if (firebaseConfig != null) {
    try {
      const projectId = asNonEmptyString(JSON.parse(firebaseConfig).projectId);
      if (projectId != null) return projectId.toLowerCase();
    } catch (_) {
      // Fall through to the deployment-safe error below.
    }
  }
  throw new Error("Firebase project ID is not available.");
}

function deriveDriverAlias({ phone, secret, projectId }) {
  const normalizedPhone = normalizeNigeriaPhoneNumber(phone);
  const normalizedProjectId = asNonEmptyString(projectId)?.toLowerCase();
  if (normalizedProjectId == null || !/^[a-z0-9-]+$/.test(normalizedProjectId)) {
    throw new TypeError("A valid Firebase project ID is required.");
  }
  const digest = hmacDigest(secret, "driver-phone-alias", normalizedPhone);
  return `driver-v${ALIAS_VERSION}-${digest}@${normalizedProjectId}.firebaseapp.com`;
}

function fingerprint(secret, purpose, value) {
  return hmacDigest(secret, purpose, value);
}

function hashAttemptToken(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""), "utf8");
  const b = Buffer.from(String(right ?? ""), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function phoneSignupEnabled() {
  return process.env.DRIVER_PHONE_SIGNUP_ENABLED === "true";
}

function parsePrepareInput(data) {
  const payload = data && typeof data === "object" ? data : {};
  const mode = asNonEmptyString(payload.mode)?.toLowerCase();
  if (mode !== "sign_in" && mode !== "sign_up") {
    throw new HttpsError("invalid-argument", "A valid authentication mode is required.");
  }
  const phone = normalizeNigeriaPhoneNumber(payload.phone);
  const buildNumber = Number(payload.appBuildNumber);
  if (mode === "sign_up" && (!Number.isSafeInteger(buildNumber) || buildNumber < MINIMUM_DRIVER_BUILD_NUMBER)) {
    throw new HttpsError(
      "failed-precondition",
      "Update the app to create a Driver account.",
      { reason: "DRIVER_APP_UPDATE_REQUIRED", minimumVersion: "1.0.7+126" },
    );
  }
  return { mode, phone };
}

function requestIp(request) {
  const direct = asNonEmptyString(request.rawRequest?.ip);
  if (direct != null) return direct;
  const forwarded = asNonEmptyString(request.rawRequest?.headers?.["x-forwarded-for"]);
  return forwarded?.split(",")[0]?.trim() || "unknown";
}

async function consumeRateLimits({
  limits,
  firestore,
  nowMs,
  collection = AUTH_RATE_LIMITS_COLLECTION,
}) {
  const bucket = Math.floor(nowMs / RATE_LIMIT_WINDOW_MS);
  const expiresAt = Timestamp.fromMillis((bucket + 2) * RATE_LIMIT_WINDOW_MS);
  const entries = limits.map((limit) => ({
    ...limit,
    ref: firestore.collection(collection).doc(
      `${limit.kind}:${limit.fingerprint}:${bucket}`,
    ),
  }));

  await firestore.runTransaction(async (transaction) => {
    const snapshots = await Promise.all(entries.map((entry) => transaction.get(entry.ref)));
    const rejected = entries.some((entry, index) => {
      const count = Number(snapshots[index].data()?.count ?? 0);
      return Number.isFinite(count) && count >= entry.maximum;
    });
    if (rejected) {
      throw new HttpsError(
        "resource-exhausted",
        "Too many requests. Wait a while and try again.",
      );
    }

    entries.forEach((entry, index) => {
      const snapshot = snapshots[index];
      const current = Number(snapshot.data()?.count ?? 0);
      transaction.set(entry.ref, {
        kind: entry.kind,
        count: (Number.isFinite(current) ? current : 0) + 1,
        bucket,
        expiresAt,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: snapshot.data()?.createdAt ?? FieldValue.serverTimestamp(),
      }, { merge: false });
    });
  });
}

async function createSignupAttempt({ phone, alias, secret, firestore, nowMs, ownerUid = null }) {
  const signupAttemptId = randomUUID();
  const signupAttemptToken = randomBytes(32).toString("base64url");
  await firestore.collection(SIGNUP_ATTEMPTS_COLLECTION).doc(signupAttemptId).create({
    schemaVersion: 1,
    mode: "sign_up",
    state: "prepared",
    phoneFingerprint: fingerprint(secret, "driver-phone-fingerprint", phone),
    aliasFingerprint: fingerprint(secret, "driver-alias-fingerprint", alias),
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

async function prepareDriverPhoneAuthCore({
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
  if (mode === "sign_up" && !phoneSignupEnabled()) {
    throw new HttpsError(
      "unavailable",
      "Driver registration is temporarily unavailable. Please try again later.",
      { reason: "DRIVER_PHONE_SIGNUP_DISABLED" },
    );
  }
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveDriverAlias({ phone, secret, projectId });
  const nowMs = now();
  const ipFingerprint = fingerprint(secret, "driver-auth-ip", requestIp(request));
  const phoneFingerprint = fingerprint(secret, "driver-phone-fingerprint", phone);
  const limits = mode === "sign_up"
    ? [
        { kind: "signup-ip", fingerprint: ipFingerprint, maximum: 20 },
        { kind: "signup-phone", fingerprint: phoneFingerprint, maximum: 5 },
      ]
    : [{ kind: "signin-ip", fingerprint: ipFingerprint, maximum: 120 }];
  try {
    await consumeRateLimits({ limits, firestore, nowMs });
  } catch (error) {
    if (error instanceof HttpsError && error.code === "resource-exhausted") {
      logger.warn("driver_phone_auth_rate_limited", {
        mode,
        appCheckPresent: request.app != null,
      });
    }
    throw error;
  }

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
  logger.info("driver_phone_auth_prepared", {
    mode,
    appCheckPresent: request.app != null,
  });
  return result;
}

async function handlePrepareDriverPhoneAuth(request) {
  return prepareDriverPhoneAuthCore({
    data: request.data,
    request,
    secretValue: DRIVER_PHONE_ALIAS_HMAC_KEY.value(),
    reservationSecretValue: ACCOUNT_PHONE_RESERVATION_HMAC_KEY.value(),
  });
}

function isPasswordAliasUser(user, alias) {
  const userEmail = asNonEmptyString(user?.email)?.toLowerCase();
  const expected = asNonEmptyString(alias)?.toLowerCase();
  const hasPasswordProvider = Array.isArray(user?.providerData) &&
    user.providerData.some((provider) => provider?.providerId === "password");
  return userEmail != null && userEmail === expected && hasPasswordProvider && user?.disabled !== true;
}

function isSmsVerifiedPasswordAliasUser(user, alias, phone) {
  const normalizedPhone = normalizeNigeriaPhoneNumber(phone);
  return isPasswordAliasUser(user, alias) &&
    user?.phoneNumber === normalizedPhone &&
    Array.isArray(user?.providerData) &&
    user.providerData.some((provider) =>
      provider?.providerId === "phone" && provider?.uid === normalizedPhone,
    );
}

function buildSignupCredentialContext({ data, authUser, secretValue, projectId }) {
  const payload = data && typeof data === "object" ? data : {};
  const phone = normalizeNigeriaPhoneNumber(payload.phone);
  const signupAttemptId = asNonEmptyString(payload.signupAttemptId);
  const signupAttemptToken = asNonEmptyString(payload.signupAttemptToken);
  if (signupAttemptId == null || signupAttemptToken == null) {
    throw new HttpsError(
      "failed-precondition",
      "Update the app to create a Driver account.",
      { reason: "DRIVER_APP_UPDATE_REQUIRED", minimumVersion: "1.0.7+126" },
    );
  }
  const secret = decodeHmacSecret(secretValue);
  const alias = deriveDriverAlias({ phone, secret, projectId });
  if (!isSmsVerifiedPasswordAliasUser(authUser, alias, phone)) {
    throw new HttpsError(
      "permission-denied",
      "The Driver phone number must be verified before registration can finish.",
      { reason: "DRIVER_PHONE_VERIFICATION_REQUIRED" },
    );
  }
  return {
    phone,
    alias,
    aliasVersion: ALIAS_VERSION,
    phoneFingerprint: fingerprint(secret, "driver-phone-fingerprint", phone),
    aliasFingerprint: fingerprint(secret, "driver-alias-fingerprint", alias),
    signupAttemptId,
    signupAttemptTokenHash: hashAttemptToken(signupAttemptToken),
  };
}

function passwordRecoveryUnavailable() {
  return new HttpsError(
    "failed-precondition",
    "SMS password recovery is unavailable for this account.",
    { reason: "DRIVER_PHONE_RECOVERY_UNAVAILABLE" },
  );
}

async function prepareDriverPasswordRecoveryCore({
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
  const alias = deriveDriverAlias({ phone, secret, projectId });
  const nowMs = now();
  await consumeRateLimits({
    limits: [
      {
        kind: "recovery-ip",
        fingerprint: fingerprint(secret, "driver-auth-ip", requestIp(request)),
        maximum: 20,
      },
      {
        kind: "recovery-phone",
        fingerprint: fingerprint(secret, "driver-phone-recovery", phone),
        maximum: 5,
      },
    ],
    firestore,
    nowMs,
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
    firestore.collection("driver_registration_operations").doc(user.uid).get(),
  ]);
  const identity = identitySnapshot.data() ?? {};
  const profile = profileSnapshot.data() ?? {};
  const operation = operationSnapshot.data() ?? {};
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
    profile.role !== "rider" ||
    profile.phone !== phone ||
    profile.deleted === true ||
    !operationSnapshot.exists ||
    operation.status !== "active"
  ) {
    throw passwordRecoveryUnavailable();
  }

  logger.info("driver_password_recovery_prepared", {
    appCheckPresent: request.app != null,
  });
  return { eligible: true };
}

async function handlePrepareDriverPasswordRecovery(request) {
  return prepareDriverPasswordRecoveryCore({
    data: request.data,
    request,
    secretValue: DRIVER_PHONE_ALIAS_HMAC_KEY.value(),
  });
}

function assertValidSignupAttempt({ snapshot, credential, uid, nowMs }) {
  if (!snapshot?.exists) {
    throw new HttpsError("failed-precondition", "Driver signup session has expired. Start again.");
  }
  const attempt = snapshot.data() ?? {};
  const expiresAtMs = attempt.expiresAt?.toMillis?.() ?? 0;
  if (
    attempt.state !== "prepared" ||
    expiresAtMs <= nowMs ||
    (attempt.ownerUid != null && attempt.ownerUid !== uid) ||
    attempt.aliasVersion !== credential.aliasVersion ||
    !safeEqual(attempt.phoneFingerprint, credential.phoneFingerprint) ||
    !safeEqual(attempt.aliasFingerprint, credential.aliasFingerprint) ||
    !safeEqual(attempt.tokenHash, credential.signupAttemptTokenHash)
  ) {
    throw new HttpsError("failed-precondition", "Driver signup session has expired. Start again.");
  }
  return attempt;
}

async function resumeDriverPhoneSignupCore({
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
  const alias = deriveDriverAlias({ phone: normalizedPhone, secret, projectId });
  const user = await auth.getUser(uid);
  if (!isPasswordAliasUser(user, alias)) {
    throw new HttpsError("permission-denied", "Unable to resume Driver account setup.");
  }
  const [profile, operation, cancellation] = await Promise.all([
    firestore.collection("users").doc(uid).get(),
    firestore.collection("driver_registration_operations").doc(uid).get(),
    firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid).get(),
  ]);
  if (cancellation.exists) {
    throw new HttpsError("failed-precondition", "This Driver signup was cancelled.");
  }
  if (operation.exists) {
    return {
      alreadyProvisioned: operation.data()?.status === "active",
      registrationRetryRequired: operation.data()?.status !== "active",
      aliasVersion: ALIAS_VERSION,
    };
  }
  if (profile.exists) {
    throw new HttpsError(
      "failed-precondition",
      "Driver setup is inconsistent. Contact support before retrying.",
    );
  }
  const nowMs = now();
  await consumeRateLimits({
    limits: [{
      kind: "resume-uid",
      fingerprint: fingerprint(secret, "driver-signup-resume", uid),
      maximum: 20,
    }],
    firestore,
    nowMs,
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

async function handleResumeDriverPhoneSignup(request) {
  const uid = requireDriverPhoneSignupSession(request);
  return resumeDriverPhoneSignupCore({
    uid,
    phone: request.data?.phone,
    secretValue: DRIVER_PHONE_ALIAS_HMAC_KEY.value(),
  });
}

async function hasQueryResult(query) {
  const snapshot = await query.limit(1).get();
  return !snapshot.empty;
}

async function cancelUnprovisionedDriverSignupCore({
  uid,
  auth = getAuth(),
  firestore = getFirestore(),
}) {
  const user = await auth.getUser(uid);
  const alias = asNonEmptyString(user.email)?.toLowerCase();
  if (
    alias == null ||
    !/^driver-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/.test(alias) ||
    !isPasswordAliasUser(user, alias)
  ) {
    throw new HttpsError("permission-denied", "This account is not an unprovisioned Driver signup.");
  }

  const directRefs = [
    firestore.collection("users").doc(uid),
    firestore.collection("wallets").doc(uid),
    firestore.collection("driver_registration_operations").doc(uid),
    firestore.collection(AUTH_IDENTITIES_COLLECTION).doc(uid),
    firestore.collection("driver_payment_profiles").doc(uid),
    firestore.collection("wallet_security").doc(uid),
    firestore.collection("account_deletion_requests").doc(uid),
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
        "Driver setup has already created account resources. Use normal account deletion.",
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
    ["driver_identity_reservations", "ownerUid"],
    ["driver_bank_accounts", "userId"],
    ["withdrawals", "driverId"],
    ["withdrawal_attempts", "driverId"],
    ["wallet_ledger", "userId"],
    ["wallet_transactions", "userId"],
    ["wallet_transactions", "fromUserId"],
    ["wallet_transactions", "toUserId"],
    ["wallet_transactions", "activityOwnerId"],
    ["wallet_payment_attempts", "driverId"],
    ["wallet_payment_attempts", "studentId"],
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
      "Driver setup has account resources. Use normal account deletion.",
    );
  }

  await auth.deleteUser(uid);
  await firestore.collection(AUTH_CANCELLATIONS_COLLECTION).doc(uid).set({
    state: "deleted",
    deletedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  }, { merge: true });
  logger.info("unprovisioned_driver_signup_cancelled", { uid });
  return { ok: true };
}

async function handleCancelUnprovisionedDriverSignup(request) {
  const uid = requireDriverPhoneSignupSession(request);
  return cancelUnprovisionedDriverSignupCore({ uid });
}

const aliasOptions = {
  secrets: [DRIVER_PHONE_ALIAS_HMAC_KEY],
  maxInstances: 20,
  enforceAppCheck: false,
};

const prepareDriverPhoneAuth = onCall({
  ...aliasOptions,
  secrets: [DRIVER_PHONE_ALIAS_HMAC_KEY, ACCOUNT_PHONE_RESERVATION_HMAC_KEY],
}, handlePrepareDriverPhoneAuth);
const prepareDriverPasswordRecovery = onCall(
  aliasOptions,
  handlePrepareDriverPasswordRecovery,
);
const resumeDriverPhoneSignup = onCall(aliasOptions, handleResumeDriverPhoneSignup);
const cancelUnprovisionedDriverSignup = onCall(
  { maxInstances: 20, enforceAppCheck: false },
  handleCancelUnprovisionedDriverSignup,
);

module.exports = {
  ALIAS_VERSION,
  AUTH_CANCELLATIONS_COLLECTION,
  AUTH_IDENTITIES_COLLECTION,
  AUTH_RATE_LIMITS_COLLECTION,
  DRIVER_PHONE_ALIAS_HMAC_KEY,
  MINIMUM_DRIVER_BUILD_NUMBER,
  SIGNUP_ATTEMPTS_COLLECTION,
  assertValidSignupAttempt,
  buildSignupCredentialContext,
  cancelUnprovisionedDriverSignup,
  cancelUnprovisionedDriverSignupCore,
  consumeRateLimits,
  createSignupAttempt,
  decodeHmacSecret,
  deriveDriverAlias,
  fingerprint,
  handleCancelUnprovisionedDriverSignup,
  handlePrepareDriverPhoneAuth,
  handlePrepareDriverPasswordRecovery,
  handleResumeDriverPhoneSignup,
  hashAttemptToken,
  hmacDigest,
  isPasswordAliasUser,
  isSmsVerifiedPasswordAliasUser,
  isSmsVerifiedPasswordAliasUser,
  normalizeNigeriaPhoneNumber,
  prepareDriverPhoneAuth,
  prepareDriverPhoneAuthCore,
  prepareDriverPasswordRecovery,
  prepareDriverPasswordRecoveryCore,
  projectIdFromEnvironment,
  requestIp,
  resumeDriverPhoneSignup,
  resumeDriverPhoneSignupCore,
  safeEqual,
};
