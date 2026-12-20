const { createHmac, timingSafeEqual } = require("crypto");

const { defineSecret } = require("firebase-functions/params");
const { HttpsError } = require("firebase-functions/v2/https");

const ACCOUNT_PHONE_RESERVATIONS_COLLECTION = "account_phone_reservations";
const ACCOUNT_PHONE_RESERVATION_HMAC_KEY = defineSecret(
  "ACCOUNT_PHONE_RESERVATION_HMAC_KEY",
);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function decodeReservationSecret(value) {
  const encoded = asNonEmptyString(value);
  if (
    encoded == null ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)
  ) {
    throw new Error("ACCOUNT_PHONE_RESERVATION_HMAC_KEY must use standard base64 encoding.");
  }
  const decoded = Buffer.from(encoded, "base64");
  if (decoded.length < 32) {
    throw new Error("ACCOUNT_PHONE_RESERVATION_HMAC_KEY must be at least 32 bytes.");
  }
  return decoded;
}

function accountPhoneReservationId(phone, secretValue) {
  const normalizedPhone = asNonEmptyString(phone);
  if (normalizedPhone == null || !/^\+[1-9]\d{7,14}$/.test(normalizedPhone)) {
    throw new TypeError("A valid E.164 phone is required.");
  }
  return createHmac("sha256", decodeReservationSecret(secretValue))
    .update(`uniride:account-phone-reservation:v1\0${normalizedPhone}`, "utf8")
    .digest("base64url");
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left ?? ""), "utf8");
  const b = Buffer.from(String(right ?? ""), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function assertAccountPhoneReservationAvailable(snapshot, uid) {
  if (!snapshot.exists) return;
  const reservation = snapshot.data() ?? {};
  if (reservation.active === true && !safeEqual(reservation.ownerUid, uid)) {
    throw new HttpsError(
      "already-exists",
      "This phone number is already associated with an account.",
      { reason: "PHONE_ACCOUNT_CONFLICT" },
    );
  }
}

function isExpectedPasswordAliasUser(user, expectedAlias) {
  const email = asNonEmptyString(user?.email)?.toLowerCase();
  const alias = asNonEmptyString(expectedAlias)?.toLowerCase();
  const hasPasswordProvider = Array.isArray(user?.providerData) &&
    user.providerData.some((provider) => provider?.providerId === "password");
  return user?.disabled !== true && email != null && email === alias && hasPasswordProvider;
}

async function findUserByPhoneNumber(auth, phone) {
  try {
    return await auth.getUserByPhoneNumber(phone);
  } catch (error) {
    if (error?.code === "auth/user-not-found" || error?.code === "user-not-found") {
      return null;
    }
    throw new HttpsError(
      "unavailable",
      "Account availability could not be checked. Please try again.",
    );
  }
}

async function assertContactPhoneNotLinkedToAnotherAccount(auth, phone, uid) {
  const owner = await findUserByPhoneNumber(auth, phone);
  if (owner != null && owner.uid !== uid) {
    throw new HttpsError(
      "already-exists",
      "This phone number is already associated with an account.",
      { reason: "PHONE_ACCOUNT_CONFLICT" },
    );
  }
}

/**
 * Rejects a globally-owned phone before SMS verification. A matching
 * role-specific password alias is allowed through so an interrupted signup can
 * authenticate and resume; its completion state is checked by the existing
 * recovery endpoint before another SMS is requested.
 */
async function assertPhoneAvailableForSignup({
  auth,
  firestore,
  phone,
  expectedAlias,
  reservationSecretValue,
}) {
  const reservationId = accountPhoneReservationId(phone, reservationSecretValue);
  const reservationRef = firestore
    .collection(ACCOUNT_PHONE_RESERVATIONS_COLLECTION)
    .doc(reservationId);
  const [authUser, reservationSnapshot] = await Promise.all([
    findUserByPhoneNumber(auth, phone),
    reservationRef.get(),
  ]);
  const reservation = reservationSnapshot.data?.() ?? {};
  const activeOwnerUid = reservationSnapshot.exists && reservation.active === true
    ? asNonEmptyString(reservation.ownerUid)
    : null;
  const isMatchingResumableAlias =
    authUser != null &&
    isExpectedPasswordAliasUser(authUser, expectedAlias) &&
    (activeOwnerUid == null || safeEqual(activeOwnerUid, authUser.uid));

  if (isMatchingResumableAlias) return;
  if (authUser != null || activeOwnerUid != null) {
    throw new HttpsError(
      "already-exists",
      "This phone number is already associated with an account. Sign in instead.",
      { reason: "PHONE_ACCOUNT_CONFLICT" },
    );
  }
}

module.exports = {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  assertPhoneAvailableForSignup,
  assertContactPhoneNotLinkedToAnotherAccount,
  decodeReservationSecret,
};
