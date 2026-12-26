const { loadWalletSeal } = require("./walletSeal");

const { HttpsError } = require("firebase-functions/v2/https");

// Keep this contract aligned with buildWalletDocument in server/walletStore.js.
// Functions are deployed from this directory, so they cannot import server code.
const WALLET_COLLECTION = "wallets";
const WALLET_CURRENCY = "NGN";
const DRIVER_WALLET_ROLE = "rider";
const WITHDRAWAL_CONCURRENCY_VERSION = 2;
const WALLET_MONEY_FIELDS = Object.freeze([
  "availableBalance",
  "pendingBalance",
  "pendingWithdrawalBalance",
  "totalDeposited",
  "totalDepositFees",
  "totalSpent",
  "totalWithdrawn",
]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isTimestamp(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  if (value == null || typeof value.toMillis !== "function") return false;
  return Number.isFinite(value.toMillis());
}

function invalidExistingWallet(reason) {
  const error = new HttpsError(
    "failed-precondition",
    "The existing Driver wallet is incompatible with account approval.",
  );
  error.approvalReason = reason;
  return error;
}

function buildDriverWalletDocument({ uid, timestamp, seal = loadWalletSeal() }) {
  const normalizedUid = asNonEmptyString(uid);
  if (normalizedUid == null) {
    throw new TypeError("A Driver uid is required to provision a wallet.");
  }
  if (timestamp == null) {
    throw new TypeError("A server timestamp is required to provision a wallet.");
  }

  return {
    role: DRIVER_WALLET_ROLE,
    ...seal.walletFields(normalizedUid),
    activeWithdrawalId: null,
    activeWithdrawalStartedAt: null,
    withdrawalConcurrencyVersion: WITHDRAWAL_CONCURRENCY_VERSION,
    totalDeposited: 0,
    totalDepositFees: 0,
    totalSpent: 0,
    totalWithdrawn: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function assertValidExistingDriverWallet({ uid, data }) {
  if (data == null || typeof data !== "object" || Array.isArray(data)) {
    throw invalidExistingWallet("document_invalid");
  }
  if (data.userId !== uid) {
    throw invalidExistingWallet("owner_mismatch");
  }
  if (data.role !== DRIVER_WALLET_ROLE) {
    throw invalidExistingWallet("role_mismatch");
  }
  if (data.currency !== WALLET_CURRENCY) {
    throw invalidExistingWallet("currency_mismatch");
  }
  if (data.accountDeletionPending === true) {
    throw invalidExistingWallet("account_deletion_pending");
  }
  if (
    data.withdrawalConcurrencyVersion !== WITHDRAWAL_CONCURRENCY_VERSION
  ) {
    throw invalidExistingWallet("withdrawal_schema_mismatch");
  }

  for (const field of WALLET_MONEY_FIELDS) {
    if (!Number.isSafeInteger(data[field]) || data[field] < 0 || data[field] > Math.floor(Number.MAX_SAFE_INTEGER / 100)) {
      throw invalidExistingWallet(`${field}_invalid`);
    }
  }

  const activeWithdrawalId = asNonEmptyString(data.activeWithdrawalId);
  if (data.activeWithdrawalId !== null && activeWithdrawalId == null) {
    throw invalidExistingWallet("active_withdrawal_id_invalid");
  }
  if (activeWithdrawalId == null && data.activeWithdrawalStartedAt !== null) {
    throw invalidExistingWallet("active_withdrawal_marker_inconsistent");
  }
  if (
    activeWithdrawalId != null &&
    !isTimestamp(data.activeWithdrawalStartedAt)
  ) {
    throw invalidExistingWallet("active_withdrawal_started_at_invalid");
  }
  if (!isTimestamp(data.createdAt) || !isTimestamp(data.updatedAt)) {
    throw invalidExistingWallet("timestamps_invalid");
  }

  return data;
}

module.exports = {
  DRIVER_WALLET_ROLE,
  WALLET_COLLECTION,
  WALLET_CURRENCY,
  WALLET_MONEY_FIELDS,
  WITHDRAWAL_CONCURRENCY_VERSION,
  assertValidExistingDriverWallet,
  buildDriverWalletDocument,
};
