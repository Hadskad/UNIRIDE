const WALLET_ACTIVITY_SCHEMA_VERSION = 1;
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WITHDRAWAL_ACTIVITY_PREFIX = "withdrawal_activity_";

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function isPositiveWholeNaira(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount > 0;
}

function asNonNegativeWholeNaira(value, fallback) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : fallback;
}

function withdrawalActivityId(withdrawalId) {
  const normalized = asNonEmptyString(withdrawalId);
  if (normalized == null) throw new Error("withdrawalId is required.");
  return `${WITHDRAWAL_ACTIVITY_PREFIX}${normalized}`;
}

function buildWithdrawalActivityProjection(withdrawal, { projectedAt } = {}) {
  const withdrawalId = asNonEmptyString(withdrawal?.withdrawalId);
  const driverId = asNonEmptyString(withdrawal?.driverId);
  if (withdrawalId == null || driverId == null) {
    throw new Error("A withdrawal projection requires withdrawalId and driverId.");
  }
  if (!isPositiveWholeNaira(withdrawal?.amount)) {
    throw new Error("A withdrawal projection requires a positive whole-naira amount.");
  }
  const amount = Number(withdrawal.amount);
  const feeAmount = asNonNegativeWholeNaira(withdrawal.feeAmount, 0);
  const netAmount = isPositiveWholeNaira(withdrawal.netAmount)
    ? Number(withdrawal.netAmount)
    : amount;

  // This is deliberately a presentation-only projection. Provider payloads,
  // account names, full account numbers and internal review evidence never
  // leave the authoritative withdrawal document.
  return {
    txId: withdrawalActivityId(withdrawalId),
    activityOwnerId: driverId,
    activitySchemaVersion: WALLET_ACTIVITY_SCHEMA_VERSION,
    recordType: "withdrawal_activity_projection",
    sourceCollection: "withdrawals",
    sourceId: withdrawalId,
    withdrawalId,
    userId: driverId,
    driverId,
    type: "withdrawal",
    direction: "debit",
    amount,
    grossAmount: amount,
    feeAmount,
    netAmount,
    currency: asNonEmptyString(withdrawal.currency) ?? "NGN",
    status: asNonEmptyString(withdrawal.status) ?? "processing",
    bankName: asNonEmptyString(withdrawal.bankName),
    accountNumberLast4: asNonEmptyString(withdrawal.accountNumberLast4),
    channel: asNonEmptyString(withdrawal.channel),
    // Never invent event time. Malformed legacy rows are reported/skipped by
    // migration tooling rather than being reordered as if they happened now.
    createdAt: withdrawal.createdAt ?? null,
    sourceUpdatedAt: withdrawal.updatedAt ?? projectedAt ?? null,
    updatedAt: projectedAt ?? withdrawal.updatedAt ?? null,
  };
}

function writeWithdrawalActivityProjection({
  firestore,
  writer,
  withdrawal,
  projectedAt,
}) {
  if (firestore == null || writer == null) {
    throw new Error("firestore and writer are required.");
  }
  // A presentation projection must never block an authoritative money-state
  // transition for a malformed legacy row. Skip it and let migration/audit
  // tooling report the source; the reconciler will repair it once valid.
  if (!isPositiveWholeNaira(withdrawal?.amount)) return null;
  const document = buildWithdrawalActivityProjection(withdrawal, { projectedAt });
  const ref = firestore
    .collection(WALLET_TRANSACTIONS_COLLECTION)
    .doc(document.txId);
  // Replace the projection with the allow-listed schema. A merge could retain
  // a stale or accidentally leaked field from an older projection version.
  writer.set(ref, document);
  return document;
}

module.exports = {
  WALLET_ACTIVITY_SCHEMA_VERSION,
  WALLET_TRANSACTIONS_COLLECTION,
  WITHDRAWAL_ACTIVITY_PREFIX,
  buildWithdrawalActivityProjection,
  isPositiveWholeNaira,
  withdrawalActivityId,
  writeWithdrawalActivityProjection,
};
