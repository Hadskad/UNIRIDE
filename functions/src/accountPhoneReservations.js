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

module.exports = {
  ACCOUNT_PHONE_RESERVATIONS_COLLECTION,
  ACCOUNT_PHONE_RESERVATION_HMAC_KEY,
  accountPhoneReservationId,
  assertAccountPhoneReservationAvailable,
  decodeReservationSecret,
};
