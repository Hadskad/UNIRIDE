const { HttpsError } = require("firebase-functions/v2/https");

const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";

function plateNumberLast4(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const compact = trimmed.replace(/[^A-Za-z0-9]/g, "");
  const safe = compact.length > 0 ? compact : trimmed.replace(/\s+/g, "");
  return safe.length === 0 ? null : safe.slice(-4).toUpperCase();
}

function buildInitialDriverPaymentProfile({ uid, profile, timestamp }) {
  return {
    driverId: uid,
    paymentCode: null,
    qrPayload: `uniride://pay/driver/${uid}`,
    displayName: profile.name,
    vehicleLabel: null,
    plateNumberLast4: plateNumberLast4(profile.plateNumber),
    photoUrl: null,
    isActive: true,
    canReceivePayment: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function assertValidExistingDriverPaymentProfile({ uid, data }) {
  if (
    data == null ||
    data.driverId !== uid ||
    data.isActive !== true ||
    data.canReceivePayment !== true
  ) {
    throw new HttpsError(
      "failed-precondition",
      "The existing Driver payment profile is not active.",
    );
  }
}

module.exports = {
  DRIVER_PAYMENT_PROFILES_COLLECTION,
  assertValidExistingDriverPaymentProfile,
  buildInitialDriverPaymentProfile,
  plateNumberLast4,
};
