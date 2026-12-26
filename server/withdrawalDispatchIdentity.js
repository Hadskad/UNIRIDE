const { MAX_WHOLE_NAIRA } = require("./money");
const crypto = require("node:crypto");

const DISPATCH_FINGERPRINT_VERSION = "withdrawal_dispatch_v1";

function requireString(value, field) {
  const normalized = value?.toString?.().trim?.();
  if (!normalized) throw new Error(`${field} is required for withdrawal dispatch identity.`);
  return normalized;
}

function createWithdrawalDispatchFingerprint({
  withdrawalId,
  attemptId,
  driverId,
  bankAccountId,
  bankCode,
  encryptedAccountNumber,
  amountNaira,
  currency,
  callbackUrl,
  narration,
  reference,
  idempotencyKey,
  traceId,
} = {}) {
  const amount = Number(amountNaira);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_WHOLE_NAIRA) {
    throw new Error("amountNaira is invalid for withdrawal dispatch identity.");
  }
  const identity = {
    version: DISPATCH_FINGERPRINT_VERSION,
    withdrawalId: requireString(withdrawalId, "withdrawalId"),
    attemptId: requireString(attemptId, "attemptId"),
    driverId: requireString(driverId, "driverId"),
    bankAccountId: requireString(bankAccountId, "bankAccountId"),
    bankCode: requireString(bankCode, "bankCode"),
    encryptedAccountNumber: requireString(
      encryptedAccountNumber,
      "encryptedAccountNumber"
    ),
    amountNaira: amount,
    currency: requireString(currency, "currency"),
    callbackUrl: requireString(callbackUrl, "callbackUrl"),
    narration: requireString(narration, "narration"),
    reference: requireString(reference, "reference"),
    idempotencyKey: requireString(idempotencyKey, "idempotencyKey"),
    traceId: requireString(traceId, "traceId"),
  };
  return `sha256:${crypto
    .createHash("sha256")
    .update(JSON.stringify(identity), "utf8")
    .digest("hex")}`;
}

module.exports = {
  DISPATCH_FINGERPRINT_VERSION,
  createWithdrawalDispatchFingerprint,
};
