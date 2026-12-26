const money = require("./money");
const {
  AggregateField,
  FieldPath,
  FieldValue,
} = require("firebase-admin/firestore");
const crypto = require("node:crypto");

const firebase = require("./firebase");
const { retainProviderEvidence, unwrapDeferredEvidence } = require("./walletDeferredEvidence");
const { integrityHold, loadWalletSeal } = require("./walletSeal");
const {
  applyWalletPosting, assertWalletSpendingEnabled, postingReference, requireWalletProjection,
} = require("./walletProjection");
const {
  createWithdrawalDispatchFingerprint,
} = require("./withdrawalDispatchIdentity");
const { buildQrPaymentPricing } = require("./qrPaymentPricing");
const {
  WALLET_ACTIVITY_SCHEMA_VERSION,
  writeWithdrawalActivityProjection,
} = require("./walletActivityProjection");

const WALLET_COLLECTION = "wallets";
const WALLET_TRANSACTIONS_COLLECTION = "wallet_transactions";
const WALLET_LEDGER_COLLECTION = "wallet_ledger";
const DRIVER_PAYMENT_PROFILES_COLLECTION = "driver_payment_profiles";
const DRIVER_PAYMENT_CODE_INDEX_COLLECTION = "driver_payment_code_index";
const WALLET_SECURITY_COLLECTION = "wallet_security";
const PAYMENT_IDEMPOTENCY_COLLECTION = "payment_idempotency";
const WALLET_PAYMENT_ATTEMPTS_COLLECTION = "wallet_payment_attempts";
const DRIVER_BANK_ACCOUNTS_COLLECTION = "driver_bank_accounts";
const WITHDRAWALS_COLLECTION = "withdrawals";
const WITHDRAWAL_ATTEMPTS_COLLECTION = "withdrawal_attempts";
const WITHDRAWAL_JOBS_COLLECTION = "withdrawal_jobs";
const WITHDRAWAL_WEBHOOK_EVENTS_COLLECTION = "withdrawal_webhook_events";
const WITHDRAWAL_RUNTIME_COLLECTION = "withdrawal_runtime";
const WITHDRAWAL_IDEMPOTENCY_COLLECTION = "withdrawal_idempotency";
const WITHDRAWAL_DAILY_LIMITS_COLLECTION = "withdrawal_daily_limits";
const ACCOUNTING_ACCOUNTS_COLLECTION = "accounting_accounts";
const ACCOUNTING_JOURNALS_COLLECTION = "accounting_journals";
const ACCOUNTING_ENTRIES_COLLECTION = "accounting_entries";
const ACCOUNTING_OPENING_BALANCES_COLLECTION = "accounting_opening_balances";
const PROVIDER_SETTLEMENTS_COLLECTION = "provider_settlements";
const DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION =
  "deposit_provider_transaction_claims";
const FUNDING_INTENTS_COLLECTION = "funding_intents";
const WALLET_CURRENCY = "NGN";
const WALLET_PROVIDER_FLUTTERWAVE = "flutterwave";
const DEPOSIT_COMMISSION_RATE_BPS = 0;
const BASIS_POINTS = 10000;
const ACCOUNTING_SCHEMA_VERSION = 1;
const WALLET_PAYMENT_OPERATION_SCHEMA_VERSION = 2;
const WITHDRAWAL_CONCURRENCY_VERSION = 2;
const WITHDRAWAL_DISPATCH_RECOVERY_LEASE_MS = 2 * 60 * 1000;
const WITHDRAWAL_JOB_SCHEMA_VERSION = 1;
const ACCOUNTING_MINOR_UNITS_PER_NAIRA = 100;
const ADMIN_LIST_DEFAULT_LIMIT = 50;
const ADMIN_LIST_MAX_LIMIT = 100;

const ADMIN_DEPOSIT_BUCKETS = Object.freeze({
  USER_DID_NOT_COMPLETE: "user_did_not_complete_payment",
  PAID_PROVIDER_NOT_CONFIRMED: "paid_provider_not_confirmed",
  PROVIDER_CONFIRMED_NOT_CREDITED: "provider_confirmed_not_credited",
  UNSAFE_TO_AUTO_CREDIT: "unsafe_to_auto_credit",
  HEALTHY: "healthy",
});
const ADMIN_PAYMENT_BUCKETS = Object.freeze({
  NOT_COMPLETED: "payment_not_completed",
  OUTCOME_UNKNOWN: "payment_outcome_unknown",
  DEBIT_CREDIT_MISMATCH: "debit_credit_mismatch",
  AUDIT_MISMATCH: "payment_audit_mismatch",
  POSSIBLE_DUPLICATE: "possible_duplicate",
  HEALTHY: "healthy",
});
const ADMIN_DEPOSIT_BUCKET_VALUES = Object.freeze(
  Object.values(ADMIN_DEPOSIT_BUCKETS)
);
const ADMIN_PAYMENT_BUCKET_VALUES = Object.freeze(
  Object.values(ADMIN_PAYMENT_BUCKETS)
);
const QR_PAYMENT_RECOVERY_REASON_CODES = new Set([
  "ACCOUNT_DELETION_PENDING",
  "DRIVER_PAYMENT_DISABLED",
  "DRIVER_PROFILE_NOT_FOUND",
  "IDEMPOTENCY_CONFLICT",
  "INSUFFICIENT_BALANCE",
  "PAYMENT_CANCELLED",
  "PAYMENT_NOT_COMMITTED",
  "SELF_PAYMENT_NOT_ALLOWED",
  "WALLET_INTEGRITY_HOLD",
  "WALLET_NOT_FOUND",
  "WALLET_SPENDING_PAUSED",
]);

function qrPaymentRecoveryReasonCode(operation) {
  if (!operation || !["failed", "review_required"].includes(operation.status)) {
    return null;
  }
  const failureCode = asNonEmptyString(operation.failureCode);
  if (QR_PAYMENT_RECOVERY_REASON_CODES.has(failureCode)) return failureCode;
  return operation.status === "review_required"
    ? "PAYMENT_REVIEW_REQUIRED"
    : "PAYMENT_NOT_COMPLETED";
}
const NON_TERMINAL_DEPOSIT_PROVIDER_STATUSES = new Set([
  "pending",
  "processing",
  "queued",
  "initiated",
]);

const VALID_ACCOUNTING_ACCOUNT_TYPES = new Set([
  "asset",
  "liability",
  "revenue",
  "expense",
  "equity",
]);
const VALID_ACCOUNTING_OWNER_TYPES = new Set(["platform", "provider", "user", "bank"]);

const VALID_USER_ROLES = new Set(["student", "rider"]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function assertWalletMutationsAllowed(wallet) {
  if (wallet?.accountDeletionPending !== true) return;
  const error = new Error("Account deletion is in progress.");
  error.code = "wallet/account-deletion-pending";
  throw error;
}

function requireNonEmptyString(value, fieldName) {
  const normalized = asNonEmptyString(value);
  if (normalized == null) {
    throw new Error(`${fieldName} is required.`);
  }
  return normalized;
}

function normalizeClientRequestId(value) {
  const normalized = requireNonEmptyString(value, "clientRequestId");
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(normalized)) {
    throw new Error(
      "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens."
    );
  }
  return normalized;
}

function normalizeUserRole(value) {
  const normalized = asNonEmptyString(value)?.toLowerCase() ?? null;
  return normalized != null && VALID_USER_ROLES.has(normalized) ? normalized : null;
}

function normalizeMoneyAmount(value, fieldName = "amount") {
  const amount = typeof value === "string" && /^(0|[1-9]\d*)$/.test(value.trim()) ? Number(value) : value;
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > money.MAX_WHOLE_NAIRA) {
    throw new Error(`${fieldName} must be a positive integer.`);
  }
  return amount;
}

function normalizeQrPaymentPricing({
  amount,
  commissionAmount = 0,
  serviceChargeAmount = 0,
  walletDebitAmount = null,
  totalPlatformFeeAmount = null,
  pricingPolicyVersion = "qr_payment_v1",
} = {}) {
  const normalizedAmount = normalizeMoneyAmount(amount);
  const normalizedCommissionAmount = Number(commissionAmount);
  const normalizedServiceChargeAmount = Number(serviceChargeAmount);
  if (
    !Number.isInteger(normalizedCommissionAmount) ||
    normalizedCommissionAmount < 0 ||
    normalizedCommissionAmount >= normalizedAmount
  ) {
    throw new Error("commissionAmount must be a non-negative integer below amount.");
  }
  if (
    !Number.isInteger(normalizedServiceChargeAmount) ||
    normalizedServiceChargeAmount < 0
  ) {
    throw new Error("serviceChargeAmount must be a non-negative integer.");
  }

  const expectedWalletDebitAmount = money.add(normalizedAmount, normalizedServiceChargeAmount);
  if (
    walletDebitAmount != null &&
    Number(walletDebitAmount) !== expectedWalletDebitAmount
  ) {
    throw new Error("walletDebitAmount must equal amount plus serviceChargeAmount.");
  }
  const expectedTotalPlatformFeeAmount =
    money.add(normalizedCommissionAmount, normalizedServiceChargeAmount);
  if (
    totalPlatformFeeAmount != null &&
    Number(totalPlatformFeeAmount) !== expectedTotalPlatformFeeAmount
  ) {
    throw new Error(
      "totalPlatformFeeAmount must equal commissionAmount plus serviceChargeAmount."
    );
  }

  return {
    amount: normalizedAmount,
    driverAmount: normalizedAmount - normalizedCommissionAmount,
    commissionAmount: normalizedCommissionAmount,
    serviceChargeAmount: normalizedServiceChargeAmount,
    walletDebitAmount: expectedWalletDebitAmount,
    totalPlatformFeeAmount: expectedTotalPlatformFeeAmount,
    pricingPolicyVersion:
      asNonEmptyString(pricingPolicyVersion) ?? "qr_payment_v1",
  };
}

function buildIdempotentWalletPaymentResult(record, { schemaVersion = 1 } = {}) {
  const data = record ?? {};
  return {
    idempotent: true,
    txId: data.transactionId,
    driverId: asNonEmptyString(data.driverId),
    driverDisplayName:
      asNonEmptyString(data.driverDisplayName) ??
      asNonEmptyString(data.toUserName),
    amount: Number(data.amount),
    driverAmount: Number(data.driverAmount ?? data.amount),
    commissionAmount: Number(data.commissionAmount ?? 0),
    serviceChargeAmount: Number(data.serviceChargeAmount ?? 0),
    walletDebitAmount: Number(data.walletDebitAmount ?? data.amount),
    totalPlatformFeeAmount: Number(
      data.totalPlatformFeeAmount ??
        Number(data.commissionAmount ?? 0) +
          Number(data.serviceChargeAmount ?? 0)
    ),
    pricingPolicyVersion: data.pricingPolicyVersion ?? "qr_payment_v1",
    walletBalance: Number(data.walletBalanceAfter),
    paymentOperationSchemaVersion: schemaVersion,
  };
}

function normalizeCommissionRateBps(value, fieldName = "commissionRateBps") {
  const rate = Number(value);
  if (!Number.isInteger(rate) || rate < 0 || rate > BASIS_POINTS) {
    throw new Error(`${fieldName} must be an integer between 0 and ${BASIS_POINTS}.`);
  }
  return rate;
}

function calculateDepositCommission(
  amount,
  { commissionRateBps = DEPOSIT_COMMISSION_RATE_BPS } = {}
) {
  const grossAmount = normalizeMoneyAmount(amount, "amount");
  const normalizedRate = normalizeCommissionRateBps(commissionRateBps);
  const commissionAmount = money.feeWholeNaira(grossAmount, normalizedRate);
  const creditedAmount = grossAmount - commissionAmount;

  if (creditedAmount <= 0) {
    throw new Error("creditedAmount must be positive.");
  }

  return {
    grossAmount,
    commissionRateBps: normalizedRate,
    commissionAmount,
    creditedAmount,
    commissionCurrency: WALLET_CURRENCY,
  };
}

function resolveDepositCommission(deposit) {
  const amount = normalizeMoneyAmount(deposit?.amount);
  if (deposit?.commissionRateBps == null) {
    return calculateDepositCommission(amount, { commissionRateBps: 0 });
  }

  return calculateDepositCommission(amount, {
    commissionRateBps: deposit.commissionRateBps,
  });
}

function omitUndefined(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entryValue]) => entryValue !== undefined)
  );
}

function normalizeAccountingCurrency(value) {
  const normalized = requireNonEmptyString(value, "currency").toUpperCase();
  if (normalized !== WALLET_CURRENCY) {
    throw new Error(`currency must be ${WALLET_CURRENCY}.`);
  }
  return normalized;
}

function normalizeAccountingIdSegment(value, fieldName) {
  const normalized = requireNonEmptyString(value, fieldName);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(normalized)) {
    throw new Error(
      `${fieldName} must be 1 to 128 characters of letters, numbers, underscores, or hyphens.`
    );
  }
  return normalized;
}

function normalizeAccountingAccountId(value) {
  const normalized = requireNonEmptyString(value, "accountId");
  if (!/^[A-Za-z0-9_:-]{1,256}$/.test(normalized)) {
    throw new Error(
      "accountId must be 1 to 256 characters of letters, numbers, underscores, hyphens, or colons."
    );
  }
  return normalized;
}

function normalizeAccountingMinorAmount(value, fieldName) {
  const amount = value;
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new Error(`${fieldName} must be a positive integer minor-unit amount.`);
  }
  return amount;
}

function buildFlutterwaveClearingAccountId({ currency = WALLET_CURRENCY } = {}) {
  return `asset:provider:flutterwave:clearing:${normalizeAccountingCurrency(currency)}`;
}

function buildOperatingBankAccountId({ currency = WALLET_CURRENCY } = {}) {
  return `asset:bank:operating:${normalizeAccountingCurrency(currency)}`;
}

function buildUserAvailableLiabilityAccountId(userId, { currency = WALLET_CURRENCY } = {}) {
  return `liability:user:${normalizeAccountingIdSegment(
    userId,
    "userId"
  )}:available:${normalizeAccountingCurrency(currency)}`;
}

function buildUserPendingWithdrawalLiabilityAccountId(
  userId,
  { currency = WALLET_CURRENCY } = {}
) {
  return `liability:user:${normalizeAccountingIdSegment(
    userId,
    "userId"
  )}:pending_withdrawal:${normalizeAccountingCurrency(currency)}`;
}

function buildUserFractionalLiabilityAccountId(userId) {
  return `liability:user:${normalizeAccountingIdSegment(userId, "userId")}:fractional:NGN`;
}

function userAccountingLine(accountId, userId, debitMinor, creditMinor) {
  return { accountId, userId, accountType: "liability", ownerType: "user",
    currency: WALLET_CURRENCY, debitMinor, creditMinor };
}

function platformAccountingLine(accountId, accountType, debitMinor, creditMinor) {
  return { accountId, accountType, ownerType: "platform",
    currency: WALLET_CURRENCY, debitMinor, creditMinor };
}

function buildPlatformFeeRevenueAccountId(feeType, { currency = WALLET_CURRENCY } = {}) {
  return `revenue:platform:${normalizeAccountingIdSegment(
    feeType,
    "feeType"
  )}:${normalizeAccountingCurrency(currency)}`;
}

function buildOpeningBalanceOffsetAccountId({ currency = WALLET_CURRENCY } = {}) {
  return `equity:platform:opening_balance_offset:${normalizeAccountingCurrency(currency)}`;
}

function buildAccountingEntryId(journalId, lineNumber) {
  return `${normalizeAccountingIdSegment(journalId, "journalId")}_entry_${String(
    lineNumber
  ).padStart(3, "0")}`;
}

function normalizeAccountingJournal(journal) {
  if (journal == null || typeof journal !== "object") {
    throw new Error("journal is required.");
  }

  return {
    journalId: normalizeAccountingIdSegment(journal.journalId, "journalId"),
    sourceType: normalizeAccountingIdSegment(journal.sourceType, "sourceType"),
    sourceId: normalizeAccountingIdSegment(journal.sourceId, "sourceId"),
    idempotencyKey:
      journal.idempotencyKey == null
        ? null
        : normalizeAccountingIdSegment(journal.idempotencyKey, "idempotencyKey"),
    currency: normalizeAccountingCurrency(journal.currency),
    description: asNonEmptyString(journal.description),
    metadata:
      journal.metadata != null && typeof journal.metadata === "object" && !Array.isArray(journal.metadata)
        ? journal.metadata
        : {},
    occurredAt: journal.occurredAt ?? FieldValue.serverTimestamp(),
  };
}

function normalizeAccountingEntry(entry, index, journalCurrency) {
  if (entry == null || typeof entry !== "object") {
    throw new Error(`entries[${index}] is required.`);
  }

  const currency = normalizeAccountingCurrency(entry.currency);
  if (currency !== journalCurrency) {
    throw new Error(`entries[${index}].currency must match journal currency.`);
  }

  const debitMinor = entry.debitMinor === undefined ? 0 : entry.debitMinor;
  const creditMinor = entry.creditMinor === undefined ? 0 : entry.creditMinor;
  if (!Number.isSafeInteger(debitMinor) || debitMinor < 0) {
    throw new Error(`entries[${index}].debitMinor must be a non-negative integer.`);
  }
  if (!Number.isSafeInteger(creditMinor) || creditMinor < 0) {
    throw new Error(`entries[${index}].creditMinor must be a non-negative integer.`);
  }
  if ((debitMinor > 0 && creditMinor > 0) || (debitMinor === 0 && creditMinor === 0)) {
    throw new Error(`entries[${index}] must contain exactly one debit or credit amount.`);
  }
  if (debitMinor > 0) {
    normalizeAccountingMinorAmount(debitMinor, `entries[${index}].debitMinor`);
  }
  if (creditMinor > 0) {
    normalizeAccountingMinorAmount(creditMinor, `entries[${index}].creditMinor`);
  }

  const accountType = normalizeAccountingIdSegment(entry.accountType, `entries[${index}].accountType`);
  if (!VALID_ACCOUNTING_ACCOUNT_TYPES.has(accountType)) {
    throw new Error(`entries[${index}].accountType is invalid.`);
  }

  const ownerType = normalizeAccountingIdSegment(entry.ownerType, `entries[${index}].ownerType`);
  if (!VALID_ACCOUNTING_OWNER_TYPES.has(ownerType)) {
    throw new Error(`entries[${index}].ownerType is invalid.`);
  }

  return omitUndefined({
    accountId: normalizeAccountingAccountId(entry.accountId),
    accountType,
    ownerType,
    ownerId: asNonEmptyString(entry.ownerId),
    userId: asNonEmptyString(entry.userId),
    provider: asNonEmptyString(entry.provider),
    name: asNonEmptyString(entry.name),
    debitMinor,
    creditMinor,
    currency,
    metadata:
      entry.metadata != null && typeof entry.metadata === "object" && !Array.isArray(entry.metadata)
        ? entry.metadata
        : {},
  });
}

function buildAccountingPosting({ journal, entries, createdAt = FieldValue.serverTimestamp() }) {
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new Error("entries must contain at least two accounting lines.");
  }

  const normalizedJournal = normalizeAccountingJournal(journal);
  const normalizedEntries = entries.map((entry, index) =>
    normalizeAccountingEntry(entry, index, normalizedJournal.currency)
  );

  const totalDebitsMinor = normalizedEntries.reduce(
    (total, entry) => money.add(total, entry.debitMinor),
    0
  );
  const totalCreditsMinor = normalizedEntries.reduce(
    (total, entry) => money.add(total, entry.creditMinor),
    0
  );

  if (!Number.isSafeInteger(totalDebitsMinor) || totalDebitsMinor !== totalCreditsMinor) {
    throw new Error("Accounting journal debits and credits must balance.");
  }

  return { ...normalizedJournal, entries: normalizedEntries, totalDebitsMinor,
    totalCreditsMinor, entryCount: normalizedEntries.length, createdAt,
    schemaVersion: ACCOUNTING_SCHEMA_VERSION };
}

function buildAccountingAccountDocument(entry, timestamp) {
  return omitUndefined({
    accountId: entry.accountId,
    accountType: entry.accountType,
    ownerType: entry.ownerType,
    ownerId: entry.ownerId ?? entry.userId ?? entry.provider ?? null,
    userId: entry.userId,
    provider: entry.provider,
    name: entry.name ?? entry.accountId,
    currency: entry.currency,
    createdAt: timestamp,
    updatedAt: timestamp,
    schemaVersion: ACCOUNTING_SCHEMA_VERSION,
  });
}

function buildDriverQrPayload(driverId) {
  return `uniride://pay/driver/${requireNonEmptyString(driverId, "driverId")}`;
}

function safeAdminListLimit(value) {
  return Number.isInteger(value) && value > 0
    ? Math.min(value, ADMIN_LIST_MAX_LIMIT)
    : ADMIN_LIST_DEFAULT_LIMIT;
}

function timestampToMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?._seconds === "number") return value._seconds * 1000;
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function normalizePinFailureStateSnapshot(value) {
  if (value == null) return null;
  const pinFailedAttempts = Number(value.pinFailedAttempts ?? 0);
  if (!Number.isInteger(pinFailedAttempts) || pinFailedAttempts < 0) {
    throw new Error("pinFailedAttempts must be a non-negative integer.");
  }
  const pinLockedUntilMs =
    value.pinLockedUntil == null
      ? null
      : timestampToMillis(value.pinLockedUntil);
  const pinLastFailedAtMs =
    value.pinLastFailedAt == null
      ? null
      : timestampToMillis(value.pinLastFailedAt);
  if (value.pinLockedUntil != null && pinLockedUntilMs == null) {
    throw new Error("pinLockedUntil must be a valid timestamp.");
  }
  if (value.pinLastFailedAt != null && pinLastFailedAtMs == null) {
    throw new Error("pinLastFailedAt must be a valid timestamp.");
  }
  if (
    pinFailedAttempts === 0 &&
    pinLockedUntilMs == null &&
    pinLastFailedAtMs == null
  ) {
    return null;
  }
  return { pinFailedAttempts, pinLockedUntilMs, pinLastFailedAtMs };
}

function pinFailureStateMatches(data, expected) {
  return (
    Number(data?.pinFailedAttempts ?? 0) === expected.pinFailedAttempts &&
    timestampToMillis(data?.pinLockedUntil) === expected.pinLockedUntilMs &&
    timestampToMillis(data?.pinLastFailedAt) === expected.pinLastFailedAtMs
  );
}

function encodeAdminListCursor(snapshot) {
  const createdAt = timestampToMillis(snapshot?.data?.()?.createdAt);
  if (!snapshot?.id || createdAt == null) return null;
  return Buffer.from(
    JSON.stringify({ version: 1, createdAt, id: snapshot.id }),
    "utf8"
  ).toString("base64url");
}

function decodeAdminListCursor(value) {
  const cursor = asNonEmptyString(value);
  if (cursor == null) return null;
  try {
    const decoded = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8")
    );
    if (
      decoded?.version !== 1 ||
      !Number.isFinite(decoded.createdAt) ||
      asNonEmptyString(decoded.id) == null
    ) {
      throw new Error("invalid cursor payload");
    }
    return {
      createdAt: new Date(decoded.createdAt),
      id: decoded.id,
    };
  } catch {
    const error = new Error("Invalid pagination cursor.");
    error.code = "wallet/invalid-admin-cursor";
    throw error;
  }
}

function deriveAdminDepositBucket(deposit) {
  if (deposit?.status === "review_required") {
    return ADMIN_DEPOSIT_BUCKETS.UNSAFE_TO_AUTO_CREDIT;
  }
  if (deposit?.providerStatus === "successful" && deposit?.credited !== true) {
    return ADMIN_DEPOSIT_BUCKETS.PROVIDER_CONFIRMED_NOT_CREDITED;
  }
  if (
    deposit?.credited !== true &&
    NON_TERMINAL_DEPOSIT_PROVIDER_STATUSES.has(deposit?.providerStatus)
  ) {
    return ADMIN_DEPOSIT_BUCKETS.PAID_PROVIDER_NOT_CONFIRMED;
  }
  if (deposit?.credited === true || deposit?.status === "successful") {
    return ADMIN_DEPOSIT_BUCKETS.HEALTHY;
  }
  return ADMIN_DEPOSIT_BUCKETS.USER_DID_NOT_COMPLETE;
}

function deriveAdminPaymentBucket(attempt) {
  if (ADMIN_PAYMENT_BUCKET_VALUES.includes(attempt?.adminResolutionBucket)) {
    return attempt.adminResolutionBucket;
  }
  if (attempt?.status === "failed") {
    return ADMIN_PAYMENT_BUCKETS.NOT_COMPLETED;
  }
  if (["received", "authorized"].includes(attempt?.status)) {
    return ADMIN_PAYMENT_BUCKETS.OUTCOME_UNKNOWN;
  }
  if (attempt?.status === "successful") {
    return ADMIN_PAYMENT_BUCKETS.HEALTHY;
  }
  return ADMIN_PAYMENT_BUCKETS.AUDIT_MISMATCH;
}

function normalizePaymentCode(value) {
  const normalized = requireNonEmptyString(value, "paymentCode").toLowerCase();
  if (!/^[a-z0-9]{5}$/.test(normalized)) {
    throw new Error("paymentCode must be exactly 5 lowercase letters or digits.");
  }
  return normalized;
}

function buildDriverPaymentCodePayload(paymentCode) {
  return `uniride://pay/code/${normalizePaymentCode(paymentCode)}`;
}

function getPlateNumberLast4(plateNumber) {
  const normalized = asNonEmptyString(plateNumber);
  if (normalized == null) return null;

  const compact = normalized.replace(/[^A-Za-z0-9]/g, "");
  const safeValue = compact.length > 0 ? compact : normalized.replace(/\s+/g, "");
  if (safeValue.length === 0) return null;

  return safeValue.slice(-4).toUpperCase();
}

function serializeDriverPaymentProfile(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  const paymentCode = asNonEmptyString(data.paymentCode)?.toLowerCase() ?? null;
  return {
    driverId: data.driverId ?? snapshot.id,
    paymentCode,
    qrPayload:
      data.qrPayload ??
      (paymentCode == null
        ? buildDriverQrPayload(snapshot.id)
        : buildDriverPaymentCodePayload(paymentCode)),
    displayName: data.displayName ?? null,
    vehicleLabel: data.vehicleLabel ?? null,
    plateNumberLast4: data.plateNumberLast4 ?? null,
    photoUrl: data.photoUrl ?? null,
    isActive: data.isActive === true,
    canReceivePayment: data.canReceivePayment === true,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializeWalletSecurity(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    userId: data.userId ?? snapshot.id,
    walletPinHash: data.walletPinHash ?? null,
    walletPinSalt: data.walletPinSalt ?? null,
    walletPinAlgorithm: data.walletPinAlgorithm ?? null,
    walletPinUpdatedAt: data.walletPinUpdatedAt ?? null,
    pinFailedAttempts: Number(data.pinFailedAttempts ?? 0),
    pinLockedUntil: data.pinLockedUntil ?? null,
    pinLastFailedAt: data.pinLastFailedAt ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function buildWalletDocument({ userId, role, timestamp = FieldValue.serverTimestamp(), seal = loadWalletSeal() } = {}) {
  const normalizedUserId = requireNonEmptyString(userId, "userId");

  return {
    role: normalizeUserRole(role),
    ...seal.walletFields(normalizedUserId),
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

async function provisionWalletInTransaction({ firestore, transaction, walletRef, userId, role,
  timestamp = FieldValue.serverTimestamp(), seal = loadWalletSeal(firestore.projectId) }) {
  const witness = firestore.collection("wallet_provisioning").doc(userId);
  if ((await transaction.get(witness)).exists) throw integrityHold(userId, "missing_wallet");
  transaction.create(witness, { userId, createdAt: timestamp });
  transaction.create(walletRef, buildWalletDocument({ userId, role, timestamp, seal }));
}

function buildPendingDepositTransaction({
  txId,
  userId,
  amount,
  txRef,
  paymentLink = null,
  source = null,
  timestamp = FieldValue.serverTimestamp(),
} = {}) {
  const normalizedTxId = requireNonEmptyString(txId, "txId");
  const normalizedUserId = requireNonEmptyString(userId, "userId");
  const normalizedTxRef = requireNonEmptyString(txRef, "txRef");
  const commission = calculateDepositCommission(amount);

  return omitUndefined({
    txId: normalizedTxId,
    userId: normalizedUserId,
    activityOwnerId: normalizedUserId,
    activitySchemaVersion: WALLET_ACTIVITY_SCHEMA_VERSION,
    type: "deposit",
    direction: "credit",
    amount: commission.grossAmount,
    grossAmount: commission.grossAmount,
    commissionRateBps: commission.commissionRateBps,
    commissionAmount: commission.commissionAmount,
    creditedAmount: commission.creditedAmount,
    commissionCurrency: commission.commissionCurrency,
    currency: WALLET_CURRENCY,
    status: "pending",
    credited: false,
    adminResolutionBucket: ADMIN_DEPOSIT_BUCKETS.USER_DID_NOT_COMPLETE,
    provider: WALLET_PROVIDER_FLUTTERWAVE,
    txRef: normalizedTxRef,
    flutterwaveTransactionId: null,
    paymentLink,
    source,
    createdAt: timestamp,
    updatedAt: timestamp,
    verifiedAt: null,
    creditedAt: null,
    failedAt: null,
    failureReason: null,
  });
}

function serializeWallet(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    userId: data.userId,
    role: data.role ?? null,
    currency: data.currency ?? WALLET_CURRENCY,
    availableBalance: Number(data.availableBalance ?? 0),
    pendingBalance: Number(data.pendingBalance ?? 0),
    pendingWithdrawalBalance: Number(data.pendingWithdrawalBalance ?? 0),
    totalDeposited: Number(data.totalDeposited ?? 0),
    totalDepositFees: Number(data.totalDepositFees ?? 0),
    totalSpent: Number(data.totalSpent ?? 0),
    totalWithdrawn: Number(data.totalWithdrawn ?? 0),
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializeDeposit(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    txId: data.txId ?? snapshot.id,
    userId: data.userId,
    type: data.type,
    direction: data.direction,
    amount: Number(data.amount ?? 0),
    grossAmount: Number(data.grossAmount ?? data.amount ?? 0),
    commissionRateBps:
      data.commissionRateBps == null ? null : Number(data.commissionRateBps),
    commissionAmount:
      data.commissionAmount == null ? null : Number(data.commissionAmount),
    creditedAmount:
      data.creditedAmount == null ? null : Number(data.creditedAmount),
    commissionCurrency: data.commissionCurrency ?? null,
    currency: data.currency ?? WALLET_CURRENCY,
    status: data.status,
    credited: data.credited === true,
    provider: data.provider,
    txRef: data.txRef,
    grossAmountKobo: data.grossAmountKobo ?? null,
    digiCampFeeKobo: data.digiCampFeeKobo ?? null,
    netDepositKobo: data.netDepositKobo ?? null,
    providerFeeKobo: data.providerFeeKobo ?? null,
    remainderBeforeKobo: data.remainderBeforeKobo ?? null,
    remainderAfterKobo: data.remainderAfterKobo ?? null,
    normalization: data.normalization ?? null,
    fundingIntentId: data.fundingIntentId ?? null,
    fundingMethod: data.fundingMethod ?? null,
    fundingStatus: data.fundingStatus ?? null,
    reviewCode: data.reviewCode ?? null,
    reviewStage: data.reviewStage ?? null,
    reviewMessage: data.reviewMessage ?? null,
    reviewResolvedAt: data.reviewResolvedAt ?? null,
    reviewResolution: data.reviewResolution ?? null,
    requestedAmount:
      data.requestedAmount == null ? null : Number(data.requestedAmount),
    payableAmount:
      data.payableAmount == null ? null : Number(data.payableAmount),
    fundingExpiresAt: data.fundingExpiresAt ?? null,
    flutterwaveTransactionId: data.flutterwaveTransactionId ?? null,
    providerStatus: data.providerStatus ?? null,
    providerAmount:
      data.providerAmount == null ? null : Number(data.providerAmount),
    providerCurrency: data.providerCurrency ?? null,
    providerTxRef: data.providerTxRef ?? null,
    lastProviderVerifiedAt: data.lastProviderVerifiedAt ?? null,
    paymentLink: data.paymentLink ?? null,
    source: data.source ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    verifiedAt: data.verifiedAt ?? null,
    creditedAt: data.creditedAt ?? null,
    failedAt: data.failedAt ?? null,
    failureReason: data.failureReason ?? null,
    abandonedAt: data.abandonedAt ?? null,
    adminResolutionBucket:
      data.adminResolutionBucket ?? deriveAdminDepositBucket(data),
  };
}

function serializeWalletPaymentAttempt(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    recordType: data.recordType ?? "wallet_payment_attempt",
    schemaVersion: Number(data.schemaVersion ?? 1),
    attemptId: data.attemptId ?? snapshot.id,
    clientRequestId: data.clientRequestId ?? null,
    studentId: data.studentId ?? null,
    driverId: data.driverId ?? null,
    amount: Number(data.amount ?? 0),
    driverAmount:
      data.driverAmount == null ? null : Number(data.driverAmount),
    commissionAmount:
      data.commissionAmount == null ? null : Number(data.commissionAmount),
    serviceChargeAmount: Number(data.serviceChargeAmount ?? 0),
    walletDebitAmount: Number(data.walletDebitAmount ?? data.amount ?? 0),
    totalPlatformFeeAmount: Number(
      data.totalPlatformFeeAmount ??
        Number(data.commissionAmount ?? 0) + Number(data.serviceChargeAmount ?? 0)
    ),
    pricingPolicyVersion: data.pricingPolicyVersion ?? "qr_payment_v1",
    currency: data.currency ?? WALLET_CURRENCY,
    status: data.status ?? "received",
    failureCode: data.failureCode ?? null,
    failureMessage: data.failureMessage ?? null,
    transactionId: data.transactionId ?? null,
    walletBalanceAfter:
      data.walletBalanceAfter == null
        ? null
        : Number(data.walletBalanceAfter),
    authorizationMethod: data.authorizationMethod ?? null,
    authorizationCredentialUpdatedAt:
      data.authorizationCredentialUpdatedAt ?? null,
    requestCount: Number(data.requestCount ?? 1),
    idempotentRetryCount: Number(data.idempotentRetryCount ?? 0),
    createdAt: data.createdAt ?? null,
    receivedAt: data.receivedAt ?? data.createdAt ?? null,
    authorizedAt: data.authorizedAt ?? null,
    completedAt: data.completedAt ?? null,
    failedAt: data.failedAt ?? null,
    updatedAt: data.updatedAt ?? null,
    lastReconciledAt: data.lastReconciledAt ?? null,
    lastReconciledBy: data.lastReconciledBy ?? null,
    lastResolutionBucket: data.lastResolutionBucket ?? null,
    adminResolutionBucket:
      data.adminResolutionBucket ?? deriveAdminPaymentBucket(data),
    legacy: data.legacy === true,
  };
}

function serializeQrPayment(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  if (data.type !== "permanent_qr_payment") return null;
  return {
    txId: data.txId ?? snapshot.id,
    type: data.type,
    status: data.status ?? null,
    source: data.source ?? null,
    studentId: data.fromUserId ?? data.userId ?? null,
    studentName: data.fromUserName ?? null,
    driverId: data.toUserId ?? null,
    amount: Number(data.amount ?? 0),
    driverAmount: Number(data.driverAmount ?? data.amount ?? 0),
    commissionAmount: Number(data.commissionAmount ?? 0),
    serviceChargeAmount: Number(data.serviceChargeAmount ?? 0),
    walletDebitAmount: Number(data.walletDebitAmount ?? data.amount ?? 0),
    totalPlatformFeeAmount: Number(
      data.totalPlatformFeeAmount ??
        Number(data.commissionAmount ?? 0) + Number(data.serviceChargeAmount ?? 0)
    ),
    pricingPolicyVersion: data.pricingPolicyVersion ?? "qr_payment_v1",
    currency: data.currency ?? WALLET_CURRENCY,
    clientRequestId: data.clientRequestId ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
  };
}

function serializePaymentLedger(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    ledgerId: data.ledgerId ?? snapshot.id,
    userId: data.userId ?? null,
    walletTransactionId:
      data.walletTransactionId ?? data.transactionId ?? null,
    transactionId: data.transactionId ?? data.walletTransactionId ?? null,
    direction: data.direction ?? null,
    type: data.type ?? null,
    amount: Number(data.amount ?? 0),
    grossAmount:
      data.grossAmount == null ? null : Number(data.grossAmount),
    commissionAmount:
      data.commissionAmount == null ? null : Number(data.commissionAmount),
    currency: data.currency ?? WALLET_CURRENCY,
    balanceBefore:
      data.balanceBefore == null ? null : Number(data.balanceBefore),
    balanceAfter:
      data.balanceAfter == null ? null : Number(data.balanceAfter),
    counterpartyUserId: data.counterpartyUserId ?? null,
    source: data.source ?? null,
    createdAt: data.createdAt ?? null,
  };
}

function serializeDriverBankAccount(snapshot, { includeSecret = false } = {}) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return omitUndefined({
    bankAccountId: data.bankAccountId ?? snapshot.id,
    userId: data.userId,
    bankName: data.bankName,
    bankCode: data.bankCode,
    accountNumberLast4: data.accountNumberLast4,
    encryptedAccountNumber: includeSecret ? data.encryptedAccountNumber : undefined,
    accountName: data.accountName,
    isVerified: data.isVerified === true,
    isDefault: data.isDefault === true,
    isDeleted: data.isDeleted === true,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    deletedAt: data.deletedAt ?? null,
  });
}

function serializeWithdrawal(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    withdrawalId: data.withdrawalId ?? snapshot.id,
    driverId: data.driverId,
    bankAccountId: data.bankAccountId ?? null,
    amount: Number(data.amount ?? 0),
    currency: data.currency ?? WALLET_CURRENCY,
    feeAmount: Number(data.feeAmount ?? 0),
    netAmount: Number(data.netAmount ?? data.amount ?? 0),
    feePolicyVersion: data.feePolicyVersion ?? null,
    status: data.status,
    bankCode: data.bankCode ?? null,
    bankName: data.bankName ?? null,
    accountNumberLast4: data.accountNumberLast4 ?? null,
    accountName: data.accountName ?? null,
    activeAttemptId: data.activeAttemptId ?? null,
    finalizedAttemptId: data.finalizedAttemptId ?? null,
    flutterwaveTransferId: data.flutterwaveTransferId ?? null,
    flutterwaveReference: data.flutterwaveReference ?? null,
    flutterwaveStatus: data.flutterwaveStatus ?? null,
    idempotencyKey: data.idempotencyKey ?? null,
    clientRequestId: data.clientRequestId ?? null,
    failureReason: data.failureReason ?? null,
    reviewReason: data.reviewReason ?? null,
    reviewCode: data.reviewCode ?? null,
    reviewSource: data.reviewSource ?? null,
    reviewEvidence: data.reviewEvidence ?? null,
    reviewMarkedByAdminId: data.reviewMarkedByAdminId ?? null,
    reviewMarkedAt: data.reviewMarkedAt ?? null,
    dayKey: data.dayKey ?? null,
    retryCount: Number(data.retryCount ?? 0),
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    sentToFlutterwaveAt: data.sentToFlutterwaveAt ?? null,
    completedAt: data.completedAt ?? null,
    reversedAt: data.reversedAt ?? null,
    fundsReturnedAt: data.fundsReturnedAt ?? null,
    closedByAdminId: data.closedByAdminId ?? null,
    closedAt: data.closedAt ?? null,
    channel: data.channel ?? null,
  };
}

function isTerminalWithdrawal(withdrawal) {
  if (!withdrawal) return false;
  if (withdrawal.status === "successful") {
    return withdrawal.finalizedAttemptId != null || withdrawal.completedAt != null;
  }
  if (["failed", "reversed"].includes(withdrawal.status)) {
    return (
      withdrawal.reversedAt != null ||
      withdrawal.fundsReturnedAt != null ||
      withdrawal.closedAt != null
    );
  }
  return false;
}

function buildWithdrawalReversalLedgerId(withdrawalId) {
  return `ledger_${withdrawalId}_withdrawal_reversal`;
}

function buildSuccessfulWithdrawalProviderFailureMessage(failureReason) {
  return asNonEmptyString(failureReason) ?? "Flutterwave transfer failed.";
}

function serializeWithdrawalAttempt(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    attemptId: data.attemptId ?? snapshot.id,
    withdrawalId: data.withdrawalId,
    driverId: data.driverId,
    attemptNumber: Number(data.attemptNumber ?? 0),
    provider: data.provider ?? WALLET_PROVIDER_FLUTTERWAVE,
    providerTransferId: data.providerTransferId ?? null,
    candidateProviderTransferId: data.candidateProviderTransferId ?? null,
    candidateProviderReference: data.candidateProviderReference ?? null,
    candidateProviderStatus: data.candidateProviderStatus ?? null,
    candidateProviderWebhookEventId:
      data.candidateProviderWebhookEventId ?? null,
    candidateProviderReceivedAt: data.candidateProviderReceivedAt ?? null,
    providerReference: data.providerReference ?? null,
    providerIdempotencyKey: data.providerIdempotencyKey ?? null,
    providerTransport: data.providerTransport ?? null,
    providerKeyVersion: data.providerKeyVersion ?? null,
    providerStatus: data.providerStatus ?? null,
    traceId: data.traceId ?? null,
    status: data.status ?? "processing",
    dispatchStatus: data.dispatchStatus ?? "pending",
    failureReason: data.failureReason ?? null,
    reviewReason: data.reviewReason ?? null,
    reviewCode: data.reviewCode ?? null,
    reviewSource: data.reviewSource ?? null,
    reviewEvidence: data.reviewEvidence ?? null,
    amount: data.amount == null ? null : Number(data.amount),
    grossAmount: data.grossAmount == null ? null : Number(data.grossAmount),
    feeAmount: Number(data.feeAmount ?? 0),
    netAmount: data.netAmount == null ? null : Number(data.netAmount),
    currency: data.currency ?? null,
    createdBy: data.createdBy ?? "system",
    createdByAdminId: data.createdByAdminId ?? null,
    retryOfAttemptId: data.retryOfAttemptId ?? null,
    createdAt: data.createdAt ?? null,
    updatedAt: data.updatedAt ?? null,
    sentAt: data.sentAt ?? null,
    dispatchStartedAt: data.dispatchStartedAt ?? null,
    verifiedAt: data.verifiedAt ?? null,
    terminalAt: data.terminalAt ?? null,
    dispatchRecoveryCount: Number(data.dispatchRecoveryCount ?? 0),
    dispatchRecoveryClaimedAt: data.dispatchRecoveryClaimedAt ?? null,
    dispatchRecoveryClaimToken: data.dispatchRecoveryClaimToken ?? null,
    dispatchRecoveryNextAt: data.dispatchRecoveryNextAt ?? null,
    dispatchRecoveryWarningAt: data.dispatchRecoveryWarningAt ?? null,
    dispatchRecoveryCriticalAt: data.dispatchRecoveryCriticalAt ?? null,
    dispatchRecoveryStalledAt: data.dispatchRecoveryStalledAt ?? null,
    dispatchPayloadFingerprint: data.dispatchPayloadFingerprint ?? null,
    providerCallbackUrl: data.providerCallbackUrl ?? null,
    providerNarration: data.providerNarration ?? null,
    rawSafeProviderResponse: data.rawSafeProviderResponse ?? null,
    providerAmountNormalization: data.providerAmountNormalization ?? null,
  };
}

function serializeWithdrawalJob(snapshot) {
  if (!snapshot?.exists) return null;
  const data = snapshot.data() ?? {};
  return {
    ...data,
    jobId: data.jobId ?? snapshot.id,
    attemptCount: Number(data.attemptCount ?? 0),
    schemaVersion: Number(data.schemaVersion ?? WITHDRAWAL_JOB_SCHEMA_VERSION),
  };
}

function createWalletStore({ firestore = firebase.firestore(), seal } = {}) {
  const getSeal = () => seal ?? loadWalletSeal(firestore.projectId);
  const requireProjection = (uid, data, options) => requireWalletProjection(getSeal(), uid, data, options);
  function projectPosting(uid, before, posting, reference) {
    return applyWalletPosting({ seal: getSeal(), walletId: uid, before, posting, reference });
  }
  function projectJournal(uid, before, { journal, entries }) {
    return projectPosting(uid, before, { entries }, postingReference("journal", journal.journalId));
  }
  const wallets = firestore.collection(WALLET_COLLECTION);
  const transactions = firestore.collection(WALLET_TRANSACTIONS_COLLECTION);
  const ledger = firestore.collection(WALLET_LEDGER_COLLECTION);
  const driverPaymentProfiles = firestore.collection(DRIVER_PAYMENT_PROFILES_COLLECTION);
  const driverPaymentCodeIndex = firestore.collection(
    DRIVER_PAYMENT_CODE_INDEX_COLLECTION
  );
  const walletSecurity = firestore.collection(WALLET_SECURITY_COLLECTION);
  const paymentIdempotency = firestore.collection(PAYMENT_IDEMPOTENCY_COLLECTION);
  const walletPaymentAttempts = firestore.collection(
    WALLET_PAYMENT_ATTEMPTS_COLLECTION
  );
  const driverBankAccounts = firestore.collection(DRIVER_BANK_ACCOUNTS_COLLECTION);
  const withdrawals = firestore.collection(WITHDRAWALS_COLLECTION);
  const withdrawalAttempts = firestore.collection(WITHDRAWAL_ATTEMPTS_COLLECTION);
  const withdrawalJobs = firestore.collection(WITHDRAWAL_JOBS_COLLECTION);
  const withdrawalWebhookEvents = firestore.collection(
    WITHDRAWAL_WEBHOOK_EVENTS_COLLECTION
  );
  const withdrawalRuntime = firestore.collection(WITHDRAWAL_RUNTIME_COLLECTION);
  const withdrawalIdempotency = firestore.collection(WITHDRAWAL_IDEMPOTENCY_COLLECTION);
  const withdrawalDailyLimits = firestore.collection(WITHDRAWAL_DAILY_LIMITS_COLLECTION);
  const accountingAccounts = firestore.collection(ACCOUNTING_ACCOUNTS_COLLECTION);
  const accountingJournals = firestore.collection(ACCOUNTING_JOURNALS_COLLECTION);
  const accountingEntries = firestore.collection(ACCOUNTING_ENTRIES_COLLECTION);
  const accountingOpeningBalances = firestore.collection(ACCOUNTING_OPENING_BALANCES_COLLECTION);
  const providerSettlements = firestore.collection(PROVIDER_SETTLEMENTS_COLLECTION);
  const depositProviderTransactionClaims = firestore.collection(
    DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION
  );

  function walletRef(userId) {
    return wallets.doc(requireNonEmptyString(userId, "userId"));
  }

  function transactionRef(txId) {
    return transactions.doc(requireNonEmptyString(txId, "txId"));
  }

  function ledgerRef(ledgerId) {
    return ledger.doc(requireNonEmptyString(ledgerId, "ledgerId"));
  }

  function depositProviderTransactionClaimRef(providerTransactionId) {
    const normalized = requireNonEmptyString(
      providerTransactionId?.toString?.(),
      "providerTransactionId"
    );
    return depositProviderTransactionClaims.doc(`flutterwave_${normalized}`);
  }

  function driverPaymentProfileRef(driverId) {
    return driverPaymentProfiles.doc(requireNonEmptyString(driverId, "driverId"));
  }

  function driverPaymentCodeIndexRef(paymentCode) {
    return driverPaymentCodeIndex.doc(normalizePaymentCode(paymentCode));
  }

  function createRandomPaymentCode(randomBytes = 4) {
    const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
    const bytes = crypto.randomBytes(randomBytes);
    let value = 0n;
    for (const byte of bytes) {
      value = (value << 8n) + BigInt(byte);
    }
    const base = BigInt(alphabet.length);
    let code = "";
    for (let i = 0; i < 5; i += 1) {
      code = alphabet[Number(value % base)] + code;
      value /= base;
    }
    return code;
  }

  async function ensureDriverPaymentCode({
    driverId,
    transaction = null,
    snapshot = null,
    now = FieldValue.serverTimestamp(),
  } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const profileRef = driverPaymentProfileRef(normalizedDriverId);

    const resolveDriverPaymentCodePlan = async (activeTransaction, profileSnapshot) => {
      const profileData = profileSnapshot?.data?.() ?? {};
      const existingCode = asNonEmptyString(profileData.paymentCode)?.toLowerCase() ?? null;
      if (existingCode != null) {
        const indexRef = driverPaymentCodeIndexRef(existingCode);
        const indexSnapshot = await activeTransaction.get(indexRef);
        return {
          paymentCode: existingCode,
          qrPayload: buildDriverPaymentCodePayload(existingCode),
          indexRef,
          indexSnapshot,
          indexCreatedAt: profileData.createdAt ?? now,
        };
      }

      for (let attempt = 0; attempt < 12; attempt += 1) {
        const candidate = createRandomPaymentCode();
        const indexRef = driverPaymentCodeIndexRef(candidate);
        const indexSnapshot = await activeTransaction.get(indexRef);
        if (indexSnapshot.exists) continue;

        return {
          paymentCode: candidate,
          qrPayload: buildDriverPaymentCodePayload(candidate),
          indexRef,
          indexSnapshot,
          indexCreatedAt: now,
        };
      }

      throw new Error("Unable to allocate a unique payment code.");
    };

    const applyDriverPaymentCodePlan = (activeTransaction, plan) => {
      const indexDocument = {
        paymentCode: plan.paymentCode,
        driverId: normalizedDriverId,
        createdAt: plan.indexCreatedAt,
        updatedAt: now,
      };
      if (!plan.indexSnapshot.exists) {
        activeTransaction.create(plan.indexRef, indexDocument);
      } else if (plan.indexSnapshot.data()?.driverId !== normalizedDriverId) {
        activeTransaction.set(plan.indexRef, indexDocument);
      }

      activeTransaction.set(
        profileRef,
        {
          paymentCode: plan.paymentCode,
          qrPayload: plan.qrPayload,
          updatedAt: now,
        },
        { merge: true }
      );

      return {
        paymentCode: plan.paymentCode,
        qrPayload: plan.qrPayload,
      };
    };

    if (transaction != null) {
      const profileSnapshot = snapshot ?? (await transaction.get(profileRef));
      const plan = await resolveDriverPaymentCodePlan(transaction, profileSnapshot);
      return applyDriverPaymentCodePlan(transaction, plan);
    }

    return firestore.runTransaction(async (activeTransaction) => {
      const profileSnapshot = await activeTransaction.get(profileRef);
      if (!profileSnapshot.exists) {
        throw new Error("Driver payment profile not found.");
      }
      const plan = await resolveDriverPaymentCodePlan(activeTransaction, profileSnapshot);
      return applyDriverPaymentCodePlan(activeTransaction, plan);
    });
  }

  function walletSecurityRef(userId) {
    return walletSecurity.doc(requireNonEmptyString(userId, "userId"));
  }

  function paymentIdempotencyRef({ userId, clientRequestId } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    return paymentIdempotency.doc(`${normalizedUserId}_${normalizedClientRequestId}`);
  }

  function walletPaymentAttemptRef({ studentId, clientRequestId } = {}) {
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    return walletPaymentAttempts.doc(
      `${normalizedStudentId}_${normalizedClientRequestId}`
    );
  }

  function driverBankAccountRef(bankAccountId) {
    return driverBankAccounts.doc(requireNonEmptyString(bankAccountId, "bankAccountId"));
  }

  function withdrawalRef(withdrawalId) {
    return withdrawals.doc(requireNonEmptyString(withdrawalId, "withdrawalId"));
  }

  function writeWithdrawalProjection(transaction, withdrawal, update, now) {
    return writeWithdrawalActivityProjection({
      firestore,
      writer: transaction,
      withdrawal: { ...withdrawal, ...update },
      projectedAt: now,
    });
  }

  function withdrawalAttemptRef(attemptId) {
    return withdrawalAttempts.doc(requireNonEmptyString(attemptId, "attemptId"));
  }

  function withdrawalJobRef(jobId) {
    return withdrawalJobs.doc(requireNonEmptyString(jobId, "jobId"));
  }

  function withdrawalWebhookEventRef(eventId) {
    return withdrawalWebhookEvents.doc(requireNonEmptyString(eventId, "eventId"));
  }

  function withdrawalRuntimeRef() {
    return withdrawalRuntime.doc("dispatcher");
  }

  function withdrawalAttemptId({ withdrawalId, attemptNumber } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedAttemptNumber = Number(attemptNumber);
    if (!Number.isInteger(normalizedAttemptNumber) || normalizedAttemptNumber <= 0) {
      throw new Error("attemptNumber must be a positive integer.");
    }
    return `${normalizedWithdrawalId}_attempt_${normalizedAttemptNumber}`;
  }

  function withdrawalIdempotencyRef({ driverId, clientRequestId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    return withdrawalIdempotency.doc(`${normalizedDriverId}_${normalizedClientRequestId}`);
  }

  function withdrawalDailyLimitRef({ driverId, dayKey } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedDayKey = requireNonEmptyString(dayKey, "dayKey");
    return withdrawalDailyLimits.doc(`${normalizedDriverId}_${normalizedDayKey}`);
  }

  function accountingAccountRef(accountId) {
    return accountingAccounts.doc(normalizeAccountingAccountId(accountId));
  }

  function accountingJournalRef(journalId) {
    return accountingJournals.doc(normalizeAccountingIdSegment(journalId, "journalId"));
  }

  function accountingEntryRef(entryId) {
    return accountingEntries.doc(normalizeAccountingIdSegment(entryId, "entryId"));
  }

  function accountingOpeningBalanceRef(openingBalanceId) {
    return accountingOpeningBalances.doc(
      normalizeAccountingIdSegment(openingBalanceId, "openingBalanceId")
    );
  }

  function providerSettlementRef(settlementId) {
    return providerSettlements.doc(normalizeAccountingIdSegment(settlementId, "settlementId"));
  }

  async function postAccountingJournalInTransaction({ transaction, journal, entries } = {}) {
    if (transaction == null || typeof transaction.get !== "function") {
      throw new Error("transaction is required.");
    }
    const posting = buildAccountingPosting({ journal, entries });
    const { entries: normalizedEntries, ...normalizedJournal } = posting;
    const { totalDebitsMinor, totalCreditsMinor } = posting;

    const journalRef = accountingJournalRef(normalizedJournal.journalId);
    const uniqueAccountRefs = new Map();
    for (const entry of normalizedEntries) {
      if (!uniqueAccountRefs.has(entry.accountId)) {
        uniqueAccountRefs.set(entry.accountId, accountingAccountRef(entry.accountId));
      }
    }

    const journalSnapshot = await transaction.get(journalRef);
    if (journalSnapshot.exists) {
      const error = new Error("Accounting journal already exists.");
      error.code = "accounting/journal-exists";
      throw error;
    }

    const accountSnapshots = new Map();
    for (const [accountId, accountRef] of uniqueAccountRefs.entries()) {
      accountSnapshots.set(accountId, await transaction.get(accountRef));
    }

    const now = posting.createdAt;
    const journalDocument = omitUndefined({
      journalId: normalizedJournal.journalId,
      sourceType: normalizedJournal.sourceType,
      sourceId: normalizedJournal.sourceId,
      idempotencyKey: normalizedJournal.idempotencyKey,
      description: normalizedJournal.description,
      currency: normalizedJournal.currency,
      totalDebitsMinor,
      totalCreditsMinor,
      entryCount: normalizedEntries.length,
      metadata: normalizedJournal.metadata,
      occurredAt: normalizedJournal.occurredAt,
      createdAt: now,
      schemaVersion: ACCOUNTING_SCHEMA_VERSION,
    });

    transaction.create(journalRef, journalDocument);

    const entryDocuments = normalizedEntries.map((entry, index) => {
      const lineNumber = index + 1;
      const entryId = buildAccountingEntryId(normalizedJournal.journalId, lineNumber);
      const entryDocument = omitUndefined({
        entryId,
        journalId: normalizedJournal.journalId,
        lineNumber,
        sourceType: normalizedJournal.sourceType,
        sourceId: normalizedJournal.sourceId,
        accountId: entry.accountId,
        accountType: entry.accountType,
        ownerType: entry.ownerType,
        ownerId: entry.ownerId ?? entry.userId ?? entry.provider ?? null,
        userId: entry.userId,
        provider: entry.provider,
        name: entry.name,
        debitMinor: entry.debitMinor,
        creditMinor: entry.creditMinor,
        currency: entry.currency,
        metadata: entry.metadata,
        createdAt: now,
        schemaVersion: ACCOUNTING_SCHEMA_VERSION,
      });

      transaction.create(accountingEntryRef(entryId), entryDocument);
      return entryDocument;
    });

    for (const [accountId, accountRef] of uniqueAccountRefs.entries()) {
      const accountEntry = normalizedEntries.find((entry) => entry.accountId === accountId);
      const accountSnapshot = accountSnapshots.get(accountId);
      if (!accountSnapshot?.exists) {
        transaction.create(accountRef, buildAccountingAccountDocument(accountEntry, now));
      }
    }

    return {
      journal: journalDocument,
      entries: entryDocuments,
    };
  }

  async function postAccountingJournal({ journal, entries } = {}) {
    return firestore.runTransaction((transaction) =>
      postAccountingJournalInTransaction({ transaction, journal, entries })
    );
  }

  async function applyWithdrawalPendingReversalInTransaction({
    transaction,
    withdrawal,
    attempt,
    attemptRef,
    reason = null,
    adminId = null,
    providerStatus = null,
    providerTransferId = null,
    failureReason = null,
  } = {}) {
    if (attemptRef == null || !attempt) {
      const error = new Error("Withdrawal attempt not found.");
      error.code = "wallet/withdrawal-attempt-not-found";
      throw error;
    }
    const walletDocumentRef = walletRef(withdrawal.driverId);
    const walletSnapshot = await transaction.get(walletDocumentRef);
    const walletData = walletSnapshot.data();
    const before = requireProjection(withdrawal.driverId, walletData);
    const activeWithdrawalId = asNonEmptyString(walletData.activeWithdrawalId);
    const clearsActiveWithdrawal = activeWithdrawalId === withdrawal.withdrawalId;
    const activeWithdrawalMarkerMismatch =
      activeWithdrawalId != null && !clearsActiveWithdrawal;
    const availableBefore = before.availableKobo / 100;
    const pendingBefore = before.heldKobo / 100;
    const availableAfterCandidate = money.addWholeNaira(availableBefore, withdrawal.amount);
    const availableBalanceInvalid =
      !Number.isSafeInteger(availableBefore) ||
      availableBefore < 0 ||
      !Number.isSafeInteger(availableAfterCandidate);
    const pendingBalanceInvalid =
      !Number.isSafeInteger(pendingBefore) || pendingBefore !== withdrawal.amount;
    if (availableBalanceInvalid || pendingBalanceInvalid) {
      const reviewReason = pendingBalanceInvalid
        ? "Pending withdrawal balance does not match withdrawal amount."
        : "Wallet available balance is invalid.";
      const reviewCode = pendingBalanceInvalid
        ? "PENDING_BALANCE_INVARIANT_BROKEN"
        : "AVAILABLE_BALANCE_INVARIANT_BROKEN";
      const withdrawalUpdate = {
        status: "review_required",
        reviewReason,
        reviewCode,
        reviewSource: "wallet_store",
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.set(withdrawalRef(withdrawal.withdrawalId), withdrawalUpdate, {
        merge: true,
      });
      writeWithdrawalProjection(
        transaction,
        withdrawal,
        withdrawalUpdate,
        withdrawalUpdate.updatedAt
      );
      return {
        blockedReviewRequired: true,
        errorCode: "wallet/pending-withdrawal-invalid",
        errorMessage: reviewReason,
        withdrawal: {
          ...withdrawal,
          status: "review_required",
          reviewReason,
        },
      };
    }

    const now = FieldValue.serverTimestamp();
    const ledgerDocumentRef = ledgerRef(buildWithdrawalReversalLedgerId(withdrawal.withdrawalId));
    const existingLedger = await transaction.get(ledgerDocumentRef);
    if (existingLedger.exists) {
      if (clearsActiveWithdrawal) {
        transaction.set(
          walletDocumentRef,
          {
            activeWithdrawalId: null,
            activeWithdrawalStartedAt: null,
            updatedAt: now,
          },
          { merge: true }
        );
      }
      return {
        alreadyReversed: true,
        withdrawal,
        activeWithdrawalMarkerMismatch,
      };
    }
    const safeDayKey = asNonEmptyString(withdrawal.dayKey);
    const dailyRef =
      safeDayKey == null
        ? null
        : withdrawalDailyLimitRef({
            driverId: withdrawal.driverId,
            dayKey: safeDayKey,
          });
    const dailySnapshot = dailyRef == null ? null : await transaction.get(dailyRef);
    const safeFailureReason =
      asNonEmptyString(failureReason) ??
      attempt.failureReason ??
      withdrawal.failureReason ??
      "Withdrawal funds were returned to wallet.";

    const grossMinor = money.wholeNairaToKobo(withdrawal.amount);
    const posting = await postAccountingJournalInTransaction({
      transaction,
      journal: {
        journalId: `${withdrawal.withdrawalId}_reversal`,
        sourceType: "wallet_withdrawal_reversal",
        sourceId: withdrawal.withdrawalId,
        idempotencyKey: `${withdrawal.withdrawalId}_reversal`,
        currency: WALLET_CURRENCY,
        description: "Driver withdrawal funds returned",
        metadata: {
          driverId: withdrawal.driverId,
          feeAmount: withdrawal.feeAmount,
          feeRecognized: false,
          feePolicyVersion: withdrawal.feePolicyVersion,
        },
      },
      entries: [
        {
          accountId: buildUserPendingWithdrawalLiabilityAccountId(
            withdrawal.driverId
          ),
          accountType: "liability",
          ownerType: "user",
          userId: withdrawal.driverId,
          debitMinor: grossMinor,
          creditMinor: 0,
          currency: WALLET_CURRENCY,
        },
        {
          accountId: buildUserAvailableLiabilityAccountId(withdrawal.driverId),
          accountType: "liability",
          ownerType: "user",
          userId: withdrawal.driverId,
          debitMinor: 0,
          creditMinor: grossMinor,
          currency: WALLET_CURRENCY,
        },
      ],
    });
    const projection = projectJournal(withdrawal.driverId, before, posting);
    const availableAfter = projection.fields.availableBalance;
    const pendingAfter = projection.fields.pendingWithdrawalBalance;

    transaction.set(
      walletDocumentRef,
      {
        ...projection.fields,
        ...(clearsActiveWithdrawal
          ? { activeWithdrawalId: null, activeWithdrawalStartedAt: null }
          : {}),
        currency: WALLET_CURRENCY,
        updatedAt: now,
      },
      { merge: true }
    );
    transaction.set(
      attemptRef,
      omitUndefined({
        status: "failed",
        providerTransferId: asNonEmptyString(providerTransferId) ?? attempt.providerTransferId,
        providerStatus: asNonEmptyString(providerStatus) ?? attempt.providerStatus,
        failureReason: safeFailureReason,
        verifiedAt: attempt.verifiedAt ?? now,
        terminalAt: attempt.terminalAt ?? now,
        updatedAt: now,
      }),
      { merge: true }
    );
    const withdrawalUpdate = omitUndefined({
        status: "failed",
        failureReason: safeFailureReason,
        reviewReason: null,
        flutterwaveStatus: asNonEmptyString(providerStatus) ?? withdrawal.flutterwaveStatus,
        flutterwaveTransferId:
          asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
        reversedAt: now,
        fundsReturnedAt: now,
        closedAt: now,
        closedByAdminId: asNonEmptyString(adminId) ?? undefined,
        updatedAt: now,
      });
    transaction.set(withdrawalRef(withdrawal.withdrawalId), withdrawalUpdate, {
      merge: true,
    });
    writeWithdrawalProjection(transaction, withdrawal, withdrawalUpdate, now);
    transaction.create(ledgerDocumentRef, {
      ...projection.ledger,
      ledgerId: ledgerDocumentRef.path.split("/").pop(),
      userId: withdrawal.driverId,
      withdrawalId: withdrawal.withdrawalId,
      type: "withdrawal_reversal",
      direction: "credit_available",
      amount: withdrawal.amount,
      grossAmount: withdrawal.amount,
      feeAmount: withdrawal.feeAmount,
      netAmount: withdrawal.netAmount,
      feeRecognized: false,
      feePolicyVersion: withdrawal.feePolicyVersion,
      currency: WALLET_CURRENCY,
      availableBalanceBefore: availableBefore,
      availableBalanceAfter: availableAfter,
      pendingWithdrawalBefore: pendingBefore,
      pendingWithdrawalAfter: pendingAfter,
      reason: asNonEmptyString(reason) ?? "Withdrawal funds returned to wallet.",
      createdByAdminId: asNonEmptyString(adminId) ?? null,
      createdAt: now,
    });

    if (dailyRef != null && dailySnapshot?.exists) {
      const dailyData = dailySnapshot.data() ?? {};
      const dailyAmount = (dailyData.amount ?? 0);
      if (Number.isSafeInteger(dailyAmount) && dailyAmount >= withdrawal.amount) {
        transaction.set(
          dailyRef,
          {
            amount: dailyAmount - withdrawal.amount,
            updatedAt: now,
          },
          { merge: true }
        );
      }
    }

    return {
      alreadyReversed: false,
      withdrawal: {
        ...withdrawal,
        status: "failed",
        failureReason: safeFailureReason,
        reviewReason: null,
        flutterwaveStatus: asNonEmptyString(providerStatus) ?? withdrawal.flutterwaveStatus,
        flutterwaveTransferId:
          asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
        reversedAt: now,
        fundsReturnedAt: now,
        closedAt: now,
        closedByAdminId: asNonEmptyString(adminId) ?? null,
      },
      activeWithdrawalMarkerMismatch,
    };
  }

  async function applyFinalizedWithdrawalReversalInTransaction({
    transaction,
    withdrawal,
    attempt,
    attemptRef,
    providerStatus,
    providerTransferId,
    providerAmountNormalization,
    failureReason = null,
  } = {}) {
    const walletDocumentRef = walletRef(withdrawal.driverId);
    const ledgerDocumentRef = ledgerRef(
      `ledger_${withdrawal.withdrawalId}_provider_reversal`
    );
    const safeDayKey = asNonEmptyString(withdrawal.dayKey);
    const dailyRef =
      safeDayKey == null
        ? null
        : withdrawalDailyLimitRef({
            driverId: withdrawal.driverId,
            dayKey: safeDayKey,
          });
    const [walletSnapshot, reversalLedgerSnapshot, dailySnapshot] = await Promise.all([
      transaction.get(walletDocumentRef),
      transaction.get(ledgerDocumentRef),
      dailyRef == null ? Promise.resolve(null) : transaction.get(dailyRef),
    ]);
    if (reversalLedgerSnapshot.exists) {
      return { alreadyReversed: true, withdrawal };
    }

    const walletData = walletSnapshot.data();
    const before = requireProjection(withdrawal.driverId, walletData);
    const availableBefore = before.availableKobo / 100;
    const totalWithdrawnBefore = (walletData.totalWithdrawn ?? 0);
    const availableAfterCandidate = money.addWholeNaira(availableBefore, withdrawal.amount);
    if (
      !Number.isSafeInteger(availableBefore) ||
      availableBefore < 0 ||
      !Number.isSafeInteger(availableAfterCandidate) ||
      !Number.isSafeInteger(totalWithdrawnBefore) ||
      totalWithdrawnBefore < withdrawal.netAmount
    ) {
      const now = FieldValue.serverTimestamp();
      const reviewReason = "Finalized withdrawal accounting requires review.";
      const reviewCode = "FINALIZED_REVERSAL_ACCOUNTING_INVARIANT_BROKEN";
      const withdrawalUpdate = {
        status: "review_required",
        reviewReason,
        reviewCode,
        reviewSource: "wallet_store",
        flutterwaveStatus: asNonEmptyString(providerStatus) ?? "reversed",
        updatedAt: now,
      };
      transaction.set(withdrawalRef(withdrawal.withdrawalId), withdrawalUpdate, {
        merge: true,
      });
      writeWithdrawalProjection(transaction, withdrawal, withdrawalUpdate, now);
      if (attemptRef != null) {
        transaction.set(
          attemptRef,
          {
            status: "review_required",
            reviewReason,
            reviewCode,
            reviewSource: "wallet_store",
            providerStatus: asNonEmptyString(providerStatus) ?? "reversed",
            updatedAt: now,
          },
          { merge: true }
        );
      }
      return {
        alreadyReversed: false,
        blockedReviewRequired: true,
        withdrawal: {
          ...withdrawal,
          status: "review_required",
          reviewReason,
          reviewCode,
        },
      };
    }

    const now = FieldValue.serverTimestamp();
    const totalWithdrawnAfter = money.subtractWholeNaira(totalWithdrawnBefore, withdrawal.netAmount);
    const safeFailureReason =
      asNonEmptyString(failureReason) ??
      "Flutterwave reversed the completed transfer. Funds were returned to the wallet.";

    const grossMinor = money.wholeNairaToKobo(withdrawal.amount);
    const netMinor = money.wholeNairaToKobo(withdrawal.netAmount);
    const feeMinor = money.wholeNairaToKobo(withdrawal.feeAmount);
    const entries = [
      {
        accountId: buildFlutterwaveClearingAccountId(),
        accountType: "asset",
        ownerType: "provider",
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        debitMinor: netMinor,
        creditMinor: 0,
        currency: WALLET_CURRENCY,
      },
      {
        accountId: buildUserAvailableLiabilityAccountId(withdrawal.driverId),
        accountType: "liability",
        ownerType: "user",
        userId: withdrawal.driverId,
        debitMinor: 0,
        creditMinor: grossMinor,
        currency: WALLET_CURRENCY,
      },
    ];
    if (feeMinor > 0) {
      entries.push({
        accountId: buildPlatformFeeRevenueAccountId("withdrawal_fee"),
        accountType: "revenue",
        ownerType: "platform",
        ownerId: "platform",
        debitMinor: feeMinor,
        creditMinor: 0,
        currency: WALLET_CURRENCY,
      });
    }
    const posting = await postAccountingJournalInTransaction({
      transaction,
      journal: {
        journalId: `${withdrawal.withdrawalId}_provider_reversal`,
        sourceType: "wallet_withdrawal_provider_reversal",
        sourceId: withdrawal.withdrawalId,
        idempotencyKey: `${withdrawal.withdrawalId}_provider_reversal`,
        currency: WALLET_CURRENCY,
        description: "Completed driver withdrawal reversed by provider",
        metadata: {
          providerAmountNormalization,
          driverId: withdrawal.driverId,
          providerTransferId:
            asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
          providerReference: attempt?.providerReference ?? withdrawal.flutterwaveReference,
          grossAmount: withdrawal.amount,
          feeAmount: withdrawal.feeAmount,
          netAmount: withdrawal.netAmount,
          feePolicyVersion: withdrawal.feePolicyVersion,
        },
      },
      entries,
    });
    const projection = projectJournal(withdrawal.driverId, before, posting);
    const availableAfter = projection.fields.availableBalance;

    transaction.set(
      walletDocumentRef,
      {
        ...projection.fields,
        totalWithdrawn: totalWithdrawnAfter,
        currency: WALLET_CURRENCY,
        updatedAt: now,
      },
      { merge: true }
    );
    transaction.set(
      attemptRef,
      {
        status: "failed",
        providerStatus: asNonEmptyString(providerStatus) ?? "reversed",
        providerTransferId:
          asNonEmptyString(providerTransferId) ?? attempt.providerTransferId,
        failureReason: safeFailureReason,
        verifiedAt: now,
        terminalAt: now,
        updatedAt: now,
      },
      { merge: true }
    );
    const withdrawalUpdate = {
      status: "reversed",
      flutterwaveStatus: asNonEmptyString(providerStatus) ?? "reversed",
      flutterwaveTransferId:
        asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
      failureReason: safeFailureReason,
      reviewReason: null,
      reversedAt: now,
      fundsReturnedAt: now,
      closedAt: now,
      updatedAt: now,
    };
    transaction.set(withdrawalRef(withdrawal.withdrawalId), withdrawalUpdate, {
      merge: true,
    });
    writeWithdrawalProjection(transaction, withdrawal, withdrawalUpdate, now);
    transaction.create(ledgerDocumentRef, {
      ...projection.ledger,
      ledgerId: ledgerDocumentRef.path.split("/").pop(),
      userId: withdrawal.driverId,
      withdrawalId: withdrawal.withdrawalId,
      type: "withdrawal_provider_reversal",
      direction: "credit_available",
      amount: withdrawal.amount,
      grossAmount: withdrawal.amount,
      feeAmount: withdrawal.feeAmount,
      netAmount: withdrawal.netAmount,
      feeRecognized: false,
      feePolicyVersion: withdrawal.feePolicyVersion,
      currency: WALLET_CURRENCY,
      availableBalanceBefore: availableBefore,
      availableBalanceAfter: availableAfter,
      reason: safeFailureReason,
      createdAt: now,
    });
    if (dailyRef != null && dailySnapshot?.exists) {
      const dailyAmount = Number(dailySnapshot.data()?.amount ?? 0);
      if (Number.isSafeInteger(dailyAmount) && dailyAmount >= withdrawal.amount) {
        transaction.set(
          dailyRef,
          {
            amount: dailyAmount - withdrawal.amount,
            updatedAt: now,
          },
          { merge: true }
        );
      }
    }

    return {
      alreadyReversed: false,
      withdrawal: {
        ...withdrawal,
        status: "reversed",
        failureReason: safeFailureReason,
        reversedAt: now,
        fundsReturnedAt: now,
      },
    };
  }

  async function getWallet(userId) {
    const snapshot = await walletRef(userId).get();
    return serializeWallet(snapshot);
  }

  async function getAdminWalletFinancialSummary() {
    const validWalletAggregate = (role) =>
      wallets
        .where("role", "==", role)
        .where("currency", "==", WALLET_CURRENCY)
        .where("availableBalance", ">=", 0)
        .where("availableBalance", "<=", Number.MAX_SAFE_INTEGER)
        .aggregate({
          availableBalance: AggregateField.sum("availableBalance"),
          walletCount: AggregateField.count(),
        });
    const allWalletsAggregate = wallets.aggregate({
      walletCount: AggregateField.count(),
    });

    return firestore.runTransaction(
      async (transaction) => {
        const [allSnapshot, userSnapshot, driverSnapshot] = await Promise.all([
          transaction.get(allWalletsAggregate),
          transaction.get(validWalletAggregate("student")),
          transaction.get(validWalletAggregate("rider")),
        ]);
        const allData = allSnapshot.data();
        const userData = userSnapshot.data();
        const driverData = driverSnapshot.data();
        const values = {
          allWalletCount: Number(allData.walletCount ?? 0),
          userWalletCount: Number(userData.walletCount ?? 0),
          driverWalletCount: Number(driverData.walletCount ?? 0),
          userWalletBalance: Number(userData.availableBalance ?? 0),
          driverWalletBalance: Number(driverData.availableBalance ?? 0),
        };
        for (const [field, value] of Object.entries(values)) {
          if (!Number.isSafeInteger(value) || value < 0) {
            const error = new Error(`Wallet summary ${field} is invalid.`);
            error.code = "wallet/summary-data-invalid";
            throw error;
          }
        }

        const totalLiability =
          values.userWalletBalance + values.driverWalletBalance;
        const includedWalletCount =
          values.userWalletCount + values.driverWalletCount;
        const excludedWalletCount =
          values.allWalletCount - includedWalletCount;
        if (
          !Number.isSafeInteger(totalLiability) ||
          totalLiability < 0 ||
          !Number.isSafeInteger(excludedWalletCount) ||
          excludedWalletCount < 0
        ) {
          const error = new Error("Wallet summary totals are invalid.");
          error.code = "wallet/summary-data-invalid";
          throw error;
        }

        return {
          currency: WALLET_CURRENCY,
          userWalletBalance: values.userWalletBalance,
          driverWalletBalance: values.driverWalletBalance,
          totalLiability,
          userWalletCount: values.userWalletCount,
          driverWalletCount: values.driverWalletCount,
          excludedWalletCount,
          complete: excludedWalletCount === 0,
          calculatedAt: userSnapshot.readTime.toMillis(),
        };
      },
      { readOnly: true }
    );
  }

  async function ensureWallet({ userId, role } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const ref = walletRef(normalizedUserId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (snapshot.exists) {
        const nextRole = normalizeUserRole(role);
        if (nextRole != null && snapshot.data()?.role !== nextRole) {
          transaction.set(
            ref,
            {
              role: nextRole,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
        return;
      }

      await provisionWalletInTransaction({ firestore, transaction, walletRef: ref, userId: normalizedUserId, role, seal: getSeal() });
    });

    return getWallet(normalizedUserId);
  }

  async function createPendingDeposit({
    txId,
    userId,
    role,
    amount,
    txRef,
    paymentLink = null,
    source = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const walletDocumentRef = walletRef(normalizedUserId);
    const depositRef = transactionRef(normalizedTxId);
    const deposit = buildPendingDepositTransaction({
      txId: normalizedTxId,
      userId: normalizedUserId,
      amount,
      txRef,
      paymentLink,
      source,
    });

    await firestore.runTransaction(async (transaction) => {
      const existingDeposit = await transaction.get(depositRef);
      if (existingDeposit.exists) {
        const error = new Error("Deposit transaction already exists.");
        error.code = "wallet/deposit-exists";
        throw error;
      }

      const walletSnapshot = await transaction.get(walletDocumentRef);
      if (!walletSnapshot.exists) {
        await provisionWalletInTransaction({ firestore, transaction, walletRef: walletDocumentRef,
          userId: normalizedUserId, role, seal: getSeal() });
      } else {
        assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
        const nextRole = normalizeUserRole(role);
        if (nextRole != null && walletSnapshot.data()?.role !== nextRole) {
          transaction.set(
            walletDocumentRef,
            {
              role: nextRole,
              updatedAt: FieldValue.serverTimestamp(),
            },
            { merge: true }
          );
        }
      }

      transaction.create(depositRef, deposit);
    });

    return deposit;
  }

  async function setDepositPaymentLink({ txId, userId, txRef, paymentLink } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedTxRef = requireNonEmptyString(txRef, "txRef");
    const normalizedPaymentLink = requireNonEmptyString(paymentLink, "paymentLink");
    const depositRef = transactionRef(normalizedTxId);

    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(depositRef);
      if (!snapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const deposit = snapshot.data() ?? {};
      if (deposit.userId !== normalizedUserId || deposit.txRef !== normalizedTxRef) {
        throw new Error("Deposit transaction mismatch.");
      }
      if (deposit.type !== "deposit" || deposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit transaction.");
      }
      if (deposit.credited === true || deposit.status !== "pending") {
        throw new Error("Deposit transaction is not pending.");
      }

      transaction.update(depositRef, {
        paymentLink: normalizedPaymentLink,
        updatedAt: FieldValue.serverTimestamp(),
      });
    });
  }

  async function findDepositByTxRef(txRef) {
    const normalizedTxRef = requireNonEmptyString(txRef, "txRef");
    const snapshot = await transactions.where("txRef", "==", normalizedTxRef).limit(1).get();
    if (snapshot.empty) return null;
    return serializeDeposit(snapshot.docs[0]);
  }

  function adminDepositQuery({
    bucket = null,
    userId = null,
    from = null,
    to = null,
  } = {}) {
    let query = transactions
      .where("type", "==", "deposit")
      .where("provider", "==", WALLET_PROVIDER_FLUTTERWAVE);
    if (bucket != null) {
      if (!ADMIN_DEPOSIT_BUCKET_VALUES.includes(bucket)) {
        const error = new Error("Invalid deposit resolution bucket.");
        error.code = "wallet/invalid-admin-filter";
        throw error;
      }
      query = query.where("adminResolutionBucket", "==", bucket);
    }
    if (userId != null) {
      query = query.where("userId", "==", requireNonEmptyString(userId, "userId"));
    }
    if (from != null) query = query.where("createdAt", ">=", from);
    if (to != null) query = query.where("createdAt", "<=", to);
    return query;
  }

  async function listAdminDepositsPage({
    limit = ADMIN_LIST_DEFAULT_LIMIT,
    cursor = null,
    bucket = null,
    userId = null,
    from = null,
    to = null,
  } = {}) {
    const safeLimit = safeAdminListLimit(limit);
    let query = adminDepositQuery({ bucket, userId, from, to })
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc");
    const decodedCursor = decodeAdminListCursor(cursor);
    if (decodedCursor != null) {
      query = query.startAfter(decodedCursor.createdAt, decodedCursor.id);
    }
    const snapshot = await query.limit(safeLimit + 1).get();
    const hasMore = snapshot.docs.length > safeLimit;
    const pageDocs = snapshot.docs.slice(0, safeLimit);
    return {
      records: pageDocs.map((doc) => serializeDeposit(doc)).filter(Boolean),
      pageInfo: {
        limit: safeLimit,
        hasMore,
        nextCursor:
          hasMore && pageDocs.length > 0
            ? encodeAdminListCursor(pageDocs[pageDocs.length - 1])
            : null,
      },
    };
  }

  async function listAdminDeposits(options = {}) {
    const page = await listAdminDepositsPage(options);
    return page.records;
  }

  async function countQuery(query) {
    const snapshot = await query.count().get();
    return Number(snapshot.data()?.count ?? 0);
  }

  async function getAdminDepositSummary({
    userId = null,
    from = null,
    to = null,
  } = {}) {
    const baseOptions = { userId, from, to };
    const [total, ...counts] = await Promise.all([
      countQuery(adminDepositQuery(baseOptions)),
      ...ADMIN_DEPOSIT_BUCKET_VALUES.map((bucket) =>
        countQuery(adminDepositQuery({ ...baseOptions, bucket }))
      ),
    ]);
    const checks = Object.fromEntries(
      ADMIN_DEPOSIT_BUCKET_VALUES.map((bucket, index) => [
        bucket,
        counts[index],
      ])
    );
    return {
      total,
      checks,
      classificationPending: Math.max(
        0,
        total - counts.reduce((sum, count) => sum + count, 0)
      ),
    };
  }

  async function findAdminDeposits(search, { limit = ADMIN_LIST_DEFAULT_LIMIT } = {}) {
    const normalizedSearch = requireNonEmptyString(search, "search");
    const safeLimit = safeAdminListLimit(limit);
    const [direct, byReference, byUser] = await Promise.all([
      transactionRef(normalizedSearch).get(),
      transactions.where("txRef", "==", normalizedSearch).limit(safeLimit).get(),
      adminDepositQuery({ userId: normalizedSearch }).limit(safeLimit).get(),
    ]);
    const snapshots = [direct, ...byReference.docs, ...byUser.docs];
    const records = new Map();
    for (const snapshot of snapshots) {
      const deposit = serializeDeposit(snapshot);
      if (
        deposit?.type === "deposit" &&
        deposit.provider === WALLET_PROVIDER_FLUTTERWAVE
      ) {
        records.set(deposit.txId, deposit);
      }
    }
    return Array.from(records.values())
      .sort(
        (left, right) =>
          (timestampToMillis(right.createdAt) ?? 0) -
          (timestampToMillis(left.createdAt) ?? 0)
      )
      .slice(0, safeLimit);
  }

  async function getDepositForAdmin(txId) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const snapshot = await transactionRef(normalizedTxId).get();
    const deposit = serializeDeposit(snapshot);
    if (
      !deposit ||
      deposit.type !== "deposit" ||
      deposit.provider !== WALLET_PROVIDER_FLUTTERWAVE
    ) {
      return null;
    }
    return deposit;
  }

  async function getDepositLedgerForAdmin(txId) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const snapshot = await ledgerRef(`ledger_${normalizedTxId}`).get();
    if (!snapshot.exists) return null;
    const data = snapshot.data() ?? {};
    return {
      ledgerId: data.ledgerId ?? snapshot.id,
      userId: data.userId ?? null,
      walletTransactionId: data.walletTransactionId ?? normalizedTxId,
      type: data.type ?? null,
      amount: Number(data.amount ?? 0),
      grossAmount:
        data.grossAmount == null ? null : Number(data.grossAmount),
      commissionAmount:
        data.commissionAmount == null ? null : Number(data.commissionAmount),
      creditedAmount:
        data.creditedAmount == null ? null : Number(data.creditedAmount),
      currency: data.currency ?? WALLET_CURRENCY,
      balanceBefore:
        data.balanceBefore == null ? null : Number(data.balanceBefore),
      balanceAfter:
        data.balanceAfter == null ? null : Number(data.balanceAfter),
      provider: data.provider ?? null,
      flutterwaveTransactionId: data.flutterwaveTransactionId ?? null,
      createdAt: data.createdAt ?? null,
    };
  }

  async function recordDepositProviderVerification({
    txId,
    providerStatus,
    flutterwaveTransactionId = null,
    providerAmount = null,
    providerPrincipalNgn = null,
    providerFeeNgn = null,
    providerCurrency = null,
    providerTxRef = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedProviderStatus = requireNonEmptyString(
      providerStatus,
      "providerStatus"
    ).toLowerCase();
    const ref = transactionRef(normalizedTxId);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) throw new Error("Deposit transaction not found.");
      const current = snapshot.data() ?? {};
      const update = {
        providerStatus: normalizedProviderStatus,
        providerPrincipalNgn,
        providerFeeNgn,
        flutterwaveTransactionId,
        providerAmount:
          providerAmount == null || !Number.isFinite(Number(providerAmount))
            ? null
            : Number(providerAmount),
        providerCurrency: asNonEmptyString(providerCurrency),
        providerTxRef: asNonEmptyString(providerTxRef),
        lastProviderVerifiedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };
      update.adminResolutionBucket = deriveAdminDepositBucket({
        ...current,
        ...update,
      });
      transaction.update(ref, update);
    });
  }

  async function listPendingDepositsForReconciliation({ olderThan, limit = 25 } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }

    const snapshot = await transactions
      .where("type", "==", "deposit")
      .where("provider", "==", WALLET_PROVIDER_FLUTTERWAVE)
      .where("source", "==", "wallet_screen")
      .where("status", "==", "pending")
      .where("credited", "==", false)
      .where("createdAt", "<=", cutoff)
      .orderBy("createdAt", "asc")
      .limit(safeLimit)
      .get();

    return snapshot.docs.map((doc) => serializeDeposit(doc)).filter(Boolean);
  }

  async function updateDepositConfirmationStatus({
    txId,
    status,
    flutterwaveTransactionId = null,
    failureReason = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedStatus = requireNonEmptyString(status, "status");
    const depositRef = transactionRef(normalizedTxId);
    const now = FieldValue.serverTimestamp();
    const update = {
      status: normalizedStatus,
      flutterwaveTransactionId,
      failureReason,
      updatedAt: now,
      adminResolutionBucket:
        normalizedStatus === "review_required"
          ? ADMIN_DEPOSIT_BUCKETS.UNSAFE_TO_AUTO_CREDIT
          : normalizedStatus === "verified"
            ? ADMIN_DEPOSIT_BUCKETS.PROVIDER_CONFIRMED_NOT_CREDITED
            : ADMIN_DEPOSIT_BUCKETS.USER_DID_NOT_COMPLETE,
    };

    if (normalizedStatus === "verified") {
      update.verifiedAt = now;
      update.failedAt = null;
    } else if (normalizedStatus === "failed" || normalizedStatus === "review_required") {
      update.failedAt = now;
    }

    await depositRef.update(update);
  }

  async function markDepositAbandoned({ txId, failureReason } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const reason =
      asNonEmptyString(failureReason) ??
      "Deposit remained pending past the reconciliation window.";
    const depositRef = transactionRef(normalizedTxId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(depositRef);
      if (!snapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const deposit = snapshot.data() ?? {};
      if (deposit.type !== "deposit" || deposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit transaction.");
      }

      const currentStatus = deposit.status ?? null;
      const credited = deposit.credited === true;
      if (credited || currentStatus === "successful") {
        return {
          abandoned: false,
          txId: normalizedTxId,
          status: currentStatus,
          credited,
          reason: "already_finalized",
        };
      }

      if (currentStatus !== "pending") {
        return {
          abandoned: false,
          txId: normalizedTxId,
          status: currentStatus,
          credited,
          reason: "not_pending",
        };
      }

      const now = FieldValue.serverTimestamp();
      transaction.update(depositRef, {
        status: "abandoned",
        credited: false,
        adminResolutionBucket:
          ADMIN_DEPOSIT_BUCKETS.USER_DID_NOT_COMPLETE,
        failureReason: reason,
        failedAt: now,
        abandonedAt: now,
        updatedAt: now,
      });

      return {
        abandoned: true,
        txId: normalizedTxId,
        status: "abandoned",
        credited: false,
      };
    });
  }

  async function creditVerifiedDeposit({
    txId,
    flutterwaveTransactionId = null,
    creditedPrincipalAmount = null,
    fundingIntentId = null,
    normalization = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const depositRef = transactionRef(normalizedTxId);
    const ledgerId = `ledger_${normalizedTxId}`;
    const ledgerDocumentRef = ledgerRef(ledgerId);

    const result = await firestore.runTransaction(async (transaction) => {
      const depositSnapshot = await transaction.get(depositRef);
      if (!depositSnapshot.exists) {
        throw new Error("Deposit transaction not found.");
      }

      const freshDeposit = depositSnapshot.data() ?? {};
      if (freshDeposit.type !== "deposit" || freshDeposit.direction !== "credit") {
        throw new Error("Invalid deposit transaction.");
      }
      if (freshDeposit.provider !== WALLET_PROVIDER_FLUTTERWAVE) {
        throw new Error("Invalid deposit provider.");
      }
      if (freshDeposit.currency !== WALLET_CURRENCY) {
        throw new Error("Invalid deposit currency.");
      }

      const userId = requireNonEmptyString(freshDeposit.userId, "deposit.userId");
      const providerTransactionClaimRef =
        flutterwaveTransactionId == null
          ? null
          : depositProviderTransactionClaimRef(flutterwaveTransactionId);
      const providerTransactionClaimSnapshot = providerTransactionClaimRef
        ? await transaction.get(providerTransactionClaimRef)
        : null;
      if (
        providerTransactionClaimSnapshot?.exists &&
        providerTransactionClaimSnapshot.data()?.walletTransactionId !== normalizedTxId
      ) {
        const error = new Error(
          "Flutterwave transaction is already assigned to another deposit."
        );
        error.code = "wallet/provider-transaction-conflict";
        throw error;
      }

      const actualPrincipal = creditedPrincipalAmount;
      const normalizedFundingIntentId = asNonEmptyString(fundingIntentId);
      const storedFundingIntentId = asNonEmptyString(freshDeposit.fundingIntentId);
      if ((storedFundingIntentId != null || actualPrincipal != null) &&
          normalizedFundingIntentId !== storedFundingIntentId) {
        const error = new Error("Verified deposit principal is not bound to this funding intent.");
        error.code = "wallet/funding-intent-mismatch";
        throw error;
      }
      const fundingIntentRef = normalizedFundingIntentId == null ? null :
        firestore.collection(FUNDING_INTENTS_COLLECTION).doc(normalizedFundingIntentId);
      const fundingIntentSnapshot = fundingIntentRef ? await transaction.get(fundingIntentRef) : null;
      if (fundingIntentRef && (!fundingIntentSnapshot.exists ||
          fundingIntentSnapshot.data()?.userId !== userId ||
          fundingIntentSnapshot.data()?.depositId !== normalizedTxId)) {
        const error = new Error("Verified deposit is not bound to a valid funding intent.");
        error.code = "wallet/funding-intent-binding-invalid";
        throw error;
      }
      const acceptedNormalization = normalization ?? freshDeposit.normalization;
      const normalizedMoney = acceptedNormalization == null
        ? money.normalizeFunding(String(actualPrincipal ?? freshDeposit.amount))
        : money.validateFundingNormalization(acceptedNormalization);
      const grossAmountKobo = normalizedMoney.principal.amountKobo;
      const providerFeeKobo = normalizedMoney.providerFees.amountKobo;
      const grossAmount = money.floorNaira(grossAmountKobo);
      const commissionRateBps = normalizeCommissionRateBps(freshDeposit.commissionRateBps ?? 0);
      const commissionAmount = money.fromBigInt(BigInt(grossAmountKobo) * BigInt(commissionRateBps) / 1000000n);
      const digiCampFeeKobo = money.wholeNairaToKobo(commissionAmount);
      const netDepositKobo = money.subtract(grossAmountKobo, digiCampFeeKobo);
      if (netDepositKobo <= 0) throw new Error("Net deposit must be positive.");
      const commissionCurrency = WALLET_CURRENCY;
      const remainderDocumentRef = firestore.collection("permanent_funding_remainders").doc(userId);
      const remainderSnapshot = await transaction.get(remainderDocumentRef);
      const walletDocumentRef = walletRef(userId);
      const walletSnapshot = await transaction.get(walletDocumentRef);

      const now = FieldValue.serverTimestamp();
      const walletData = walletSnapshot.data();
      const remainderBeforeKobo = freshDeposit.credited === true
        ? freshDeposit.remainderBeforeKobo ?? 0 : remainderSnapshot.data()?.amountKobo ?? 0;
      let before;
      if (freshDeposit.credited !== true) {
        try {
          before = requireProjection(userId, walletData, { fractionalMirror: remainderBeforeKobo });
        } catch (error) {
          if (flutterwaveTransactionId == null) throw error;
          return retainProviderEvidence({ firestore, transaction, uid: userId, kind: "deposit",
            identity: [normalizedTxId, String(flutterwaveTransactionId)], error,
            input: { txId: normalizedTxId, flutterwaveTransactionId, creditedPrincipalAmount: actualPrincipal,
              normalization: normalizedMoney, fundingIntentId: normalizedFundingIntentId },
          });
        }
        assertWalletMutationsAllowed(walletData);
      }
      const combinedKobo = money.add(money.kobo(remainderBeforeKobo), netDepositKobo);
      const creditedAmount = money.floorNaira(combinedKobo);
      const remainderAfterKobo = combinedKobo % 100;
      const exactAmounts = { grossAmountKobo, digiCampFeeKobo, netDepositKobo,
        providerFeeKobo, remainderBeforeKobo, remainderAfterKobo, normalization: normalizedMoney };
      const storedCreditedAmount = freshDeposit.creditedAmount;
      if (freshDeposit.credited === true && storedCreditedAmount != null) {
        money.wholeNairaToKobo(storedCreditedAmount);
      }
      const authoritativeCreditedAmount =
        freshDeposit.credited === true &&
        Number.isInteger(storedCreditedAmount) &&
        storedCreditedAmount >= 0
          ? storedCreditedAmount
          : creditedAmount;
      const fundingCreditedUpdate = fundingIntentRef
        ? {
            status: "CREDITED",
            initiationState: "COMPLETE",
            providerStatus: "successful",
            providerTransactionId: flutterwaveTransactionId,
            creditedAmount: authoritativeCreditedAmount,
            grossAmountKobo: freshDeposit.credited ? freshDeposit.grossAmountKobo ?? grossAmountKobo : grossAmountKobo,
            digiCampFeeKobo: freshDeposit.credited ? freshDeposit.digiCampFeeKobo ?? digiCampFeeKobo : digiCampFeeKobo,
            netDepositKobo: freshDeposit.credited ? freshDeposit.netDepositKobo ?? netDepositKobo : netDepositKobo,
            remainderBeforeKobo: freshDeposit.credited ? freshDeposit.remainderBeforeKobo ?? remainderBeforeKobo : remainderBeforeKobo,
            remainderAfterKobo: freshDeposit.credited ? freshDeposit.remainderAfterKobo ?? remainderAfterKobo : remainderAfterKobo,
            creditedAt: now,
            lastProviderVerifiedAt: now,
            nextVerificationAt: null,
            creationLeaseOwner: null,
            creationLeaseExpiresAt: null,
            reconciliationLeaseOwner: null,
            reconciliationLeaseExpiresAt: null,
            reviewReason: null,
            failureCode: null,
            failureReason: null,
            updatedAt: now,
          }
        : null;

      if (freshDeposit.credited === true) {
        if (flutterwaveTransactionId != null && freshDeposit.flutterwaveTransactionId != null &&
            String(flutterwaveTransactionId) !== String(freshDeposit.flutterwaveTransactionId)) {
          const error = new Error("Provider transaction conflicts with the committed deposit.");
          error.code = "wallet/provider-transaction-conflict";
          throw error;
        }
        if (freshDeposit.normalization &&
            JSON.stringify(money.validateFundingNormalization(freshDeposit.normalization)) !== JSON.stringify(normalizedMoney)) {
          const error = new Error("Provider evidence conflicts with the committed deposit.");
          error.code = "wallet/provider-transaction-conflict";
          throw error;
        }

        const currentBalance = Number(walletSnapshot.data()?.availableBalance ?? 0);
        if (providerTransactionClaimRef && !providerTransactionClaimSnapshot.exists) {
          transaction.create(providerTransactionClaimRef, {
            provider: WALLET_PROVIDER_FLUTTERWAVE,
            providerTransactionId: flutterwaveTransactionId,
            walletTransactionId: normalizedTxId,
            fundingIntentId: normalizedFundingIntentId,
            userId,
            createdAt: now,
          });
        }
        if (fundingIntentRef && fundingCreditedUpdate) {
          transaction.update(fundingIntentRef, fundingCreditedUpdate);
          transaction.set(
            depositRef,
            {
              fundingStatus: "CREDITED",
              updatedAt: now,
            },
            { merge: true }
          );
        }
        return {
          alreadyCredited: true,
          creditedAmount: authoritativeCreditedAmount,
          grossAmount: freshDeposit.grossAmount ?? grossAmount,
          commissionAmount: freshDeposit.commissionAmount ?? commissionAmount,
          grossAmountKobo: freshDeposit.grossAmountKobo,
          digiCampFeeKobo: freshDeposit.digiCampFeeKobo,
          netDepositKobo: freshDeposit.netDepositKobo,
          providerFeeKobo: freshDeposit.providerFeeKobo,
          remainderBeforeKobo: freshDeposit.remainderBeforeKobo,
          remainderAfterKobo: freshDeposit.remainderAfterKobo,
          normalization: freshDeposit.normalization,
          walletBalance: currentBalance,
          balanceBefore: currentBalance,
          balanceAfter: currentBalance,
          ledgerId,
        };
      }

      const posting = await postAccountingJournalInTransaction({
        transaction,
        journal: {
          journalId: "deposit_" + normalizedTxId,
          sourceType: "wallet_deposit_credit",
          sourceId: normalizedTxId,
          idempotencyKey: "deposit_" + normalizedTxId,
          currency: WALLET_CURRENCY,
          metadata: {
            providerTransactionId: flutterwaveTransactionId == null ? null : String(flutterwaveTransactionId),
            providerReference: freshDeposit.providerTxRef ?? freshDeposit.txRef ?? null,
            fundingIntentId: normalizedFundingIntentId,
            ...exactAmounts,
          },
        },
        entries: [
          ...(grossAmountKobo === providerFeeKobo ? [] : [{
            accountId: buildFlutterwaveClearingAccountId(), accountType: "asset",
            ownerType: "provider", provider: WALLET_PROVIDER_FLUTTERWAVE,
            currency: WALLET_CURRENCY, debitMinor: money.subtract(grossAmountKobo, providerFeeKobo),
          }]),
          ...(providerFeeKobo === 0 ? [] : [{
            accountId: "expense:provider:flutterwave:funding_fee:NGN", accountType: "expense",
            ownerType: "platform", ownerId: "platform", currency: WALLET_CURRENCY, debitMinor: providerFeeKobo,
          }]),
          ...(creditedAmount === 0 ? [] : [userAccountingLine(buildUserAvailableLiabilityAccountId(userId),
            userId, 0, money.wholeNairaToKobo(creditedAmount))]),
          ...(remainderAfterKobo === remainderBeforeKobo ? [] : [
            userAccountingLine(buildUserFractionalLiabilityAccountId(userId), userId,
              Math.max(remainderBeforeKobo - remainderAfterKobo, 0),
              Math.max(remainderAfterKobo - remainderBeforeKobo, 0)),
          ]),
          ...(commissionAmount === 0 ? [] : [
            platformAccountingLine(buildPlatformFeeRevenueAccountId("deposit_fee"), "revenue", 0, digiCampFeeKobo),
          ]),
        ],
      });

      if (providerTransactionClaimRef && !providerTransactionClaimSnapshot.exists) {
        transaction.create(providerTransactionClaimRef, {
          provider: WALLET_PROVIDER_FLUTTERWAVE,
          providerTransactionId: flutterwaveTransactionId,
          walletTransactionId: normalizedTxId,
          fundingIntentId: normalizedFundingIntentId,
          userId,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      const projection = projectJournal(userId, before, posting);
      const balanceBefore = before.availableKobo / 100;
      const balanceAfter = projection.fields.availableBalance;
      transaction.set(walletDocumentRef, {
        ...projection.fields,
        totalDeposited: money.addWholeNaira(walletData.totalDeposited ?? 0, grossAmount),
        totalDepositFees: money.addWholeNaira(walletData.totalDepositFees ?? 0, commissionAmount),
        updatedAt: now,
      }, { merge: true });

      transaction.set(remainderDocumentRef, {
        uid: userId, currency: WALLET_CURRENCY, amountKobo: remainderAfterKobo, updatedAt: now,
        createdAt: remainderSnapshot.data()?.createdAt ?? now,
      }, { merge: true });

      transaction.update(depositRef, {
        ...exactAmounts,
        status: "successful",
        credited: true,
        adminResolutionBucket: ADMIN_DEPOSIT_BUCKETS.HEALTHY,
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        amount: grossAmount,
        settledAmount: grossAmount,
        requestedAmount: Number(
          freshDeposit.requestedAmount ?? freshDeposit.amount ?? grossAmount
        ),
        commissionCurrency,
        flutterwaveTransactionId,
        verifiedAt: now,
        creditedAt: now,
        updatedAt: now,
        failedAt: null,
        failureReason: null,
        ...(fundingIntentRef ? { fundingStatus: "CREDITED" } : {}),
      });

      if (fundingIntentRef && fundingCreditedUpdate) {
        transaction.update(fundingIntentRef, fundingCreditedUpdate);
      }

      transaction.create(ledgerDocumentRef, {
        ...projection.ledger,
        ...exactAmounts,
        ledgerId,
        userId,
        walletTransactionId: normalizedTxId,
        type: "deposit",
        amount: creditedAmount,
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
        currency: WALLET_CURRENCY,
        balanceBefore,
        balanceAfter,
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        flutterwaveTransactionId,
        createdAt: now,
      });

      return {
        alreadyCredited: false,
        ...exactAmounts,
        walletBalance: balanceAfter,
        balanceBefore,
        balanceAfter,
        grossAmount,
        commissionRateBps,
        commissionAmount,
        creditedAmount,
        commissionCurrency,
        ledgerId,
      };
    });
    return unwrapDeferredEvidence(result);
  }

  async function getUserProfile(userId) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const snapshot = await firestore.collection("users").doc(normalizedUserId).get();
    if (!snapshot.exists) return null;

    const data = snapshot.data() ?? {};
    return {
      name: asNonEmptyString(data.name),
      phone: asNonEmptyString(data.phone),
      role: normalizeUserRole(data.role),
      plateNumber: asNonEmptyString(data.plateNumber),
      vehicleLabel: asNonEmptyString(data.vehicleLabel),
      photoUrl: asNonEmptyString(data.photoUrl),
    };
  }

  async function getDriverPaymentProfile(driverId) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await driverPaymentProfileRef(normalizedDriverId).get();
    if (!snapshot.exists) return null;
    let profile = serializeDriverPaymentProfile(snapshot);
    if (profile?.paymentCode == null) {
      await ensureDriverPaymentCode({ driverId: normalizedDriverId });
      const refreshed = await driverPaymentProfileRef(normalizedDriverId).get();
      profile = serializeDriverPaymentProfile(refreshed);
    }
    return profile;
  }

  async function resolveDriverIdByPaymentCode(paymentCode) {
    const normalizedPaymentCode = normalizePaymentCode(paymentCode);
    const indexSnapshot = await driverPaymentCodeIndexRef(normalizedPaymentCode).get();
    if (!indexSnapshot.exists) return null;
    return asNonEmptyString(indexSnapshot.data()?.driverId);
  }

  async function ensureDriverPaymentProfile({
    driverId,
    displayName,
    vehicleLabel = null,
    plateNumber = null,
    photoUrl = null,
  } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedDisplayName = requireNonEmptyString(displayName, "displayName");
    const ref = driverPaymentProfileRef(normalizedDriverId);
    const walletDocumentRef = walletRef(normalizedDriverId);

    await firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      const now = FieldValue.serverTimestamp();
      const paymentCodePlan = await resolveDriverPaymentCodePlanForProfileTransaction({
        transaction,
        snapshot,
        now,
      });
      const baseProfile = omitUndefined({
        driverId: normalizedDriverId,
        displayName: normalizedDisplayName,
        vehicleLabel: asNonEmptyString(vehicleLabel),
        plateNumberLast4: getPlateNumberLast4(plateNumber),
        photoUrl: asNonEmptyString(photoUrl),
        updatedAt: now,
      });

      if (snapshot.exists) {
        transaction.set(ref, baseProfile, { merge: true });
      } else {
        transaction.create(ref, {
          ...baseProfile,
          isActive: true,
          canReceivePayment: true,
          createdAt: now,
        });
      }

      const indexDocument = {
        paymentCode: paymentCodePlan.paymentCode,
        driverId: normalizedDriverId,
        createdAt: paymentCodePlan.indexCreatedAt,
        updatedAt: now,
      };
      if (!paymentCodePlan.indexSnapshot.exists) {
        transaction.create(paymentCodePlan.indexRef, indexDocument);
      } else if (paymentCodePlan.indexSnapshot.data()?.driverId !== normalizedDriverId) {
        transaction.set(paymentCodePlan.indexRef, indexDocument);
      }

      transaction.set(
        ref,
        {
          paymentCode: paymentCodePlan.paymentCode,
          qrPayload: paymentCodePlan.qrPayload,
          updatedAt: now,
        },
        { merge: true }
      );
    });

    return getDriverPaymentProfile(normalizedDriverId);
  }


  async function resolveDriverPaymentCodePlanForProfileTransaction({
    transaction,
    snapshot,
    now,
  } = {}) {
    const profileData = snapshot?.data?.() ?? {};
    const existingCode = asNonEmptyString(profileData.paymentCode)?.toLowerCase() ?? null;
    if (existingCode != null) {
      const indexRef = driverPaymentCodeIndexRef(existingCode);
      const indexSnapshot = await transaction.get(indexRef);
      return {
        paymentCode: existingCode,
        qrPayload: buildDriverPaymentCodePayload(existingCode),
        indexRef,
        indexSnapshot,
        indexCreatedAt: profileData.createdAt ?? now,
      };
    }

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const candidate = createRandomPaymentCode();
      const indexRef = driverPaymentCodeIndexRef(candidate);
      const indexSnapshot = await transaction.get(indexRef);
      if (indexSnapshot.exists) continue;
      return {
        paymentCode: candidate,
        qrPayload: buildDriverPaymentCodePayload(candidate),
        indexRef,
        indexSnapshot,
        indexCreatedAt: now,
      };
    }

    throw new Error("Unable to allocate a unique payment code.");
  }

  async function createDriverBankAccount({
    bankAccountId,
    driverId,
    bankName,
    bankCode,
    encryptedAccountNumber,
    accountNumberLast4,
    accountName,
    isDefault = true,
  } = {}) {
    const normalizedBankAccountId = requireNonEmptyString(bankAccountId, "bankAccountId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedBankName = requireNonEmptyString(bankName, "bankName");
    const normalizedBankCode = requireNonEmptyString(bankCode, "bankCode");
    const normalizedEncryptedAccountNumber = requireNonEmptyString(
      encryptedAccountNumber,
      "encryptedAccountNumber"
    );
    const normalizedLast4 = requireNonEmptyString(accountNumberLast4, "accountNumberLast4");
    const normalizedAccountName = requireNonEmptyString(accountName, "accountName");
    const ref = driverBankAccountRef(normalizedBankAccountId);
    const walletDocumentRef = walletRef(normalizedDriverId);

    await firestore.runTransaction(async (transaction) => {
      const [existing, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      if (existing.exists) {
        const error = new Error("Driver bank account already exists.");
        error.code = "wallet/bank-account-exists";
        throw error;
      }

      const now = FieldValue.serverTimestamp();
      transaction.create(ref, {
        bankAccountId: normalizedBankAccountId,
        userId: normalizedDriverId,
        bankName: normalizedBankName,
        bankCode: normalizedBankCode,
        encryptedAccountNumber: normalizedEncryptedAccountNumber,
        accountNumberLast4: normalizedLast4,
        accountName: normalizedAccountName,
        isVerified: true,
        isDefault: isDefault === true,
        isDeleted: false,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
    });

    return getDriverBankAccount({
      driverId: normalizedDriverId,
      bankAccountId: normalizedBankAccountId,
    });
  }

  async function updateDriverBankAccount({
    bankAccountId,
    driverId,
    bankName,
    bankCode,
    encryptedAccountNumber,
    accountNumberLast4,
    accountName,
  } = {}) {
    const normalizedBankAccountId = requireNonEmptyString(bankAccountId, "bankAccountId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedBankName = requireNonEmptyString(bankName, "bankName");
    const normalizedBankCode = requireNonEmptyString(bankCode, "bankCode");
    const normalizedEncryptedAccountNumber = requireNonEmptyString(
      encryptedAccountNumber,
      "encryptedAccountNumber"
    );
    const normalizedLast4 = requireNonEmptyString(accountNumberLast4, "accountNumberLast4");
    const normalizedAccountName = requireNonEmptyString(accountName, "accountName");
    const ref = driverBankAccountRef(normalizedBankAccountId);
    const walletDocumentRef = walletRef(normalizedDriverId);

    await firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      const activeWithdrawalId = asNonEmptyString(walletSnapshot.data()?.activeWithdrawalId);
      if (activeWithdrawalId != null) {
        const activeWithdrawal = serializeWithdrawal(
          await transaction.get(withdrawalRef(activeWithdrawalId))
        );
        if (!activeWithdrawal || !isTerminalWithdrawal(activeWithdrawal)) {
          const error = new Error(
            "Bank accounts cannot be changed while a withdrawal is in progress."
          );
          error.code = "wallet/active-withdrawal-exists";
          throw error;
        }
      }
      const account = serializeDriverBankAccount(snapshot);
      if (!account || account.userId !== normalizedDriverId || account.isDeleted) {
        const error = new Error("Driver bank account not found.");
        error.code = "wallet/bank-account-not-found";
        throw error;
      }

      transaction.set(
        ref,
        {
          bankName: normalizedBankName,
          bankCode: normalizedBankCode,
          encryptedAccountNumber: normalizedEncryptedAccountNumber,
          accountNumberLast4: normalizedLast4,
          accountName: normalizedAccountName,
          isVerified: true,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });

    return getDriverBankAccount({
      driverId: normalizedDriverId,
      bankAccountId: normalizedBankAccountId,
    });
  }

  async function getDriverBankAccount({
    driverId,
    bankAccountId,
    includeSecret = false,
  } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await driverBankAccountRef(bankAccountId).get();
    const account = serializeDriverBankAccount(snapshot, { includeSecret });
    if (!account || account.userId !== normalizedDriverId || account.isDeleted) {
      return null;
    }
    return account;
  }

  async function listDriverBankAccounts(driverId) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await driverBankAccounts
      .where("userId", "==", normalizedDriverId)
      .where("isDeleted", "==", false)
      .get();
    return snapshot.docs
      .map((doc) => serializeDriverBankAccount(doc))
      .filter((account) => account && account.userId === normalizedDriverId);
  }

  async function deleteDriverBankAccount({ driverId, bankAccountId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const ref = driverBankAccountRef(bankAccountId);
    const walletDocumentRef = walletRef(normalizedDriverId);

    return firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      const activeWithdrawalId = asNonEmptyString(walletSnapshot.data()?.activeWithdrawalId);
      if (activeWithdrawalId != null) {
        const activeWithdrawal = serializeWithdrawal(
          await transaction.get(withdrawalRef(activeWithdrawalId))
        );
        if (!activeWithdrawal || !isTerminalWithdrawal(activeWithdrawal)) {
          const error = new Error(
            "Bank accounts cannot be deleted while a withdrawal is in progress."
          );
          error.code = "wallet/active-withdrawal-exists";
          throw error;
        }
      }
      const account = serializeDriverBankAccount(snapshot);
      if (!account || account.userId !== normalizedDriverId || account.isDeleted) {
        const error = new Error("Driver bank account not found.");
        error.code = "wallet/bank-account-not-found";
        throw error;
      }

      transaction.set(
        ref,
        {
          isDeleted: true,
          isVerified: false,
          isDefault: false,
          deletedAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );

      return { deleted: true, bankAccountId: account.bankAccountId };
    });
  }

  async function findWithdrawalByReference(flutterwaveReference) {
    const reference = requireNonEmptyString(flutterwaveReference, "flutterwaveReference");
    const attempt = await findWithdrawalAttemptByReference(reference);
    if (attempt?.withdrawalId) {
      const snapshot = await withdrawalRef(attempt.withdrawalId).get();
      return serializeWithdrawal(snapshot);
    }
    const snapshot = await withdrawals
      .where("flutterwaveReference", "==", reference)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    return serializeWithdrawal(snapshot.docs[0]);
  }

  async function findWithdrawalAttemptByReference(providerReference) {
    const reference = requireNonEmptyString(providerReference, "providerReference");
    const snapshot = await withdrawalAttempts
      .where("providerReference", "==", reference)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    return serializeWithdrawalAttempt(snapshot.docs[0]);
  }

  async function findWithdrawalAttemptByTransferId(providerTransferId) {
    const transferId = requireNonEmptyString(providerTransferId, "providerTransferId");
    const snapshot = await withdrawalAttempts
      .where("providerTransferId", "==", transferId)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    return serializeWithdrawalAttempt(snapshot.docs[0]);
  }

  async function getWithdrawalAttempt(attemptId) {
    const snapshot = await withdrawalAttemptRef(attemptId).get();
    return serializeWithdrawalAttempt(snapshot);
  }

  async function listWithdrawalAttemptsForWithdrawal({ withdrawalId } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const snapshot = await withdrawalAttempts
      .where("withdrawalId", "==", normalizedWithdrawalId)
      .get();
    return snapshot.docs
      .map((doc) => serializeWithdrawalAttempt(doc))
      .filter(Boolean)
      .sort((left, right) => left.attemptNumber - right.attemptNumber);
  }

  async function listWithdrawalsForDriver({ driverId, limit = 25 } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const snapshot = await withdrawals
      .where("driverId", "==", normalizedDriverId)
      .orderBy("createdAt", "desc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function listAdminWithdrawals({ limit = 50, status = null } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 50;
    let query = withdrawals;
    const normalizedStatus = asNonEmptyString(status);
    if (normalizedStatus != null) {
      query = query.where("status", "==", normalizedStatus);
    }
    const snapshot = await query.orderBy("createdAt", "desc").limit(safeLimit).get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function getWithdrawalForDriver({ driverId, withdrawalId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const snapshot = await withdrawalRef(withdrawalId).get();
    const withdrawal = serializeWithdrawal(snapshot);
    if (!withdrawal || withdrawal.driverId !== normalizedDriverId) return null;
    return withdrawal;
  }

  async function getWithdrawalStatusForDriver({ driverId, clientRequestId } = {}) {
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const idempotencySnapshot = await withdrawalIdempotencyRef({
      driverId: normalizedDriverId,
      clientRequestId: normalizedClientRequestId,
    }).get();

    if (!idempotencySnapshot.exists) {
      return {
        status: "not_found",
        clientRequestId: normalizedClientRequestId,
        terminal: false,
        withdrawal: null,
      };
    }

    const idempotency = idempotencySnapshot.data() ?? {};
    if (idempotency.driverId !== normalizedDriverId) {
      const error = new Error("Withdrawal idempotency ownership is inconsistent.");
      error.code = "wallet/withdrawal-status-inconsistent";
      throw error;
    }

    const withdrawalId = asNonEmptyString(idempotency.withdrawalId);
    if (withdrawalId == null) {
      const error = new Error("Withdrawal idempotency record has no withdrawal.");
      error.code = "wallet/withdrawal-status-inconsistent";
      throw error;
    }

    const withdrawal = serializeWithdrawal(await withdrawalRef(withdrawalId).get());
    if (
      !withdrawal ||
      withdrawal.driverId !== normalizedDriverId ||
      withdrawal.clientRequestId !== normalizedClientRequestId
    ) {
      const error = new Error("Withdrawal status record is inconsistent.");
      error.code = "wallet/withdrawal-status-inconsistent";
      throw error;
    }

    return {
      status: withdrawal.status,
      clientRequestId: normalizedClientRequestId,
      terminal: isTerminalWithdrawal(withdrawal),
      withdrawal,
    };
  }

  async function getWithdrawalForAdmin(withdrawalId) {
    const snapshot = await withdrawalRef(withdrawalId).get();
    return serializeWithdrawal(snapshot);
  }

  async function lockWithdrawalRequest({
    withdrawalId,
    driverId,
    bankAccountId,
    amount,
    clientRequestId,
    flutterwaveReference,
    idempotencyKey,
    dayKey,
    dailyLimitAmount,
    feeAmount = 0,
    feePolicyVersion = null,
    providerTransport = null,
    providerKeyVersion = null,
    providerCallbackUrl,
    providerNarration,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedBankAccountId = requireNonEmptyString(bankAccountId, "bankAccountId");
    const normalizedAmount = normalizeMoneyAmount(amount);
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const normalizedFlutterwaveReference = requireNonEmptyString(
      flutterwaveReference,
      "flutterwaveReference"
    );
    const normalizedIdempotencyKey = requireNonEmptyString(
      idempotencyKey,
      "idempotencyKey"
    );
    const normalizedDayKey = requireNonEmptyString(dayKey, "dayKey");
    const normalizedFeePolicyVersion = asNonEmptyString(feePolicyVersion);
    const normalizedProviderCallbackUrl = requireNonEmptyString(
      providerCallbackUrl,
      "providerCallbackUrl"
    );
    const normalizedProviderNarration = requireNonEmptyString(
      providerNarration,
      "providerNarration"
    );
    const normalizedFeeAmount = Number(feeAmount);
    if (
      !Number.isInteger(normalizedFeeAmount) ||
      normalizedFeeAmount < 0 ||
      normalizedFeeAmount >= normalizedAmount
    ) {
      throw new Error("feeAmount must be a non-negative integer below amount.");
    }
    const dailyLimit = normalizeMoneyAmount(dailyLimitAmount, "dailyLimitAmount");
    const netAmount = normalizedAmount - normalizedFeeAmount;
    const walletDocumentRef = walletRef(normalizedDriverId);
    const bankRef = driverBankAccountRef(normalizedBankAccountId);
    const profileRef = driverPaymentProfileRef(normalizedDriverId);
    const withdrawalDocumentRef = withdrawalRef(normalizedWithdrawalId);
    const initialAttemptId = withdrawalAttemptId({
      withdrawalId: normalizedWithdrawalId,
      attemptNumber: 1,
    });
    const initialAttemptRef = withdrawalAttemptRef(initialAttemptId);
    const initialJobRef = withdrawalJobRef(initialAttemptId);
    const ledgerDocumentRef = ledgerRef(`ledger_${normalizedWithdrawalId}_lock`);
    const idempotencyRef = withdrawalIdempotencyRef({
      driverId: normalizedDriverId,
      clientRequestId: normalizedClientRequestId,
    });
    const dailyRef = withdrawalDailyLimitRef({
      driverId: normalizedDriverId,
      dayKey: normalizedDayKey,
    });

    return firestore.runTransaction(async (transaction) => {
      const idempotencySnapshot = await transaction.get(idempotencyRef);
      if (idempotencySnapshot.exists) {
        const idem = idempotencySnapshot.data() ?? {};
        if (
          idem.driverId !== normalizedDriverId ||
          idem.bankAccountId !== normalizedBankAccountId ||
          Number(idem.amount) !== normalizedAmount
        ) {
          const error = new Error("Withdrawal request conflicts with a previous request.");
          error.code = "wallet/withdrawal-idempotency-conflict";
          throw error;
        }
        const existingWithdrawal = await transaction.get(withdrawalRef(idem.withdrawalId));
        const withdrawal = serializeWithdrawal(existingWithdrawal);
        if (
          !withdrawal ||
          withdrawal.driverId !== normalizedDriverId ||
          withdrawal.clientRequestId !== normalizedClientRequestId
        ) {
          const error = new Error("Withdrawal idempotency state requires review.");
          error.code = "wallet/withdrawal-status-inconsistent";
          throw error;
        }
        return {
          idempotent: true,
          withdrawal,
          bankAccount: null,
        };
      }

      const [
        walletSnapshot,
        bankSnapshot,
        profileSnapshot,
        dailySnapshot,
      ] = await Promise.all([
        transaction.get(walletDocumentRef),
        transaction.get(bankRef),
        transaction.get(profileRef),
        transaction.get(dailyRef),
      ]);


      const bankAccount = serializeDriverBankAccount(bankSnapshot, {
        includeSecret: true,
      });
      if (
        !bankAccount ||
        bankAccount.userId !== normalizedDriverId ||
        bankAccount.isVerified !== true ||
        bankAccount.isDeleted === true
      ) {
        const error = new Error("Verified bank account not found.");
        error.code = "wallet/bank-account-not-verified";
        throw error;
      }
      const dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
        withdrawalId: normalizedWithdrawalId,
        attemptId: initialAttemptId,
        driverId: normalizedDriverId,
        bankAccountId: normalizedBankAccountId,
        bankCode: bankAccount.bankCode,
        encryptedAccountNumber: bankAccount.encryptedAccountNumber,
        amountNaira: netAmount,
        currency: WALLET_CURRENCY,
        callbackUrl: normalizedProviderCallbackUrl,
        narration: normalizedProviderNarration,
        reference: normalizedFlutterwaveReference,
        idempotencyKey: normalizedIdempotencyKey,
        traceId: normalizedWithdrawalId,
      });

      const driverProfile = serializeDriverPaymentProfile(profileSnapshot);
      if (
        !driverProfile ||
        driverProfile.isActive !== true ||
        driverProfile.canReceivePayment !== true
      ) {
        const error = new Error("Driver account is not active for withdrawals.");
        error.code = "wallet/driver-withdrawal-disabled";
        throw error;
      }

      if (!walletSnapshot.exists) {
        const error = new Error("Driver wallet not found.");
        error.code = "wallet/driver-wallet-not-found";
        throw error;
      }

      assertWalletSpendingEnabled();
      const walletData = walletSnapshot.data();
      const before = requireProjection(normalizedDriverId, walletData);
      assertWalletMutationsAllowed(walletData);
      if (
        Number(walletData.withdrawalConcurrencyVersion) !==
        WITHDRAWAL_CONCURRENCY_VERSION
      ) {
        const error = new Error("Withdrawal concurrency migration is incomplete.");
        error.code = "wallet/withdrawal-concurrency-not-ready";
        throw error;
      }
      const activeWithdrawalId = asNonEmptyString(walletData.activeWithdrawalId);
      let repairedActiveWithdrawalId = null;
      if (activeWithdrawalId != null) {
        const activeWithdrawal = serializeWithdrawal(
          await transaction.get(withdrawalRef(activeWithdrawalId))
        );
        if (!activeWithdrawal || activeWithdrawal.driverId !== normalizedDriverId) {
          const error = new Error("Active withdrawal pointer requires review.");
          error.code = "wallet/active-withdrawal-invalid";
          throw error;
        }
        if (!isTerminalWithdrawal(activeWithdrawal)) {
          const error = new Error("A withdrawal is already in progress.");
          error.code = "wallet/active-withdrawal-exists";
          error.withdrawal = activeWithdrawal;
          throw error;
        }
        repairedActiveWithdrawalId = activeWithdrawalId;
      }
      const availableBefore = before.availableKobo / 100;
      const pendingBefore = before.heldKobo / 100;
      if (
        !Number.isSafeInteger(availableBefore) ||
        !Number.isSafeInteger(pendingBefore) ||
        availableBefore < 0 ||
        pendingBefore < 0
      ) {
        const error = new Error("Driver wallet balance requires review.");
        error.code = "wallet/negative-balance";
        throw error;
      }
      // Once any non-terminal pointer has been rejected above, the only safe
      // precondition for a new withdrawal is an empty pending balance. A stale
      // terminal pointer must not hide orphaned reserved funds.
      if (pendingBefore > 0) {
        const error = new Error("Pending withdrawal state requires review.");
        error.code = "wallet/active-withdrawal-invalid";
        throw error;
      }
      if (availableBefore < normalizedAmount) {
        const error = new Error("Insufficient wallet balance.");
        error.code = "wallet/insufficient-balance";
        throw error;
      }

      const dailyData = dailySnapshot.exists ? dailySnapshot.data() ?? {} : {};
      const dailyTotalBefore = (dailyData.amount ?? 0);
      if (!Number.isSafeInteger(dailyTotalBefore) || dailyTotalBefore < 0) {
        const error = new Error("Withdrawal daily limit record requires review.");
        error.code = "wallet/daily-limit-invalid";
        throw error;
      }
      if (money.addWholeNaira(dailyTotalBefore, normalizedAmount) > dailyLimit) {
        const error = new Error("Daily withdrawal limit exceeded.");
        error.code = "wallet/daily-withdrawal-limit";
        throw error;
      }

      const now = FieldValue.serverTimestamp();

      const grossMinor = money.wholeNairaToKobo(normalizedAmount);
      const posting = await postAccountingJournalInTransaction({
        transaction,
        journal: {
          journalId: `${normalizedWithdrawalId}_lock`,
          sourceType: "wallet_withdrawal_lock",
          sourceId: normalizedWithdrawalId,
          idempotencyKey: `${normalizedWithdrawalId}_lock`,
          currency: WALLET_CURRENCY,
          description: "Driver withdrawal funds locked",
          metadata: {
            driverId: normalizedDriverId,
            feePolicyVersion: normalizedFeePolicyVersion,
          },
        },
        entries: [
          {
            accountId: buildUserAvailableLiabilityAccountId(normalizedDriverId),
            accountType: "liability",
            ownerType: "user",
            userId: normalizedDriverId,
            debitMinor: grossMinor,
            creditMinor: 0,
            currency: WALLET_CURRENCY,
          },
          {
            accountId: buildUserPendingWithdrawalLiabilityAccountId(
              normalizedDriverId
            ),
            accountType: "liability",
            ownerType: "user",
            userId: normalizedDriverId,
            debitMinor: 0,
            creditMinor: grossMinor,
            currency: WALLET_CURRENCY,
          },
        ],
      });
      const projection = projectJournal(normalizedDriverId, before, posting);
      const availableAfter = projection.fields.availableBalance;
      const pendingAfter = projection.fields.pendingWithdrawalBalance;

      transaction.set(
        walletDocumentRef,
        {
          ...projection.fields,
          activeWithdrawalId: normalizedWithdrawalId,
          activeWithdrawalStartedAt: now,
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );

      const withdrawalDocument = {
        withdrawalId: normalizedWithdrawalId,
        driverId: normalizedDriverId,
        bankAccountId: normalizedBankAccountId,
        amount: normalizedAmount,
        currency: WALLET_CURRENCY,
        feeAmount: normalizedFeeAmount,
        netAmount,
        feePolicyVersion: normalizedFeePolicyVersion,
        status: "processing",
        bankCode: bankAccount.bankCode,
        bankName: bankAccount.bankName,
        accountNumberLast4: bankAccount.accountNumberLast4,
        accountName: bankAccount.accountName,
        activeAttemptId: initialAttemptId,
        finalizedAttemptId: null,
        flutterwaveTransferId: null,
        flutterwaveReference: normalizedFlutterwaveReference,
        flutterwaveStatus: null,
        idempotencyKey: normalizedIdempotencyKey,
        providerTransport: asNonEmptyString(providerTransport),
        providerKeyVersion: asNonEmptyString(providerKeyVersion),
        clientRequestId: normalizedClientRequestId,
        failureReason: null,
        reviewReason: null,
        dayKey: normalizedDayKey,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
        sentToFlutterwaveAt: null,
        completedAt: null,
        reversedAt: null,
      };
      transaction.create(withdrawalDocumentRef, withdrawalDocument);
      writeWithdrawalProjection(
        transaction,
        withdrawalDocument,
        {},
        now
      );

      const attemptDocument = {
        attemptId: initialAttemptId,
        withdrawalId: normalizedWithdrawalId,
        driverId: normalizedDriverId,
        attemptNumber: 1,
        provider: WALLET_PROVIDER_FLUTTERWAVE,
        providerTransferId: null,
        candidateProviderTransferId: null,
        candidateProviderReference: null,
        candidateProviderStatus: null,
        candidateProviderWebhookEventId: null,
        candidateProviderReceivedAt: null,
        providerReference: normalizedFlutterwaveReference,
        providerIdempotencyKey: normalizedIdempotencyKey,
        providerTransport: asNonEmptyString(providerTransport),
        providerKeyVersion: asNonEmptyString(providerKeyVersion),
        providerCallbackUrl: normalizedProviderCallbackUrl,
        providerNarration: normalizedProviderNarration,
        dispatchPayloadFingerprint,
        providerStatus: null,
        traceId: normalizedWithdrawalId,
        status: "processing",
        dispatchStatus: "pending",
        failureReason: null,
        reviewReason: null,
        amount: netAmount,
        grossAmount: normalizedAmount,
        feeAmount: normalizedFeeAmount,
        netAmount,
        currency: WALLET_CURRENCY,
        createdBy: "driver",
        createdByAdminId: null,
        retryOfAttemptId: null,
        rawSafeProviderResponse: null,
        createdAt: now,
        updatedAt: now,
        sentAt: null,
        dispatchStartedAt: null,
        verifiedAt: null,
        terminalAt: null,
        dispatchRecoveryCount: 0,
        dispatchRecoveryClaimedAt: null,
        dispatchRecoveryClaimToken: null,
        dispatchRecoveryNextAt: null,
        dispatchRecoveryWarningAt: null,
        dispatchRecoveryCriticalAt: null,
        dispatchRecoveryStalledAt: null,
      };
      transaction.create(initialAttemptRef, attemptDocument);

      transaction.create(initialJobRef, {
        jobId: initialAttemptId,
        withdrawalId: normalizedWithdrawalId,
        attemptId: initialAttemptId,
        driverId: normalizedDriverId,
        phase: "dispatch",
        status: "ready",
        nextAttemptAt: now,
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        attemptCount: 0,
        lastErrorClass: null,
        lastErrorMessage: null,
        dispatchPayloadFingerprint,
        schemaVersion: WITHDRAWAL_JOB_SCHEMA_VERSION,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      });

      transaction.create(ledgerDocumentRef, {
        ...projection.ledger,
        ledgerId: ledgerDocumentRef.path.split("/").pop(),
        userId: normalizedDriverId,
        withdrawalId: normalizedWithdrawalId,
        type: "withdrawal_lock",
        direction: "debit_available",
        amount: normalizedAmount,
        grossAmount: normalizedAmount,
        feeAmount: normalizedFeeAmount,
        netAmount,
        feePolicyVersion: normalizedFeePolicyVersion,
        currency: WALLET_CURRENCY,
        balanceBefore: availableBefore,
        balanceAfter: availableAfter,
        pendingWithdrawalBefore: pendingBefore,
        pendingWithdrawalAfter: pendingAfter,
        createdAt: now,
      });

      transaction.create(idempotencyRef, {
        driverId: normalizedDriverId,
        clientRequestId: normalizedClientRequestId,
        withdrawalId: normalizedWithdrawalId,
        bankAccountId: normalizedBankAccountId,
        amount: normalizedAmount,
        feeAmount: normalizedFeeAmount,
        netAmount,
        feePolicyVersion: normalizedFeePolicyVersion,
        createdAt: now,
      });

      transaction.set(
        dailyRef,
        {
          driverId: normalizedDriverId,
          dayKey: normalizedDayKey,
          amount: money.addWholeNaira(dailyTotalBefore, normalizedAmount),
          updatedAt: now,
          createdAt: dailySnapshot.exists ? dailyData.createdAt ?? now : now,
        },
        { merge: true }
      );

      return {
        idempotent: false,
        withdrawal: serializeWithdrawal({
          id: normalizedWithdrawalId,
          exists: true,
          data: () => withdrawalDocument,
        }),
        attempt: serializeWithdrawalAttempt({
          id: initialAttemptId,
          exists: true,
          data: () => attemptDocument,
        }),
        bankAccount,
        repairedActiveWithdrawalId,
      };
    });
  }

  async function setWithdrawalTransferDispatch({
    withdrawalId,
    driverId,
    attemptId = null,
    flutterwaveTransferId = null,
    flutterwaveStatus = null,
    providerResponse = null,
    recoveryClaimToken = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedAttemptId = asNonEmptyString(attemptId);
    const ref = withdrawalRef(normalizedWithdrawalId);
    const attemptRef =
      normalizedAttemptId == null ? null : withdrawalAttemptRef(normalizedAttemptId);

    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal || withdrawal.driverId !== normalizedDriverId) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      let attempt = null;
      if (attemptRef != null) {
        const attemptSnapshot = await transaction.get(attemptRef);
        attempt = serializeWithdrawalAttempt(attemptSnapshot);
        if (
          !attempt ||
          attempt.withdrawalId !== normalizedWithdrawalId ||
          attempt.driverId !== normalizedDriverId
        ) {
          const error = new Error("Withdrawal attempt not found.");
          error.code = "wallet/withdrawal-attempt-not-found";
          throw error;
        }
      }

      const normalizedTransferId = asNonEmptyString(flutterwaveTransferId);
      if (attempt?.providerTransferId != null) {
        const sameIdentity =
          normalizedTransferId != null &&
          attempt.providerTransferId === normalizedTransferId &&
          withdrawal.flutterwaveTransferId === normalizedTransferId;
        return {
          updated: sameIdentity,
          idempotent: sameIdentity,
          conflict: !sameIdentity,
          withdrawal,
          attempt,
        };
      }

      const normalizedRecoveryClaimToken = asNonEmptyString(recoveryClaimToken);
      const initialDispatchClaimed = attempt?.dispatchStatus === "dispatch_started";
      const recoveryDispatchClaimed =
        attempt?.dispatchStatus === "dispatch_recovery_started" &&
        normalizedRecoveryClaimToken != null &&
        attempt.dispatchRecoveryClaimToken === normalizedRecoveryClaimToken;
      if (
        withdrawal.status !== "processing" ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        attempt?.status !== "processing" ||
        (!initialDispatchClaimed && !recoveryDispatchClaimed)
      ) {
        return { updated: false, withdrawal };
      }

      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        omitUndefined({
          flutterwaveTransferId: normalizedTransferId,
          flutterwaveStatus: asNonEmptyString(flutterwaveStatus),
          flutterwaveDispatchResponse: providerResponse ?? undefined,
          sentToFlutterwaveAt: now,
          updatedAt: now,
        }),
        { merge: true }
      );
      writeWithdrawalProjection(
        transaction,
        withdrawal,
        omitUndefined({
          flutterwaveTransferId: normalizedTransferId,
          flutterwaveStatus: asNonEmptyString(flutterwaveStatus),
          sentToFlutterwaveAt: now,
          updatedAt: now,
        }),
        now
      );
      if (attemptRef != null) {
        transaction.set(
          attemptRef,
          omitUndefined({
            providerTransferId: normalizedTransferId,
            candidateProviderTransferId: null,
            candidateProviderReference: null,
            candidateProviderStatus: null,
            candidateProviderWebhookEventId: null,
            candidateProviderReceivedAt: null,
            providerStatus: asNonEmptyString(flutterwaveStatus),
            dispatchStatus: "sent",
            rawSafeProviderResponse: providerResponse ?? undefined,
            sentAt: now,
            dispatchRecoveryClaimToken: null,
            dispatchRecoveryNextAt: null,
            updatedAt: now,
          }),
          { merge: true }
        );
      }
      return {
        updated: true,
        recoveryApplied: recoveryDispatchClaimed,
        withdrawal,
      };
    });
  }

  async function markWithdrawalDispatchStarted({
    withdrawalId,
    driverId,
    attemptId,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const ref = withdrawalRef(normalizedWithdrawalId);
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    assertWalletSpendingEnabled();
    return firestore.runTransaction(async (transaction) => {
      const [withdrawalSnapshot, attemptSnapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(attemptRef),
        transaction.get(walletRef(normalizedDriverId)),
      ]);
      const withdrawal = serializeWithdrawal(withdrawalSnapshot);
      const attempt = serializeWithdrawalAttempt(attemptSnapshot);
      if (
        !withdrawal ||
        !attempt ||
        withdrawal.driverId !== normalizedDriverId ||
        attempt.driverId !== normalizedDriverId ||
        attempt.withdrawalId !== normalizedWithdrawalId ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        withdrawal.status !== "processing" ||
        attempt.status !== "processing"
      ) {
        const error = new Error("Withdrawal attempt is not dispatchable.");
        error.code = "wallet/withdrawal-attempt-not-dispatchable";
        throw error;
      }
      if (attempt.dispatchStatus !== "pending") {
        const error = new Error("Withdrawal dispatch has already been claimed.");
        error.code = "wallet/withdrawal-dispatch-already-claimed";
        error.dispatchOutcome = "outcome_unknown";
        throw error;
      }
      const wallet = walletSnapshot.data();
      const projection = requireProjection(normalizedDriverId, wallet);
      assertWalletMutationsAllowed(wallet);
      if (wallet.activeWithdrawalId !== normalizedWithdrawalId || projection.heldKobo !== money.wholeNairaToKobo(withdrawal.amount)) {
        throw integrityHold(normalizedDriverId, "withdrawal_hold_mismatch");
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        attemptRef,
        {
          dispatchStatus: "dispatch_started",
          dispatchStartedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      return {
        ...attempt,
        dispatchStatus: "dispatch_started",
        dispatchStartedAt: now,
      };
    });
  }

  async function releaseWithdrawalDispatchForRetry({
    withdrawalId,
    attemptId,
    reason,
    rawSafeProviderResponse = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const safeReason =
      asNonEmptyString(reason) ?? "Transfer dispatch was not sent and will be retried.";
    const ref = withdrawalRef(normalizedWithdrawalId);
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    return firestore.runTransaction(async (transaction) => {
      const [withdrawalSnapshot, attemptSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(attemptRef),
      ]);
      const withdrawal = serializeWithdrawal(withdrawalSnapshot);
      const attempt = serializeWithdrawalAttempt(attemptSnapshot);
      if (
        !withdrawal ||
        !attempt ||
        attempt.withdrawalId !== normalizedWithdrawalId ||
        attempt.driverId !== withdrawal.driverId ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        withdrawal.status !== "processing" ||
        attempt.status !== "processing" ||
        attempt.dispatchStatus !== "dispatch_started" ||
        attempt.providerTransferId != null
      ) {
        return { updated: false, withdrawal, attempt };
      }

      const now = FieldValue.serverTimestamp();
      transaction.set(
        attemptRef,
        omitUndefined({
          dispatchStatus: "pending",
          dispatchStartedAt: null,
          failureReason: safeReason,
          rawSafeProviderResponse: rawSafeProviderResponse ?? undefined,
          updatedAt: now,
        }),
        { merge: true }
      );
      return {
        updated: true,
        withdrawal,
        attempt: {
          ...attempt,
          dispatchStatus: "pending",
          dispatchStartedAt: null,
          failureReason: safeReason,
          rawSafeProviderResponse:
            rawSafeProviderResponse == null
              ? attempt.rawSafeProviderResponse
              : rawSafeProviderResponse,
        },
      };
    });
  }

  async function markWithdrawalReview({
    withdrawalId,
    attemptId = null,
    reason,
    reviewCode = "UNSPECIFIED_CONTRADICTION",
    reviewSource = "system",
    reviewEvidence = null,
    status = "review_required",
    adminId = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const ref = withdrawalRef(normalizedWithdrawalId);
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      if (
        withdrawal.status === "successful" ||
        withdrawal.finalizedAttemptId != null ||
        ["failed", "reversed"].includes(withdrawal.status)
      ) {
        const error = new Error("Terminal withdrawals cannot be marked for review.");
        error.code = "wallet/withdrawal-terminal";
        throw error;
      }
      const normalizedAttemptId = asNonEmptyString(attemptId);
      let attemptRef = null;
      if (normalizedAttemptId != null) {
        if (withdrawal.activeAttemptId !== normalizedAttemptId) {
          const error = new Error("Withdrawal attempt is no longer active.");
          error.code = "wallet/withdrawal-attempt-not-active";
          throw error;
        }
        attemptRef = withdrawalAttemptRef(normalizedAttemptId);
        const attempt = serializeWithdrawalAttempt(await transaction.get(attemptRef));
        if (!attempt || attempt.withdrawalId !== normalizedWithdrawalId) {
          const error = new Error("Withdrawal attempt not found.");
          error.code = "wallet/withdrawal-attempt-not-found";
          throw error;
        }
      }
      const now = FieldValue.serverTimestamp();
      const safeReason = asNonEmptyString(reason) ?? "Withdrawal requires review.";
      const update = omitUndefined({
        status,
        reviewReason: safeReason,
        reviewCode: asNonEmptyString(reviewCode) ?? "UNSPECIFIED_CONTRADICTION",
        reviewSource: asNonEmptyString(reviewSource) ?? "system",
        reviewEvidence: reviewEvidence ?? undefined,
        reviewMarkedByAdminId: asNonEmptyString(adminId) ?? undefined,
        reviewMarkedAt: asNonEmptyString(adminId) == null ? undefined : now,
        updatedAt: now,
      });
      transaction.set(ref, update, { merge: true });
      writeWithdrawalProjection(transaction, withdrawal, update, now);
      if (attemptRef != null) {
        transaction.set(
          attemptRef,
          {
            status: "review_required",
            reviewReason: safeReason,
            reviewCode: asNonEmptyString(reviewCode) ?? "UNSPECIFIED_CONTRADICTION",
            reviewSource: asNonEmptyString(reviewSource) ?? "system",
            ...(reviewEvidence == null ? {} : { reviewEvidence }),
            updatedAt: now,
          },
          { merge: true }
        );
      }
      return {
        ...withdrawal,
        ...update,
        status,
        reviewReason: safeReason,
      };
    });
  }

  async function markWithdrawalAttemptDispatchFailed({
    withdrawalId,
    attemptId,
    reason,
    beforeProvider = false,
    rawSafeProviderResponse = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const safeReason = asNonEmptyString(reason) ?? "Transfer dispatch failed.";
    const ref = withdrawalRef(normalizedWithdrawalId);
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    return firestore.runTransaction(async (transaction) => {
      const [withdrawalSnapshot, attemptSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(attemptRef),
      ]);
      const withdrawal = serializeWithdrawal(withdrawalSnapshot);
      const attempt = serializeWithdrawalAttempt(attemptSnapshot);
      if (
        !withdrawal ||
        !attempt ||
        attempt.withdrawalId !== normalizedWithdrawalId ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        withdrawal.status === "successful" ||
        withdrawal.finalizedAttemptId != null ||
        ["failed", "reversed"].includes(withdrawal.status)
      ) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      if (
        attempt.status !== "processing" ||
        attempt.dispatchStatus !== "dispatch_started" ||
        attempt.providerTransferId != null
      ) {
        return { updated: false, withdrawal, attempt };
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        attemptRef,
        {
          status: beforeProvider ? "failed" : "processing",
          dispatchStatus: beforeProvider ? "failed_before_provider" : "dispatch_unknown",
          failureReason: safeReason,
          ...(rawSafeProviderResponse == null ? {} : { rawSafeProviderResponse }),
          updatedAt: now,
          terminalAt: beforeProvider ? now : null,
        },
        { merge: true }
      );
      transaction.set(
        ref,
        {
          status: "processing",
          reviewReason: null,
          updatedAt: now,
        },
        { merge: true }
      );
      writeWithdrawalProjection(
        transaction,
        withdrawal,
        { status: "processing", reviewReason: null, updatedAt: now },
        now
      );
      return {
        updated: true,
        withdrawal: {
          ...withdrawal,
          status: "processing",
          reviewReason: null,
        },
        attempt: {
          ...attempt,
          status: beforeProvider ? "failed" : "processing",
          dispatchStatus: beforeProvider ? "failed_before_provider" : "dispatch_unknown",
          failureReason: safeReason,
          rawSafeProviderResponse:
            rawSafeProviderResponse == null
              ? attempt.rawSafeProviderResponse
              : rawSafeProviderResponse,
        },
      };
    });
  }

  async function claimWithdrawalDispatchRecovery({
    attemptId,
    claimToken,
    nowMs = Date.now(),
  } = {}) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const normalizedClaimToken = requireNonEmptyString(claimToken, "claimToken");
    const currentMs = Number(nowMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    assertWalletSpendingEnabled();
    return firestore.runTransaction(async (transaction) => {
      const attemptSnapshot = await transaction.get(attemptRef);
      const attempt = serializeWithdrawalAttempt(attemptSnapshot);
      if (!attempt) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      const withdrawalDocumentRef = withdrawalRef(attempt.withdrawalId);
      const withdrawal = serializeWithdrawal(await transaction.get(withdrawalDocumentRef));
      if (
        !withdrawal ||
        withdrawal.status !== "processing" ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        attempt.status !== "processing" ||
        attempt.providerTransferId != null
      ) {
        return { claimed: false, attempt, withdrawal, reason: "not_recoverable" };
      }

      const wallet = (await transaction.get(walletRef(withdrawal.driverId))).data();
      const projection = requireProjection(withdrawal.driverId, wallet);
      assertWalletMutationsAllowed(wallet);
      if (wallet.activeWithdrawalId !== withdrawal.withdrawalId || projection.heldKobo !== money.wholeNairaToKobo(withdrawal.amount)) {
        throw integrityHold(withdrawal.driverId, "withdrawal_hold_mismatch");
      }

      const requiredIdentityPresent =
        attempt.providerTransport === "fly_gateway_v1" &&
        asNonEmptyString(attempt.providerReference) != null &&
        asNonEmptyString(attempt.providerIdempotencyKey) != null &&
        asNonEmptyString(attempt.traceId) != null &&
        asNonEmptyString(attempt.providerCallbackUrl) != null &&
        asNonEmptyString(attempt.providerNarration) != null &&
        asNonEmptyString(attempt.dispatchPayloadFingerprint) != null;
      const recoverableDispatchState = [
        "dispatch_unknown",
        "dispatch_recovery_waiting",
        "dispatch_recovery_started",
        "dispatch_recovery_stalled",
      ].includes(attempt.dispatchStatus);
      if (!requiredIdentityPresent || !recoverableDispatchState) {
        const reason = "Withdrawal dispatch recovery identity is incomplete or invalid.";
        const now = FieldValue.serverTimestamp();
        transaction.set(
          attemptRef,
          {
            status: "review_required",
            reviewReason: reason,
            reviewCode: "DISPATCH_IDENTITY_INCOMPLETE",
            reviewSource: "withdrawal_job_runner",
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.set(
          withdrawalDocumentRef,
          {
            status: "review_required",
            reviewReason: reason,
            reviewCode: "DISPATCH_IDENTITY_INCOMPLETE",
            reviewSource: "withdrawal_job_runner",
            updatedAt: now,
          },
          { merge: true }
        );
        writeWithdrawalProjection(
          transaction,
          withdrawal,
          {
            status: "review_required",
            reviewReason: reason,
            updatedAt: now,
          },
          now
        );
        return { claimed: false, attempt, withdrawal, reviewRequired: true, reason };
      }

      const nextRecoveryAtMs = timestampToMillis(attempt.dispatchRecoveryNextAt);
      if (nextRecoveryAtMs != null && nextRecoveryAtMs > currentMs) {
        return { claimed: false, attempt, withdrawal, reason: "not_due" };
      }
      const claimedAtMs = timestampToMillis(attempt.dispatchRecoveryClaimedAt);
      if (
        attempt.dispatchStatus === "dispatch_recovery_started" &&
        claimedAtMs != null &&
        currentMs - claimedAtMs < WITHDRAWAL_DISPATCH_RECOVERY_LEASE_MS
      ) {
        return { claimed: false, attempt, withdrawal, reason: "lease_active" };
      }

      const recoveryCount = Number(attempt.dispatchRecoveryCount ?? 0);
      const nextCount = recoveryCount + 1;
      const claimedAt = new Date(currentMs);
      transaction.set(
        attemptRef,
        {
          dispatchStatus: "dispatch_recovery_started",
          dispatchRecoveryCount: nextCount,
          dispatchRecoveryClaimToken: normalizedClaimToken,
          dispatchRecoveryClaimedAt: claimedAt,
          dispatchRecoveryNextAt: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return {
        claimed: true,
        withdrawal,
        attempt: {
          ...attempt,
          dispatchStatus: "dispatch_recovery_started",
          dispatchRecoveryCount: nextCount,
          dispatchRecoveryClaimToken: normalizedClaimToken,
          dispatchRecoveryClaimedAt: claimedAt,
          dispatchRecoveryNextAt: null,
        },
      };
    });
  }

  async function markWithdrawalDispatchRecoveryFailed({
    attemptId,
    claimToken,
    reason,
    retryable = false,
    definitivelyRejected = false,
    stalled = false,
    nextRecoveryAt = null,
    rawSafeProviderResponse = null,
  } = {}) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const normalizedClaimToken = requireNonEmptyString(claimToken, "claimToken");
    const safeReason = asNonEmptyString(reason) ?? "Idempotent dispatch recovery failed.";
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    return firestore.runTransaction(async (transaction) => {
      const attempt = serializeWithdrawalAttempt(await transaction.get(attemptRef));
      if (!attempt) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      const withdrawalDocumentRef = withdrawalRef(attempt.withdrawalId);
      const withdrawal = serializeWithdrawal(await transaction.get(withdrawalDocumentRef));
      if (
        !withdrawal ||
        withdrawal.status !== "processing" ||
        withdrawal.activeAttemptId !== normalizedAttemptId ||
        attempt.status !== "processing" ||
        attempt.providerTransferId != null ||
        attempt.dispatchStatus !== "dispatch_recovery_started" ||
        attempt.dispatchRecoveryClaimToken !== normalizedClaimToken
      ) {
        return { updated: false, attempt, withdrawal };
      }

      const canRetry = retryable === true || stalled === true;
      const now = FieldValue.serverTimestamp();
      if (definitivelyRejected === true) {
        transaction.set(
          attemptRef,
          omitUndefined({
            status: "failed",
            dispatchStatus: "failed_before_provider",
            dispatchRecoveryClaimToken: null,
            dispatchRecoveryNextAt: null,
            failureReason: safeReason,
            rawSafeProviderResponse: rawSafeProviderResponse ?? undefined,
            terminalAt: now,
            updatedAt: now,
          }),
          { merge: true }
        );
        transaction.set(
          withdrawalDocumentRef,
          { status: "processing", reviewReason: null, updatedAt: now },
          { merge: true }
        );
        writeWithdrawalProjection(
          transaction,
          withdrawal,
          { status: "processing", reviewReason: null, updatedAt: now },
          now
        );
        return {
          updated: true,
          reviewRequired: false,
          safeToReverse: true,
          attempt,
          withdrawal,
        };
      }
      if (canRetry) {
        const retryAt =
          nextRecoveryAt instanceof Date && !Number.isNaN(nextRecoveryAt.getTime())
            ? nextRecoveryAt
            : new Date(Date.now() + 5 * 60 * 1000);
        transaction.set(
          attemptRef,
          omitUndefined({
            dispatchStatus: stalled
              ? "dispatch_recovery_stalled"
              : "dispatch_recovery_waiting",
            dispatchRecoveryStalledAt: stalled ? now : undefined,
            dispatchRecoveryClaimToken: null,
            dispatchRecoveryNextAt: retryAt,
            failureReason: safeReason,
            rawSafeProviderResponse: rawSafeProviderResponse ?? undefined,
            updatedAt: now,
          }),
          { merge: true }
        );
        return { updated: true, reviewRequired: false, attempt, withdrawal };
      }

      transaction.set(
        attemptRef,
        omitUndefined({
          status: "review_required",
          dispatchStatus: "dispatch_recovery_contradiction",
          dispatchRecoveryClaimToken: null,
          reviewReason: safeReason,
          reviewCode: "PROVIDER_DISPATCH_CONTRADICTION",
          reviewSource: "withdrawal_job_runner",
          failureReason: safeReason,
          rawSafeProviderResponse: rawSafeProviderResponse ?? undefined,
          updatedAt: now,
        }),
        { merge: true }
      );
      transaction.set(
        withdrawalDocumentRef,
        {
          status: "review_required",
          reviewReason: safeReason,
          reviewCode: "PROVIDER_DISPATCH_CONTRADICTION",
          reviewSource: "withdrawal_job_runner",
          updatedAt: now,
        },
        { merge: true }
      );
      writeWithdrawalProjection(
        transaction,
        withdrawal,
        {
          status: "review_required",
          reviewReason: safeReason,
          updatedAt: now,
        },
        now
      );
      return { updated: true, reviewRequired: true, attempt, withdrawal };
    });
  }

  async function recordWithdrawalRecoveryAlert({
    attemptId,
    level,
    nowMs = Date.now(),
  } = {}) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const normalizedLevel = requireNonEmptyString(level, "level").toLowerCase();
    if (!["warning", "critical"].includes(normalizedLevel)) {
      throw new Error("level must be warning or critical.");
    }
    const currentMs = Number(nowMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);
    return firestore.runTransaction(async (transaction) => {
      const attempt = serializeWithdrawalAttempt(await transaction.get(attemptRef));
      if (!attempt || attempt.status !== "processing") {
        return { emitted: false, reason: "not_processing" };
      }
      const field =
        normalizedLevel === "critical"
          ? "dispatchRecoveryCriticalAt"
          : "dispatchRecoveryWarningAt";
      if (attempt[field] != null) return { emitted: false, reason: "already_emitted" };
      if (
        ![
          "dispatch_unknown",
          "dispatch_recovery_waiting",
          "dispatch_recovery_started",
          "dispatch_recovery_stalled",
        ].includes(attempt.dispatchStatus)
      ) {
        return { emitted: false, reason: "not_ambiguous" };
      }
      transaction.set(
        attemptRef,
        { [field]: new Date(currentMs), updatedAt: FieldValue.serverTimestamp() },
        { merge: true }
      );
      return { emitted: true, level: normalizedLevel };
    });
  }

  async function reverseWithdrawalPending({
    withdrawalId,
    attemptId = null,
    reason = null,
    adminId = null,
    providerStatus = null,
    providerTransferId = null,
    failureReason = null,
  } = {}) {
    const normalizedWithdrawalId = requireNonEmptyString(withdrawalId, "withdrawalId");
    const normalizedAttemptId = asNonEmptyString(attemptId);
    const ref = withdrawalRef(normalizedWithdrawalId);
    const outcome = await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      if (withdrawal.status === "successful" || withdrawal.finalizedAttemptId != null) {
        const error = new Error("Successful withdrawals cannot be returned to wallet.");
        error.code = "wallet/withdrawal-terminal";
        throw error;
      }
      if (["failed", "reversed"].includes(withdrawal.status) && withdrawal.reversedAt != null) {
        return {
          alreadyReversed: true,
          withdrawal,
        };
      }

      const effectiveAttemptId = normalizedAttemptId ?? withdrawal.activeAttemptId;
      if (effectiveAttemptId == null) {
        const error = new Error("Withdrawal has no payout attempt to close.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      const attemptRef = withdrawalAttemptRef(effectiveAttemptId);
      const attempt = serializeWithdrawalAttempt(await transaction.get(attemptRef));
      if (!attempt || attempt.withdrawalId !== normalizedWithdrawalId) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      if (withdrawal.activeAttemptId !== effectiveAttemptId) {
        const error = new Error("Withdrawal attempt is no longer active.");
        error.code = "wallet/withdrawal-attempt-not-active";
        throw error;
      }

      const safelyFailedBeforeProvider =
        attempt.status === "failed" && attempt.dispatchStatus === "failed_before_provider";
      const safelyVerifiedFailed =
        attempt.status === "failed" &&
        attempt.verifiedAt != null &&
        attempt.providerTransferId != null;
      if (!safelyFailedBeforeProvider && !safelyVerifiedFailed) {
        const error = new Error("Withdrawal attempt is not safely returnable.");
        error.code = "wallet/withdrawal-return-blocked";
        throw error;
      }
      try {
        return await applyWithdrawalPendingReversalInTransaction({
          transaction, withdrawal, attempt, attemptRef, reason, adminId, providerStatus, providerTransferId, failureReason,
        });
      } catch (error) {
        return retainProviderEvidence({
          firestore, transaction, uid: withdrawal.driverId, kind: "withdrawal_return",
          identity: [normalizedWithdrawalId, effectiveAttemptId], error,
          input: { withdrawalId: normalizedWithdrawalId, attemptId: effectiveAttemptId, reason,
            adminId: adminId ?? null, providerStatus, providerTransferId, failureReason },
        });
      }
    });
    if (outcome?.blockedReviewRequired) {
      const error = new Error(outcome.errorMessage);
      error.code = outcome.errorCode;
      error.withdrawal = outcome.withdrawal;
      throw error;
    }
    return unwrapDeferredEvidence(outcome);
  }

  async function recordWithdrawalAttemptProviderStatus({
    attemptId,
    providerTransferId = null,
    providerReference = null,
    providerStatus,
    amount = null,
    amountNormalization = null,
    currency = null,
    providerResponse = null,
    failureReason = null,
  } = {}) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const normalizedProviderStatus = requireNonEmptyString(
      providerStatus,
      "providerStatus"
    ).toLowerCase();
    const successful = ["successful", "success", "completed", "complete"].includes(
      normalizedProviderStatus
    );
    const failed = ["failed", "failure", "cancelled", "canceled", "reversed"].includes(
      normalizedProviderStatus
    );
    const nextStatus = successful ? "successful" : failed ? "failed" : "processing";
    const attemptRef = withdrawalAttemptRef(normalizedAttemptId);

    return firestore.runTransaction(async (transaction) => {
      const attemptSnapshot = await transaction.get(attemptRef);
      const attempt = serializeWithdrawalAttempt(attemptSnapshot);
      if (!attempt) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      const withdrawalDocumentRef = withdrawalRef(attempt.withdrawalId);
      const withdrawalSnapshot = await transaction.get(withdrawalDocumentRef);
      const withdrawal = serializeWithdrawal(withdrawalSnapshot);
      if (
        !withdrawal ||
        ![withdrawal.activeAttemptId, withdrawal.finalizedAttemptId].includes(
          normalizedAttemptId
        )
      ) {
        const error = new Error("Withdrawal attempt is no longer current.");
        error.code = "wallet/withdrawal-attempt-not-active";
        throw error;
      }
      const incomingTransferId = asNonEmptyString(providerTransferId);
      const incomingReference = asNonEmptyString(providerReference);
      if (
        (attempt.providerTransferId != null &&
          incomingTransferId != null &&
          attempt.providerTransferId !== incomingTransferId) ||
        (attempt.providerReference != null &&
          incomingReference != null &&
          attempt.providerReference !== incomingReference)
      ) {
        const error = new Error("Provider transfer identity does not match the withdrawal attempt.");
        error.code = "wallet/withdrawal-provider-identity-mismatch";
        throw error;
      }
      const terminalStatusConflict =
        (attempt.status === "successful" &&
          !(nextStatus === "successful" || normalizedProviderStatus === "reversed")) ||
        (attempt.status === "failed" && nextStatus !== "failed");
      if (terminalStatusConflict) {
        const error = new Error("Provider status conflicts with the terminal withdrawal state.");
        error.code = "wallet/withdrawal-terminal-status-conflict";
        throw error;
      }
      let providerAmountNormalization = attempt.providerAmountNormalization ?? null;
      if (amount != null) {
        const normalized = money.normalizeTransferMoney(amount, amountNormalization);
        if (normalized.amount == null || normalized.amount !== Number(amount)) {
          const error = new Error("Verified transfer amount requires review.");
          error.code = "wallet/withdrawal-provider-details-mismatch";
          throw error;
        }
        if (providerAmountNormalization && attempt.status === "successful" && nextStatus === "successful" &&
            normalizedProviderStatus !== "reversed" &&
            ["policyVersion", "reportedNgn", "amountKobo", "roundingDifferenceNgn"].some((field) =>
              providerAmountNormalization[field] !== normalized.normalization[field])) {
          const error = new Error("Verified transfer money conflicts with accepted evidence.");
          error.code = "wallet/withdrawal-provider-details-mismatch";
          throw error;
        }
        providerAmountNormalization = normalized.normalization;
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        attemptRef,
        omitUndefined({
          providerTransferId:
            asNonEmptyString(providerTransferId) ?? attempt.providerTransferId,
          providerReference:
            asNonEmptyString(providerReference) ?? attempt.providerReference,
          providerStatus,
          providerAmountNormalization,
          status: nextStatus,
          amount: amount == null ? undefined : Number(amount),
          currency: asNonEmptyString(currency) ?? undefined,
          failureReason:
            nextStatus === "failed"
              ? asNonEmptyString(failureReason) ?? "Flutterwave transfer failed."
              : attempt.failureReason,
          rawSafeProviderResponse: providerResponse ?? undefined,
          dispatchStatus: attempt.dispatchStatus === "pending" ? "sent" : attempt.dispatchStatus,
          verifiedAt: now,
          terminalAt: nextStatus === "processing" ? undefined : now,
          updatedAt: now,
        }),
        { merge: true }
      );
      if (withdrawal?.activeAttemptId === normalizedAttemptId) {
        const withdrawalUpdate = omitUndefined({
            flutterwaveTransferId:
              asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
            flutterwaveReference:
              asNonEmptyString(providerReference) ?? withdrawal.flutterwaveReference,
            flutterwaveStatus: providerStatus,
            updatedAt: now,
          });
        transaction.set(withdrawalDocumentRef, withdrawalUpdate, { merge: true });
        writeWithdrawalProjection(transaction, withdrawal, withdrawalUpdate, now);
      }
      return {
        attempt: { ...attempt, status: nextStatus, providerStatus },
        withdrawal,
      };
    });
  }

  async function finalizeWithdrawal({
    withdrawalId,
    attemptId = null,
    flutterwaveReference,
    providerStatus,
    providerTransferId = null,
    amount,
    amountNormalization = null,
    currency,
    failureReason = null,
  } = {}) {
    const normalizedWithdrawalId =
      asNonEmptyString(withdrawalId) ??
      (await findWithdrawalByReference(flutterwaveReference))?.withdrawalId;
    if (normalizedWithdrawalId == null) {
      const error = new Error("Withdrawal not found.");
      error.code = "wallet/withdrawal-not-found";
      throw error;
    }
    const normalizedProviderStatus = requireNonEmptyString(
      providerStatus,
      "providerStatus"
    ).toLowerCase();
    const successful = ["successful", "success", "completed", "complete"].includes(
      normalizedProviderStatus
    );
    const failed = ["failed", "failure", "cancelled", "canceled", "reversed"].includes(
      normalizedProviderStatus
    );
    const providerReversed = normalizedProviderStatus === "reversed";
    if (!successful && !failed) {
      return markWithdrawalReview({
        withdrawalId: normalizedWithdrawalId,
        reason: `Unsupported provider transfer status: ${providerStatus}.`,
        reviewCode: "UNSUPPORTED_TERMINAL_PROVIDER_STATUS",
        reviewSource: "wallet_store",
      });
    }

    const ref = withdrawalRef(normalizedWithdrawalId);
    const normalizedAttemptId = asNonEmptyString(attemptId);
    const result = await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const withdrawal = serializeWithdrawal(snapshot);
      if (!withdrawal) {
        const error = new Error("Withdrawal not found.");
        error.code = "wallet/withdrawal-not-found";
        throw error;
      }
      const lateProviderReversal =
        providerReversed &&
        withdrawal.status === "successful" &&
        withdrawal.finalizedAttemptId != null;
      if (
        !lateProviderReversal &&
        (withdrawal.finalizedAttemptId != null ||
          withdrawal.status === "successful" ||
          (["failed", "reversed"].includes(withdrawal.status) && withdrawal.reversedAt != null))
      ) {
        return {
          alreadyFinalized: true,
          withdrawal,
        };
      }

      const effectiveAttemptId =
        normalizedAttemptId ?? withdrawal.finalizedAttemptId ?? withdrawal.activeAttemptId;
      const attemptRef =
        effectiveAttemptId == null ? null : withdrawalAttemptRef(effectiveAttemptId);
      const attempt =
        attemptRef == null ? null : serializeWithdrawalAttempt(await transaction.get(attemptRef));
      if (attemptRef != null && (!attempt || attempt.withdrawalId !== normalizedWithdrawalId)) {
        const error = new Error("Withdrawal attempt not found.");
        error.code = "wallet/withdrawal-attempt-not-found";
        throw error;
      }
      if (
        withdrawal.finalizedAttemptId == null &&
        withdrawal.activeAttemptId !== effectiveAttemptId
      ) {
        const error = new Error("Withdrawal attempt is no longer active.");
        error.code = "wallet/withdrawal-attempt-not-active";
        throw error;
      }

      const verifiedMoney = money.normalizeTransferMoney(amount, amountNormalization);
      const providerAmount = verifiedMoney.amount;
      const providerCurrency = asNonEmptyString(currency);
      const expectedReference =
        attempt?.providerReference ?? withdrawal.flutterwaveReference ?? null;
      const expectedTransferId =
        attempt?.providerTransferId ?? withdrawal.flutterwaveTransferId ?? null;
      const normalizedProviderTransferId = asNonEmptyString(providerTransferId);
      if (
        providerAmount == null || providerAmount !== withdrawal.netAmount ||
        providerCurrency !== WALLET_CURRENCY ||
        normalizedProviderTransferId == null ||
        (expectedTransferId != null && expectedTransferId !== normalizedProviderTransferId) ||
        asNonEmptyString(flutterwaveReference) == null ||
        expectedReference !== asNonEmptyString(flutterwaveReference)
      ) {
        if (withdrawal.finalizedAttemptId != null || withdrawal.status === "successful") {
          const error = new Error("Provider transfer details do not match the finalized withdrawal.");
          error.code = "wallet/withdrawal-provider-identity-mismatch";
          throw error;
        }
        const now = FieldValue.serverTimestamp();
        transaction.set(
          ref,
          {
            status: "review_required",
            reviewReason: "Provider transfer details did not match withdrawal.",
            reviewCode: "PROVIDER_IDENTITY_MISMATCH",
            reviewSource: "wallet_store",
            flutterwaveStatus: providerStatus,
            updatedAt: now,
          },
          { merge: true }
        );
        writeWithdrawalProjection(
          transaction,
          withdrawal,
          {
            status: "review_required",
            reviewReason: "Provider transfer details did not match withdrawal.",
            flutterwaveStatus: providerStatus,
            updatedAt: now,
          },
          now
        );
        if (attemptRef != null) {
          transaction.set(
            attemptRef,
            {
              status: "review_required",
              providerStatus,
              reviewReason: "Provider transfer details did not match withdrawal.",
              reviewCode: "PROVIDER_IDENTITY_MISMATCH",
              reviewSource: "wallet_store",
              verifiedAt: now,
              updatedAt: now,
            },
            { merge: true }
          );
        }
        return {
          alreadyFinalized: false,
          withdrawal: { ...withdrawal, status: "review_required" },
        };
      }

      try {
        if (lateProviderReversal) {
          return await applyFinalizedWithdrawalReversalInTransaction({
            transaction,
            withdrawal,
            attempt,
            attemptRef,
            providerStatus,
            providerTransferId,
            providerAmountNormalization: verifiedMoney.normalization,
            failureReason,
          });
        }

        if (failed) {
          const now = FieldValue.serverTimestamp();
          const reversal = await applyWithdrawalPendingReversalInTransaction({
            transaction,
            withdrawal,
            attempt:
              attempt == null
                ? {
                    providerTransferId: null,
                    providerStatus: null,
                    failureReason: null,
                    terminalAt: null,
                  }
                : {
                    ...attempt,
                    status: "failed",
                    providerTransferId:
                      asNonEmptyString(providerTransferId) ?? attempt.providerTransferId,
                    providerStatus,
                    failureReason: buildSuccessfulWithdrawalProviderFailureMessage(failureReason),
                    verifiedAt: now,
                    terminalAt: now,
                  },
            attemptRef,
            providerStatus,
            providerTransferId,
            failureReason: buildSuccessfulWithdrawalProviderFailureMessage(failureReason),
          });
          if (reversal?.blockedReviewRequired) {
            return {
              alreadyFinalized: false,
              withdrawal: reversal.withdrawal,
            };
          }
          return reversal;
        }

        const walletDocumentRef = walletRef(withdrawal.driverId);
        const walletSnapshot = await transaction.get(walletDocumentRef);
        const walletData = walletSnapshot.data();
        const before = requireProjection(withdrawal.driverId, walletData);
        const activeWithdrawalId = asNonEmptyString(walletData.activeWithdrawalId);
        const clearsActiveWithdrawal = activeWithdrawalId === normalizedWithdrawalId;
        const activeWithdrawalMarkerMismatch =
          activeWithdrawalId != null && !clearsActiveWithdrawal;
        const availableBefore = before.availableKobo / 100;
        const pendingBefore = before.heldKobo / 100;
        const totalWithdrawnBefore = (walletData.totalWithdrawn ?? 0);
        const availableBalanceInvalid =
          !Number.isSafeInteger(availableBefore) || availableBefore < 0;
        const pendingBalanceInvalid =
          !Number.isSafeInteger(pendingBefore) || pendingBefore !== withdrawal.amount;
        const totalWithdrawnInvalid =
          !Number.isSafeInteger(totalWithdrawnBefore) ||
          totalWithdrawnBefore < 0 ||
          !Number.isSafeInteger(money.addWholeNaira(totalWithdrawnBefore, withdrawal.netAmount));
        if (availableBalanceInvalid || pendingBalanceInvalid || totalWithdrawnInvalid) {
          const [reviewReason, reviewCode] = pendingBalanceInvalid
            ? [
                "Pending withdrawal balance does not match withdrawal amount.",
                "PENDING_BALANCE_INVARIANT_BROKEN",
              ]
            : availableBalanceInvalid
              ? [
                  "Wallet available balance is invalid.",
                  "AVAILABLE_BALANCE_INVARIANT_BROKEN",
                ]
              : [
                  "Wallet withdrawn total is invalid.",
                  "TOTAL_WITHDRAWN_INVARIANT_BROKEN",
                ];
          const reviewUpdatedAt = FieldValue.serverTimestamp();
          const withdrawalUpdate = {
            status: "review_required",
            reviewReason,
            reviewCode,
            reviewSource: "wallet_store",
            flutterwaveStatus: providerStatus,
            updatedAt: reviewUpdatedAt,
          };
          transaction.set(ref, withdrawalUpdate, { merge: true });
          writeWithdrawalProjection(
            transaction,
            withdrawal,
            withdrawalUpdate,
            reviewUpdatedAt
          );
          return {
            alreadyFinalized: false,
            withdrawal: {
              ...withdrawal,
              status: "review_required",
              reviewReason,
            },
          };
        }

        const now = FieldValue.serverTimestamp();
        const ledgerType = "withdrawal_success";
        const ledgerDirection = "release_pending";
        const ledgerDocumentRef = ledgerRef(`ledger_${normalizedWithdrawalId}_${ledgerType}`);

        const grossMinor = money.wholeNairaToKobo(withdrawal.amount);
        const netMinor = money.wholeNairaToKobo(withdrawal.netAmount);
        const feeMinor = money.wholeNairaToKobo(withdrawal.feeAmount);
        const entries = [
          {
            accountId: buildUserPendingWithdrawalLiabilityAccountId(
              withdrawal.driverId
            ),
            accountType: "liability",
            ownerType: "user",
            userId: withdrawal.driverId,
            debitMinor: grossMinor,
            creditMinor: 0,
            currency: WALLET_CURRENCY,
          },
          {
            accountId: buildFlutterwaveClearingAccountId(),
            accountType: "asset",
            ownerType: "provider",
            provider: WALLET_PROVIDER_FLUTTERWAVE,
            debitMinor: 0,
            creditMinor: netMinor,
            currency: WALLET_CURRENCY,
          },
        ];
        if (feeMinor > 0) {
          entries.push({
            accountId: buildPlatformFeeRevenueAccountId("withdrawal_fee"),
            accountType: "revenue",
            ownerType: "platform",
            ownerId: "platform",
            debitMinor: 0,
            creditMinor: feeMinor,
            currency: WALLET_CURRENCY,
          });
        }
        const posting = await postAccountingJournalInTransaction({
          transaction,
          journal: {
            journalId: `${normalizedWithdrawalId}_success`,
            sourceType: "wallet_withdrawal_success",
            sourceId: normalizedWithdrawalId,
            idempotencyKey: `${normalizedWithdrawalId}_success`,
            currency: WALLET_CURRENCY,
            description: "Driver withdrawal completed",
            metadata: {
              driverId: withdrawal.driverId,
              provider: WALLET_PROVIDER_FLUTTERWAVE,
              providerTransferId: asNonEmptyString(providerTransferId),
              providerReference: expectedReference,
              providerAmountNormalization: verifiedMoney.normalization,
              grossAmount: withdrawal.amount,
              feeAmount: withdrawal.feeAmount,
              netAmount: withdrawal.netAmount,
              feePolicyVersion: withdrawal.feePolicyVersion,
            },
          },
          entries,
        });
        const projection = projectJournal(withdrawal.driverId, before, posting);
        const availableAfter = projection.fields.availableBalance;
        const pendingAfter = projection.fields.pendingWithdrawalBalance;

        transaction.set(
          walletDocumentRef,
          {
            ...projection.fields,
            totalWithdrawn: money.addWholeNaira(totalWithdrawnBefore, withdrawal.netAmount),
            ...(clearsActiveWithdrawal
              ? { activeWithdrawalId: null, activeWithdrawalStartedAt: null }
              : {}),
            currency: WALLET_CURRENCY,
            updatedAt: now,
          },
          { merge: true }
        );

        const withdrawalUpdate = omitUndefined({
            status: "successful",
            finalizedAttemptId: effectiveAttemptId ?? withdrawal.finalizedAttemptId,
            flutterwaveStatus: providerStatus,
            flutterwaveTransferId:
              asNonEmptyString(providerTransferId) ?? withdrawal.flutterwaveTransferId,
            failureReason: null,
            completedAt: now,
            reversedAt: null,
            updatedAt: now,
          });
        transaction.set(ref, withdrawalUpdate, { merge: true });
        writeWithdrawalProjection(transaction, withdrawal, withdrawalUpdate, now);
        if (attemptRef != null) {
          transaction.set(
            attemptRef,
            omitUndefined({
              status: "successful",
              providerTransferId:
                asNonEmptyString(providerTransferId) ?? attempt?.providerTransferId,
              providerStatus,
              verifiedAt: now,
              terminalAt: now,
              updatedAt: now,
            }),
            { merge: true }
          );
        }

        transaction.create(ledgerDocumentRef, {
          ...projection.ledger,
          ledgerId: ledgerDocumentRef.path.split("/").pop(),
          userId: withdrawal.driverId,
          withdrawalId: normalizedWithdrawalId,
          type: ledgerType,
          direction: ledgerDirection,
          amount: withdrawal.amount,
          grossAmount: withdrawal.amount,
          feeAmount: withdrawal.feeAmount,
          netAmount: withdrawal.netAmount,
          platformFeeRevenueAmount: withdrawal.feeAmount,
          providerAmount: withdrawal.netAmount,
          feePolicyVersion: withdrawal.feePolicyVersion,
          currency: WALLET_CURRENCY,
          availableBalanceBefore: availableBefore,
          availableBalanceAfter: availableAfter,
          pendingWithdrawalBefore: pendingBefore,
          pendingWithdrawalAfter: pendingAfter,
          createdAt: now,
        });

        return {
          alreadyFinalized: false,
          withdrawal: { ...withdrawal, status: "successful" },
          activeWithdrawalMarkerMismatch,
        };
      } catch (error) {
        return retainProviderEvidence({ firestore, transaction, uid: withdrawal.driverId, kind: "withdrawal",
          identity: [normalizedWithdrawalId, effectiveAttemptId, normalizedProviderTransferId,
            successful ? "successful" : providerReversed ? "reversed" : "failed"], error,
          input: { withdrawalId: normalizedWithdrawalId, attemptId: effectiveAttemptId,
            flutterwaveReference: expectedReference, providerTransferId: normalizedProviderTransferId,
            providerStatus: normalizedProviderStatus, amount: providerAmount,
            amountNormalization: verifiedMoney.normalization, currency: providerCurrency, failureReason },
        });
      }
    });
    return unwrapDeferredEvidence(result);
  }

  async function getWithdrawalJob(jobId) {
    return serializeWithdrawalJob(await withdrawalJobRef(jobId).get());
  }

  async function claimWithdrawalJob({ jobId, workerId, leaseToken, nowMs, leaseMs } = {}) {
    const normalizedJobId = requireNonEmptyString(jobId, "jobId");
    const normalizedWorkerId = requireNonEmptyString(workerId, "workerId");
    const normalizedLeaseToken = requireNonEmptyString(leaseToken, "leaseToken");
    const currentMs = Number(nowMs);
    const normalizedLeaseMs = Number(leaseMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    if (!Number.isFinite(normalizedLeaseMs) || normalizedLeaseMs < 10_000) {
      throw new Error("leaseMs must be at least 10000 milliseconds.");
    }
    const ref = withdrawalJobRef(normalizedJobId);
    return firestore.runTransaction(async (transaction) => {
      const job = serializeWithdrawalJob(await transaction.get(ref));
      if (!job || job.status === "complete") return null;
      const nextAttemptAtMs = timestampToMillis(job.nextAttemptAt) ?? 0;
      const leaseExpiresAtMs = timestampToMillis(job.leaseExpiresAt) ?? 0;
      const ready = job.status === "ready" && nextAttemptAtMs <= currentMs;
      const expiredLease = job.status === "leased" && leaseExpiresAtMs <= currentMs;
      if (!ready && !expiredLease) return null;
      const leaseExpiresAt = new Date(currentMs + normalizedLeaseMs);
      transaction.set(
        ref,
        {
          status: "leased",
          leaseOwner: normalizedWorkerId,
          leaseToken: normalizedLeaseToken,
          leaseExpiresAt,
          attemptCount: Number(job.attemptCount ?? 0) + 1,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return {
        ...job,
        status: "leased",
        leaseOwner: normalizedWorkerId,
        leaseToken: normalizedLeaseToken,
        leaseExpiresAt,
        attemptCount: Number(job.attemptCount ?? 0) + 1,
      };
    });
  }

  async function claimDueWithdrawalJobs({
    workerId,
    nowMs = Date.now(),
    limit = 25,
    leaseMs = 60_000,
    randomToken = () => crypto.randomBytes(18).toString("hex"),
  } = {}) {
    const currentMs = Number(nowMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const safeLimit = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 25;
    const dueAt = new Date(currentMs);
    const [readySnapshot, leasedSnapshot] = await Promise.all([
      withdrawalJobs
        .where("status", "==", "ready")
        .where("nextAttemptAt", "<=", dueAt)
        .orderBy("nextAttemptAt", "asc")
        .limit(safeLimit)
        .get(),
      withdrawalJobs
        .where("status", "==", "leased")
        .where("leaseExpiresAt", "<=", dueAt)
        .orderBy("leaseExpiresAt", "asc")
        .limit(safeLimit)
        .get(),
    ]);
    const candidates = [];
    const seen = new Set();
    for (const [snapshot, dueField] of [
      [readySnapshot, "nextAttemptAt"],
      [leasedSnapshot, "leaseExpiresAt"],
    ]) {
      for (const document of snapshot.docs) {
        if (seen.has(document.id)) continue;
        seen.add(document.id);
        candidates.push({
          jobId: document.id,
          dueAtMs: timestampToMillis(document.data()?.[dueField]) ?? 0,
        });
      }
    }
    candidates.sort((left, right) => left.dueAtMs - right.dueAtMs);
    const candidateIds = candidates.slice(0, safeLimit).map((candidate) => candidate.jobId);
    const claimed = [];
    for (const jobId of candidateIds) {
      const job = await claimWithdrawalJob({
        jobId,
        workerId,
        leaseToken: randomToken(),
        nowMs: currentMs,
        leaseMs,
      });
      if (job) claimed.push(job);
    }
    return claimed;
  }

  async function renewWithdrawalJobLease({ jobId, leaseToken, nowMs, leaseMs } = {}) {
    const ref = withdrawalJobRef(jobId);
    const token = requireNonEmptyString(leaseToken, "leaseToken");
    const currentMs = Number(nowMs);
    const normalizedLeaseMs = Number(leaseMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    if (!Number.isFinite(normalizedLeaseMs) || normalizedLeaseMs < 10_000) {
      throw new Error("leaseMs must be at least 10000 milliseconds.");
    }
    return firestore.runTransaction(async (transaction) => {
      const job = serializeWithdrawalJob(await transaction.get(ref));
      if (!job || job.status !== "leased" || job.leaseToken !== token) return false;
      transaction.set(
        ref,
        {
          leaseExpiresAt: new Date(currentMs + normalizedLeaseMs),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
      return true;
    });
  }

  async function rescheduleWithdrawalJob({
    jobId,
    leaseToken,
    nextAttemptAt,
    phase = null,
    errorClass = null,
    errorMessage = null,
  } = {}) {
    const ref = withdrawalJobRef(jobId);
    const token = requireNonEmptyString(leaseToken, "leaseToken");
    const retryAt = nextAttemptAt instanceof Date ? nextAttemptAt : new Date(nextAttemptAt);
    if (Number.isNaN(retryAt.getTime())) throw new Error("nextAttemptAt is invalid.");
    return firestore.runTransaction(async (transaction) => {
      const job = serializeWithdrawalJob(await transaction.get(ref));
      if (!job || job.status !== "leased" || job.leaseToken !== token) return false;
      const wakeRequestedAtMs = timestampToMillis(job.webhookWakeRequestedAt);
      const effectiveRetryAt =
        wakeRequestedAtMs != null && wakeRequestedAtMs < retryAt.getTime()
          ? new Date(wakeRequestedAtMs)
          : retryAt;
      transaction.set(
        ref,
        omitUndefined({
          status: "ready",
          phase: asNonEmptyString(phase) ?? undefined,
          nextAttemptAt: effectiveRetryAt,
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          webhookWakeRequestedAt: null,
          lastErrorClass: asNonEmptyString(errorClass),
          lastErrorMessage: asNonEmptyString(errorMessage),
          updatedAt: FieldValue.serverTimestamp(),
        }),
        { merge: true }
      );
      return true;
    });
  }

  async function advanceWithdrawalJobToVerification({
    jobId,
    leaseToken,
    nextAttemptAt = new Date(),
  } = {}) {
    return rescheduleWithdrawalJob({
      jobId,
      leaseToken,
      nextAttemptAt,
      phase: "verify",
      errorClass: null,
      errorMessage: null,
    });
  }

  async function completeWithdrawalJob({ jobId, leaseToken = null } = {}) {
    const ref = withdrawalJobRef(jobId);
    const token = asNonEmptyString(leaseToken);
    return firestore.runTransaction(async (transaction) => {
      const job = serializeWithdrawalJob(await transaction.get(ref));
      if (!job) return false;
      if (job.status === "complete") return true;
      if (token != null && (job.status !== "leased" || job.leaseToken !== token)) {
        return false;
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          status: "complete",
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
          nextAttemptAt: null,
          completedAt: now,
          updatedAt: now,
        },
        { merge: true }
      );
      return true;
    });
  }

  async function ensureWithdrawalJobForAttempt({ withdrawal, attempt, nowMs = Date.now() } = {}) {
    if (!withdrawal || !attempt || attempt.withdrawalId !== withdrawal.withdrawalId) {
      throw new Error("A matching withdrawal and attempt are required.");
    }
    if (isTerminalWithdrawal(withdrawal)) return { created: false, terminal: true };
    const currentMs = Number(nowMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const ref = withdrawalJobRef(attempt.attemptId);
    return firestore.runTransaction(async (transaction) => {
      const existing = serializeWithdrawalJob(await transaction.get(ref));
      if (existing) return { created: false, job: existing };
      const phase = attempt.providerTransferId ? "verify" : "dispatch";
      const document = {
        jobId: attempt.attemptId,
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        driverId: withdrawal.driverId,
        phase,
        status: "ready",
        nextAttemptAt: new Date(currentMs),
        leaseOwner: null,
        leaseToken: null,
        leaseExpiresAt: null,
        attemptCount: 0,
        lastErrorClass: null,
        lastErrorMessage: null,
        dispatchPayloadFingerprint: attempt.dispatchPayloadFingerprint ?? null,
        schemaVersion: WITHDRAWAL_JOB_SCHEMA_VERSION,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        completedAt: null,
      };
      transaction.create(ref, document);
      return { created: true, job: document };
    });
  }

  async function recordWithdrawalWebhookEvent({
    eventId,
    withdrawalId,
    attemptId,
    driverId = null,
    dispatchPayloadFingerprint = null,
    providerTransferId = null,
    providerReference = null,
    providerStatus = null,
    receivedAtMs = Date.now(),
  } = {}) {
    const normalizedEventId = requireNonEmptyString(eventId, "eventId");
    const currentMs = Number(receivedAtMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("receivedAtMs must be a valid timestamp.");
    }
    const eventRef = withdrawalWebhookEventRef(normalizedEventId);
    const normalizedAttemptId = asNonEmptyString(attemptId);
    const normalizedWithdrawalId = asNonEmptyString(withdrawalId);
    const normalizedProviderTransferId = asNonEmptyString(providerTransferId);
    const normalizedProviderReference = asNonEmptyString(providerReference);
    const jobRef = normalizedAttemptId == null ? null : withdrawalJobRef(normalizedAttemptId);
    const attemptRef =
      normalizedAttemptId == null ? null : withdrawalAttemptRef(normalizedAttemptId);
    const withdrawalDocumentRef =
      normalizedWithdrawalId == null ? null : withdrawalRef(normalizedWithdrawalId);
    return firestore.runTransaction(async (transaction) => {
      const existing = await transaction.get(eventRef);
      if (existing.exists) return { idempotent: true };
      const [jobSnapshot, attemptSnapshot, withdrawalSnapshot] = await Promise.all([
        jobRef == null ? Promise.resolve(null) : transaction.get(jobRef),
        attemptRef == null ? Promise.resolve(null) : transaction.get(attemptRef),
        withdrawalDocumentRef == null
          ? Promise.resolve(null)
          : transaction.get(withdrawalDocumentRef),
      ]);
      const job = jobSnapshot == null ? null : serializeWithdrawalJob(jobSnapshot);
      const attempt =
        attemptSnapshot == null ? null : serializeWithdrawalAttempt(attemptSnapshot);
      const withdrawal =
        withdrawalSnapshot == null ? null : serializeWithdrawal(withdrawalSnapshot);
      const receivedAt = new Date(currentMs);
      transaction.create(eventRef, {
        eventId: normalizedEventId,
        withdrawalId: normalizedWithdrawalId,
        attemptId: normalizedAttemptId,
        providerTransferId: normalizedProviderTransferId,
        providerReference: normalizedProviderReference,
        providerStatus: asNonEmptyString(providerStatus),
        receivedAt,
        expireAt: new Date(receivedAt.getTime() + 90 * 24 * 60 * 60 * 1000),
      });
      const candidateConflict =
        attempt != null &&
        attempt.candidateProviderTransferId != null &&
        normalizedProviderTransferId != null &&
        normalizedProviderReference === attempt.providerReference &&
        attempt.candidateProviderTransferId !== normalizedProviderTransferId;
      if (
        candidateConflict &&
        withdrawal != null &&
        withdrawal.activeAttemptId === normalizedAttemptId &&
        !isTerminalWithdrawal(withdrawal)
      ) {
        const reason =
          "Conflicting provider transfer identities were received for one withdrawal attempt.";
        const now = FieldValue.serverTimestamp();
        transaction.set(
          attemptRef,
          {
            status: "review_required",
            reviewReason: reason,
            reviewCode: "PROVIDER_IDENTITY_MISMATCH",
            reviewSource: "flutterwave_webhook",
            updatedAt: now,
          },
          { merge: true }
        );
        transaction.set(
          withdrawalDocumentRef,
          {
            status: "review_required",
            reviewReason: reason,
            reviewCode: "PROVIDER_IDENTITY_MISMATCH",
            reviewSource: "flutterwave_webhook",
            updatedAt: now,
          },
          { merge: true }
        );
        writeWithdrawalProjection(
          transaction,
          withdrawal,
          { status: "review_required", reviewReason: reason, updatedAt: now },
          now
        );
        if (jobRef != null && job?.status !== "complete") {
          transaction.set(
            jobRef,
            {
              status: "complete",
              leaseOwner: null,
              leaseToken: null,
              leaseExpiresAt: null,
              nextAttemptAt: null,
              completedAt: now,
              updatedAt: now,
            },
            { merge: true }
          );
        }
        return { idempotent: false, contradiction: true };
      }
      const recoverableDispatchState = [
        "dispatch_started",
        "dispatch_unknown",
        "dispatch_recovery_waiting",
        "dispatch_recovery_started",
        "dispatch_recovery_stalled",
      ].includes(attempt?.dispatchStatus);
      const canRecordCandidate =
        attempt != null &&
        withdrawal != null &&
        attempt.withdrawalId === normalizedWithdrawalId &&
        withdrawal.activeAttemptId === normalizedAttemptId &&
        withdrawal.status === "processing" &&
        attempt.status === "processing" &&
        attempt.providerTransferId == null &&
        normalizedProviderTransferId != null &&
        normalizedProviderReference === attempt.providerReference &&
        recoverableDispatchState;
      if (canRecordCandidate) {
        transaction.set(
          attemptRef,
          {
            candidateProviderTransferId: normalizedProviderTransferId,
            candidateProviderReference: normalizedProviderReference,
            candidateProviderStatus: asNonEmptyString(providerStatus),
            candidateProviderWebhookEventId: normalizedEventId,
            candidateProviderReceivedAt: receivedAt,
            updatedAt: FieldValue.serverTimestamp(),
          },
          { merge: true }
        );
      }
      if (jobRef != null) {
        if (!job && normalizedWithdrawalId && asNonEmptyString(driverId)) {
          transaction.create(jobRef, {
            jobId: normalizedAttemptId,
            withdrawalId: normalizedWithdrawalId,
            attemptId: normalizedAttemptId,
            driverId: asNonEmptyString(driverId),
            phase: "dispatch",
            status: "ready",
            nextAttemptAt: receivedAt,
            leaseOwner: null,
            leaseToken: null,
            leaseExpiresAt: null,
            attemptCount: 0,
            lastErrorClass: null,
            lastErrorMessage: null,
            dispatchPayloadFingerprint: asNonEmptyString(dispatchPayloadFingerprint),
            schemaVersion: WITHDRAWAL_JOB_SCHEMA_VERSION,
            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            completedAt: null,
          });
        } else if (job && job.status !== "complete") {
          const update =
            job.status === "leased"
              ? { webhookWakeRequestedAt: receivedAt, updatedAt: FieldValue.serverTimestamp() }
              : {
                  status: "ready",
                  nextAttemptAt: receivedAt,
                  leaseOwner: null,
                  leaseToken: null,
                  leaseExpiresAt: null,
                  updatedAt: FieldValue.serverTimestamp(),
                };
          transaction.set(jobRef, update, { merge: true });
        }
      }
      return { idempotent: false, candidateRecorded: canRecordCandidate };
    });
  }

  async function updateWithdrawalDispatcherRuntime({
    workerId,
    status = "running",
    gatewayReady,
    providerTransport = null,
    nowMs = Date.now(),
    lastError = null,
  } = {}) {
    const currentMs = Number(nowMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const now = new Date(currentMs);
    await withdrawalRuntimeRef().set(
      {
        workerId: requireNonEmptyString(workerId, "workerId"),
        status: requireNonEmptyString(status, "status"),
        heartbeatAt: now,
        gatewayReady: gatewayReady === true,
        providerTransport: asNonEmptyString(providerTransport),
        gatewayCheckedAt: now,
        lastError: asNonEmptyString(lastError),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  async function getWithdrawalDispatcherReadiness({ nowMs = Date.now(), maxAgeMs = 90_000 } = {}) {
    const currentMs = Number(nowMs);
    const normalizedMaxAgeMs = Number(maxAgeMs);
    if (!Number.isFinite(currentMs) || currentMs <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    if (!Number.isFinite(normalizedMaxAgeMs) || normalizedMaxAgeMs <= 0) {
      throw new Error("maxAgeMs must be greater than zero.");
    }
    const runtime = await withdrawalRuntimeRef().get();
    if (!runtime.exists) return { ready: false, reason: "dispatcher_missing" };
    const data = runtime.data() ?? {};
    const heartbeatAtMs = timestampToMillis(data.heartbeatAt);
    const heartbeatAgeMs = heartbeatAtMs == null ? null : currentMs - heartbeatAtMs;
    if (heartbeatAgeMs != null && heartbeatAgeMs < -30_000) {
      return { ready: false, reason: "dispatcher_clock_skew", heartbeatAt: data.heartbeatAt ?? null };
    }
    if (heartbeatAgeMs == null || heartbeatAgeMs > normalizedMaxAgeMs) {
      return { ready: false, reason: "dispatcher_stale", heartbeatAt: data.heartbeatAt ?? null };
    }
    if (data.status !== "running" || data.gatewayReady !== true) {
      return { ready: false, reason: "gateway_unavailable", heartbeatAt: data.heartbeatAt ?? null };
    }
    if (data.providerTransport !== "fly_gateway_v1") {
      return { ready: false, reason: "dispatcher_transport_mismatch", heartbeatAt: data.heartbeatAt ?? null };
    }
    return { ready: true, reason: "ready", heartbeatAt: data.heartbeatAt ?? null };
  }

  async function getWithdrawalOperationalHealth({ nowMs = Date.now() } = {}) {
    const now = Number(nowMs);
    if (!Number.isFinite(now) || now <= 0) {
      throw new Error("nowMs must be a valid timestamp.");
    }
    const exactCount = async (query) => {
      if (typeof query.count === "function") {
        const aggregate = await query.count().get();
        return Number(aggregate.data().count ?? 0);
      }
      return (await query.get()).docs.length;
    };
    const readyQuery = withdrawalJobs.where("status", "==", "ready");
    const leasedQuery = withdrawalJobs.where("status", "==", "leased");
    const reviewQuery = withdrawals.where("status", "==", "review_required");
    const processingQuery = withdrawals.where("status", "==", "processing");
    const ambiguousAttemptQuery = withdrawalAttempts
      .where("status", "==", "processing")
      .where("dispatchStatus", "in", [
        "dispatch_unknown",
        "dispatch_recovery_waiting",
        "dispatch_recovery_started",
        "dispatch_recovery_stalled",
      ]);
    const [
      runtimeSnapshot,
      readySnapshot,
      reviewSnapshot,
      processingSnapshot,
      ambiguousAttemptSnapshot,
      readyCount,
      leasedCount,
      expiredLeaseCount,
      reviewRequiredCount,
      processingCount,
      ambiguousAttemptCount,
    ] = await Promise.all([
        withdrawalRuntimeRef().get(),
        readyQuery.orderBy("nextAttemptAt", "asc").limit(1).get(),
        reviewQuery.orderBy("updatedAt", "asc").limit(100).get(),
        processingQuery.orderBy("createdAt", "asc").limit(100).get(),
        ambiguousAttemptQuery.limit(100).get(),
        exactCount(readyQuery),
        exactCount(leasedQuery),
        exactCount(
          leasedQuery.where("leaseExpiresAt", "<=", new Date(now))
        ),
        exactCount(reviewQuery),
        exactCount(processingQuery),
        exactCount(ambiguousAttemptQuery),
      ]);
    const readyJobs = readySnapshot.docs.map(serializeWithdrawalJob).filter(Boolean);
    const reviews = reviewSnapshot.docs.map(serializeWithdrawal).filter(Boolean);
    const processing = processingSnapshot.docs.map(serializeWithdrawal).filter(Boolean);
    const ambiguousAttempts = ambiguousAttemptSnapshot.docs
      .map(serializeWithdrawalAttempt)
      .filter((attempt) => attempt?.status === "processing");
    const age = (value) => {
      const timestamp = timestampToMillis(value);
      return timestamp == null ? null : Math.max(0, now - timestamp);
    };
    const oldestReadyAgeMs = readyJobs.reduce(
      (maximum, job) => Math.max(maximum, age(job.nextAttemptAt) ?? 0),
      0
    );
    const oldestProcessingAgeMs = processing.reduce(
      (maximum, withdrawal) => Math.max(maximum, age(withdrawal.createdAt) ?? 0),
      0
    );
    const oldestAmbiguousAgeMs = ambiguousAttempts.reduce(
      (maximum, attempt) => Math.max(maximum, age(attempt.dispatchStartedAt) ?? 0),
      0
    );
    const runtime = runtimeSnapshot.exists ? runtimeSnapshot.data() ?? {} : {};
    const heartbeatAgeMs = age(runtime.heartbeatAt);
    const dispatcherReady =
      runtime.status === "running" &&
      runtime.gatewayReady === true &&
      runtime.providerTransport === "fly_gateway_v1" &&
      heartbeatAgeMs != null &&
      heartbeatAgeMs <= 120_000;
    const level =
      reviewRequiredCount > 0 ||
      !dispatcherReady ||
      oldestReadyAgeMs > 60_000 ||
      expiredLeaseCount > 0 ||
      oldestAmbiguousAgeMs >= 60 * 60 * 1000 ||
      oldestProcessingAgeMs > 60 * 60 * 1000
        ? "critical"
        : oldestReadyAgeMs > 10_000 ||
            oldestAmbiguousAgeMs >= 10 * 60 * 1000 ||
            oldestProcessingAgeMs > 10 * 60 * 1000
          ? "warning"
          : "ok";
    return {
      level,
      now,
      dispatcher: {
        ready: dispatcherReady,
        status: runtime.status ?? "missing",
        gatewayReady: runtime.gatewayReady === true,
        providerTransport: runtime.providerTransport ?? null,
        heartbeatAgeMs,
        lastError: runtime.lastError ?? null,
      },
      jobs: {
        readyCount,
        leasedCount,
        expiredLeaseCount,
        oldestReadyAgeMs,
      },
      withdrawals: {
        processingCount,
        reviewRequiredCount,
        oldestProcessingAgeMs,
        staleProcessingWithdrawalIds: processing
          .filter((withdrawal) => (age(withdrawal.createdAt) ?? 0) > 10 * 60 * 1000)
          .map((withdrawal) => withdrawal.withdrawalId),
        reviewRequiredWithdrawalIds: reviews.map((withdrawal) => withdrawal.withdrawalId),
      },
      ambiguousRecovery: {
        count: ambiguousAttemptCount,
        sampledProcessingCount: ambiguousAttempts.length,
        oldestAgeMs: oldestAmbiguousAgeMs,
        stalledCount: ambiguousAttempts.filter(
          (attempt) => attempt.dispatchStatus === "dispatch_recovery_stalled"
        ).length,
        attempts: ambiguousAttempts.map((attempt) => ({
          withdrawalId: attempt.withdrawalId,
          attemptId: attempt.attemptId,
          dispatchStatus: attempt.dispatchStatus,
          recoveryCount: attempt.dispatchRecoveryCount,
          ambiguityAgeMs: age(attempt.dispatchStartedAt),
        })),
      },
    };
  }

  async function listProcessingWithdrawalsForReconciliation({
    olderThan,
    limit = 25,
  } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }
    const snapshot = await withdrawals
      .where("status", "==", "processing")
      .where("createdAt", "<=", cutoff)
      .orderBy("createdAt", "asc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function listProcessingWithdrawalAttemptsForReconciliation({
    olderThan,
    limit = 25,
  } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }
    const snapshot = await withdrawalAttempts
      .where("status", "==", "processing")
      .where("createdAt", "<=", cutoff)
      .orderBy("createdAt", "asc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawalAttempt(doc)).filter(Boolean);
  }

  async function listReviewRequiredWithdrawalsForAlert({ olderThan, limit = 25 } = {}) {
    const safeLimit = Number.isInteger(limit) && limit > 0 ? limit : 25;
    const cutoff = olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }
    const snapshot = await withdrawals
      .where("status", "==", "review_required")
      .where("updatedAt", "<=", cutoff)
      .orderBy("updatedAt", "asc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeWithdrawal(doc)).filter(Boolean);
  }

  async function getWalletSecurity(userId) {
    const snapshot = await walletSecurityRef(userId).get();
    return serializeWalletSecurity(snapshot);
  }

  async function setWalletPin({
    userId,
    walletPinHash,
    walletPinSalt,
    walletPinAlgorithm,
  } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedHash = requireNonEmptyString(walletPinHash, "walletPinHash");
    const normalizedSalt = requireNonEmptyString(walletPinSalt, "walletPinSalt");
    const normalizedAlgorithm = requireNonEmptyString(
      walletPinAlgorithm,
      "walletPinAlgorithm"
    );
    const ref = walletSecurityRef(normalizedUserId);
    const walletDocumentRef = walletRef(normalizedUserId);

    await firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          userId: normalizedUserId,
          walletPinHash: normalizedHash,
          walletPinSalt: normalizedSalt,
          walletPinAlgorithm: normalizedAlgorithm,
          walletPinUpdatedAt: now,
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          pinLastFailedAt: null,
          updatedAt: now,
          ...(snapshot.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      );
    });

    return getWalletSecurity(normalizedUserId);
  }

  async function recordWalletPinFailure({
    userId,
    maxAttempts,
    lockDurationMs,
    nowMs = Date.now(),
  } = {}) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const normalizedMaxAttempts = Number(maxAttempts);
    const normalizedLockDurationMs = Number(lockDurationMs);
    if (!Number.isInteger(normalizedMaxAttempts) || normalizedMaxAttempts <= 0) {
      throw new Error("maxAttempts must be a positive integer.");
    }
    if (
      !Number.isFinite(normalizedLockDurationMs) ||
      normalizedLockDurationMs <= 0
    ) {
      throw new Error("lockDurationMs must be a positive number.");
    }

    const ref = walletSecurityRef(normalizedUserId);
    const walletDocumentRef = walletRef(normalizedUserId);
    let nextSecurity = null;
    await firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      if (!snapshot.exists) {
        const error = new Error("Wallet PIN security record not found.");
        error.code = "wallet/security-not-found";
        throw error;
      }

      const data = snapshot.data() ?? {};
      const failedAttempts = Math.max(0, Number(data.pinFailedAttempts ?? 0)) + 1;
      const locked = failedAttempts >= normalizedMaxAttempts;
      const lockUntil = locked
        ? new Date(Number(nowMs) + normalizedLockDurationMs)
        : null;
      const update = {
        pinFailedAttempts: failedAttempts,
        pinLastFailedAt: FieldValue.serverTimestamp(),
        pinLockedUntil: lockUntil,
        updatedAt: FieldValue.serverTimestamp(),
      };
      transaction.set(ref, update, { merge: true });
      nextSecurity = serializeWalletSecurity({
        id: normalizedUserId,
        exists: true,
        data() {
          return { ...data, ...update };
        },
      });
    });

    return nextSecurity;
  }

  async function resetWalletPinFailures(userId) {
    const normalizedUserId = requireNonEmptyString(userId, "userId");
    const ref = walletSecurityRef(normalizedUserId);
    const walletDocumentRef = walletRef(normalizedUserId);
    await firestore.runTransaction(async (transaction) => {
      const [snapshot, walletSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(walletDocumentRef),
      ]);
      assertWalletMutationsAllowed(walletSnapshot.data() ?? {});
      if (!snapshot.exists) return;
      transaction.set(
        ref,
        {
          pinFailedAttempts: 0,
          pinLockedUntil: null,
          pinLastFailedAt: null,
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true }
      );
    });

    return getWalletSecurity(normalizedUserId);
  }

  // Legacy compatibility only. The live payment controller writes terminal
  // schema-v2 operations and must not call this received-state helper.
  async function startWalletPaymentAttempt({
    studentId,
    driverId,
    amount,
    clientRequestId,
    commissionAmount = 0,
    serviceChargeAmount = 0,
    walletDebitAmount = null,
    totalPlatformFeeAmount = null,
    pricingPolicyVersion = "qr_payment_v1",
  } = {}) {
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const proposedPricing = normalizeQrPaymentPricing({
      amount,
      commissionAmount,
      serviceChargeAmount,
      walletDebitAmount,
      totalPlatformFeeAmount,
      pricingPolicyVersion,
    });
    const normalizedAmount = proposedPricing.amount;

    const ref = walletPaymentAttemptRef({
      studentId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });
    return firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const existing = serializeWalletPaymentAttempt(snapshot);
      if (
        existing &&
        (existing.studentId !== normalizedStudentId ||
          existing.driverId !== normalizedDriverId ||
          existing.amount !== normalizedAmount)
      ) {
        const error = new Error(
          "Payment request conflicts with a previous request."
        );
        error.code = "wallet/idempotency-conflict";
        throw error;
      }

      const now = FieldValue.serverTimestamp();
      const alreadySuccessful = existing?.status === "successful";
      const pricing = existing
        ? normalizeQrPaymentPricing({
            amount: existing.amount,
            commissionAmount:
              existing.commissionAmount ?? proposedPricing.commissionAmount,
            serviceChargeAmount: existing.serviceChargeAmount ?? 0,
            walletDebitAmount:
              existing.walletDebitAmount ?? existing.amount,
            totalPlatformFeeAmount: existing.totalPlatformFeeAmount,
            pricingPolicyVersion: existing.pricingPolicyVersion,
          })
        : proposedPricing;
      const update = {
        attemptId: ref.path.split("/").pop(),
        clientRequestId: normalizedClientRequestId,
        studentId: normalizedStudentId,
        driverId: normalizedDriverId,
        amount: normalizedAmount,
        driverAmount: pricing.driverAmount,
        commissionAmount: pricing.commissionAmount,
        serviceChargeAmount: pricing.serviceChargeAmount,
        walletDebitAmount: pricing.walletDebitAmount,
        totalPlatformFeeAmount: pricing.totalPlatformFeeAmount,
        pricingPolicyVersion: pricing.pricingPolicyVersion,
        currency: WALLET_CURRENCY,
        status: alreadySuccessful ? "successful" : "received",
        adminResolutionBucket: alreadySuccessful
          ? deriveAdminPaymentBucket(existing)
          : ADMIN_PAYMENT_BUCKETS.OUTCOME_UNKNOWN,
        requestCount: Number(existing?.requestCount ?? 0) + 1,
        idempotentRetryCount:
          Number(existing?.idempotentRetryCount ?? 0) +
          (alreadySuccessful ? 1 : 0),
        receivedAt: existing?.receivedAt ?? now,
        lastRequestAt: now,
        updatedAt: now,
        ...(alreadySuccessful
          ? {}
          : {
              failureCode: null,
              failureMessage: null,
              failedAt: null,
            }),
        ...(snapshot.exists ? {} : { createdAt: now }),
      };
      transaction.set(ref, update, { merge: true });
      return {
        ...(existing ?? {}),
        ...update,
      };
    });
  }

  // Legacy compatibility only. Authorization evidence for schema-v2 payments
  // is committed atomically with the terminal payment operation.
  async function markWalletPaymentAttemptAuthorized({
    studentId,
    clientRequestId,
  } = {}) {
    const ref = walletPaymentAttemptRef({ studentId, clientRequestId });
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) {
        throw new Error("Wallet payment attempt not found.");
      }
      const attempt = serializeWalletPaymentAttempt(snapshot);
      if (["successful", "failed", "review_required"].includes(attempt?.status)) return;
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          status: "authorized",
          adminResolutionBucket: ADMIN_PAYMENT_BUCKETS.OUTCOME_UNKNOWN,
          authorizedAt: now,
          failureCode: null,
          failureMessage: null,
          failedAt: null,
          updatedAt: now,
        },
        { merge: true }
      );
    });
  }

  async function markWalletPaymentAttemptFailed({
    studentId,
    driverId = null,
    amount = null,
    clientRequestId,
    commissionAmount = 0,
    serviceChargeAmount = 0,
    walletDebitAmount = null,
    totalPlatformFeeAmount = null,
    pricingPolicyVersion = "qr_payment_v1",
    authorizationCredentialUpdatedAt = null,
    failureCode,
    failureMessage = null,
    reviewRequired = false,
  } = {}) {
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedFailureCode = requireNonEmptyString(
      failureCode,
      "failureCode"
    );
    const normalizedDriverId = asNonEmptyString(driverId);
    const proposedPricing =
      amount == null
        ? null
        : normalizeQrPaymentPricing({
            amount,
            commissionAmount,
            serviceChargeAmount,
            walletDebitAmount,
            totalPlatformFeeAmount,
            pricingPolicyVersion,
          });
    const ref = walletPaymentAttemptRef({
      studentId: normalizedStudentId,
      clientRequestId,
    });
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const attempt = serializeWalletPaymentAttempt(snapshot);
      if (["successful", "failed", "review_required"].includes(attempt?.status)) return;
      if (
        attempt &&
        ((normalizedDriverId != null && attempt.driverId !== normalizedDriverId) ||
          (proposedPricing != null && attempt.amount !== proposedPricing.amount))
      ) {
        const error = new Error(
          "Payment request conflicts with a previous request."
        );
        error.code = "wallet/idempotency-conflict";
        throw error;
      }

      // Legacy reconciliation can still close an existing received/authorized
      // record without supplying payment details. New terminal failures always
      // include the complete immutable payment identity and pricing snapshot.
      if (
        !snapshot.exists &&
        (normalizedDriverId == null || proposedPricing == null)
      ) {
        return;
      }
      const now = FieldValue.serverTimestamp();
      transaction.set(
        ref,
        {
          recordType: "wallet_payment",
          schemaVersion: WALLET_PAYMENT_OPERATION_SCHEMA_VERSION,
          attemptId: ref.path.split("/").pop(),
          clientRequestId: normalizeClientRequestId(clientRequestId),
          studentId: normalizedStudentId,
          ...(normalizedDriverId == null
            ? {}
            : { driverId: normalizedDriverId }),
          ...(proposedPricing == null
            ? {}
            : {
                amount: proposedPricing.amount,
                driverAmount: proposedPricing.driverAmount,
                commissionAmount: proposedPricing.commissionAmount,
                serviceChargeAmount: proposedPricing.serviceChargeAmount,
                walletDebitAmount: proposedPricing.walletDebitAmount,
                totalPlatformFeeAmount:
                  proposedPricing.totalPlatformFeeAmount,
                pricingPolicyVersion: proposedPricing.pricingPolicyVersion,
                currency: WALLET_CURRENCY,
                authorizationMethod: "wallet_pin",
                authorizationCredentialUpdatedAt:
                  authorizationCredentialUpdatedAt ?? null,
                authorizedAt: now,
              }),
          status: reviewRequired ? "review_required" : "failed",
          adminResolutionBucket: reviewRequired
            ? ADMIN_PAYMENT_BUCKETS.AUDIT_MISMATCH
            : ADMIN_PAYMENT_BUCKETS.NOT_COMPLETED,
          failureCode: normalizedFailureCode,
          failureMessage: asNonEmptyString(failureMessage),
          failedAt: now,
          updatedAt: now,
          ...(snapshot.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      );
    });
  }

  async function payDriverWithWallet({
    txId,
    studentId,
    driverId,
    amount,
    clientRequestId,
    studentDisplayName = null,
    authorizationCredentialUpdatedAt = null,
    pinFailureStateToClear = null,
    transactionDiagnosticsSink = null,
  } = {}) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedDriverId = requireNonEmptyString(driverId, "driverId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const normalizedStudentDisplayName = asNonEmptyString(studentDisplayName);
    const proposedPricing = buildQrPaymentPricing({ amount });
    const normalizedAmount = proposedPricing.amount;
    const expectedPinFailureState = normalizePinFailureStateSnapshot(
      pinFailureStateToClear
    );

    if (normalizedStudentId === normalizedDriverId) {
      const error = new Error("Student cannot pay self.");
      error.code = "wallet/self-payment";
      throw error;
    }
    const studentWalletRef = walletRef(normalizedStudentId);
    const driverWalletRef = walletRef(normalizedDriverId);
    const driverProfileRef = driverPaymentProfileRef(normalizedDriverId);
    const transactionDocumentRef = transactionRef(normalizedTxId);
    const studentLedgerRef = ledgerRef(`ledger_${normalizedTxId}_student`);
    const driverLedgerRef = ledgerRef(`ledger_${normalizedTxId}_driver`);
    const legacyIdempotencyRef = paymentIdempotencyRef({
      userId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });
    const paymentAttemptRef = walletPaymentAttemptRef({
      studentId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });
    const studentSecurityRef = walletSecurityRef(normalizedStudentId);

    const transactionStartedAtMs = Date.now();
    let transactionAttemptCount = 0;
    const paymentPromise = firestore.runTransaction(async (transaction) => {
      // Firestore can invoke a transaction callback more than once when a
      // document changes concurrently. Counting callback invocations gives the
      // load-test and production logs contention evidence without adding any
      // database work to the financial transaction.
      transactionAttemptCount += 1;
      const paymentOperationSnapshot = await transaction.get(paymentAttemptRef);
      const paymentOperation = serializeWalletPaymentAttempt(
        paymentOperationSnapshot
      );
      if (
        paymentOperation &&
        (paymentOperation.studentId !== normalizedStudentId ||
          (paymentOperation.driverId != null &&
            paymentOperation.driverId !== normalizedDriverId) ||
          paymentOperation.amount !== normalizedAmount)
      ) {
        const error = new Error(
          "Payment request conflicts with a previous request."
        );
        error.code = "wallet/idempotency-conflict";
        throw error;
      }

      if (paymentOperation?.status === "successful") {
        // Operations written before schema v2 stored the response balance only
        // in payment_idempotency. Read that immutable legacy row on old retries;
        // new retries resolve from this single operation document.
        let responseRecord = paymentOperationSnapshot.data() ?? {};
        if (paymentOperation.walletBalanceAfter == null) {
          const legacySnapshot = await transaction.get(legacyIdempotencyRef);
          if (!legacySnapshot.exists) {
            const error = new Error(
              "Successful payment operation is missing its recovery snapshot."
            );
            error.code = "wallet/data-integrity";
            throw error;
          }
          responseRecord = legacySnapshot.data() ?? {};
        }
        if (
          (responseRecord.userId != null &&
            responseRecord.userId !== normalizedStudentId) ||
          responseRecord.driverId !== normalizedDriverId ||
          Number(responseRecord.amount) !== normalizedAmount
        ) {
          const error = new Error(
            "Payment request conflicts with a previous request."
          );
          error.code = "wallet/idempotency-conflict";
          throw error;
        }

        return buildIdempotentWalletPaymentResult(responseRecord, {
          schemaVersion: paymentOperation.schemaVersion,
        });
      }

      if (["failed", "review_required"].includes(paymentOperation?.status)) {
        const error = new Error(
          "Payment request was already finalized without a transfer."
        );
        error.code = "wallet/idempotency-conflict";
        throw error;
      }

      if (paymentOperation == null) {
        const legacySnapshot = await transaction.get(legacyIdempotencyRef);
        if (legacySnapshot.exists) {
          const legacyRecord = legacySnapshot.data() ?? {};
          if (
            legacyRecord.userId !== normalizedStudentId ||
            legacyRecord.driverId !== normalizedDriverId ||
            Number(legacyRecord.amount) !== normalizedAmount
          ) {
            const error = new Error(
              "Payment request conflicts with a previous request."
            );
            error.code = "wallet/idempotency-conflict";
            throw error;
          }
          return buildIdempotentWalletPaymentResult(legacyRecord);
        }
      }

      const [
        studentWalletSnapshot,
        driverWalletSnapshot,
        driverProfileSnapshot,
        studentSecuritySnapshot,
      ] = await Promise.all([
        transaction.get(studentWalletRef),
        transaction.get(driverWalletRef),
        transaction.get(driverProfileRef),
        // Keep clean payments off the wallet-security document entirely.
        expectedPinFailureState == null
          ? Promise.resolve(null)
          : transaction.get(studentSecurityRef),
      ]);

      // The backend pricing policy is authoritative. A legacy non-terminal
      // attempt may preserve audit history, but it cannot influence the money
      // moved by this transaction.
      const pricing = proposedPricing;
      const {
        driverAmount,
        commissionAmount: normalizedCommissionAmount,
        serviceChargeAmount: normalizedServiceChargeAmount,
        walletDebitAmount: normalizedWalletDebitAmount,
        totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
      } = pricing;

      if (!studentWalletSnapshot.exists) {
        const error = new Error("Student wallet not found.");
        error.code = "wallet/student-wallet-not-found";
        throw error;
      }

      if (!driverProfileSnapshot.exists) {
        const error = new Error("Driver payment profile not found.");
        error.code = "wallet/driver-not-found";
        throw error;
      }
      const driverProfile = serializeDriverPaymentProfile(driverProfileSnapshot);
      if (
        !driverProfile ||
        driverProfile.isActive !== true ||
        driverProfile.canReceivePayment !== true
      ) {
        const error = new Error("Driver cannot receive payment.");
        error.code = "wallet/driver-payment-disabled";
        throw error;
      }
      const normalizedDriverDisplayName = asNonEmptyString(
        driverProfile.displayName
      );

      assertWalletSpendingEnabled();
      const studentWallet = studentWalletSnapshot.data();
      const driverWallet = driverWalletSnapshot.data();
      const studentBefore = requireProjection(normalizedStudentId, studentWallet);
      const driverBefore = requireProjection(normalizedDriverId, driverWallet);
      assertWalletMutationsAllowed(studentWallet);
      assertWalletMutationsAllowed(driverWallet);
      const studentTotalSpentBefore = (studentWallet.totalSpent ?? 0);
      const driverTotalReceivedBefore = (driverWallet.totalReceived ?? 0);
      if (![studentTotalSpentBefore, driverTotalReceivedBefore]
        .every((amount) => Number.isSafeInteger(amount) && amount >= 0)) {
        const error = new Error("Wallet activity totals are invalid.");
        error.code = "wallet/data-integrity";
        throw error;
      }
      const now = FieldValue.serverTimestamp();
      const posting = buildAccountingPosting({
      createdAt: now,
      journal: {
        journalId: "qr_" + normalizedTxId,
        sourceType: "wallet_qr_payment",
        sourceId: normalizedTxId,
        idempotencyKey: "qr_" + normalizedTxId,
        currency: WALLET_CURRENCY,
        occurredAt: now,
        metadata: { clientRequestId: normalizedClientRequestId },
      },
      entries: [
        userAccountingLine(buildUserAvailableLiabilityAccountId(normalizedStudentId),
          normalizedStudentId, money.wholeNairaToKobo(normalizedWalletDebitAmount), 0),
        userAccountingLine(buildUserAvailableLiabilityAccountId(normalizedDriverId),
          normalizedDriverId, 0, money.wholeNairaToKobo(driverAmount)),
        ...(normalizedTotalPlatformFeeAmount === 0 ? [] : [
          platformAccountingLine(buildPlatformFeeRevenueAccountId("qr_fee"),
            "revenue", 0, money.wholeNairaToKobo(normalizedTotalPlatformFeeAmount)),
        ]),
      ],
    });
      const reference = postingReference("qr", paymentAttemptRef.path.split("/").pop(), posting.journalId);
      const studentProjection = projectPosting(normalizedStudentId, studentBefore, posting, reference);
      const driverProjection = projectPosting(normalizedDriverId, driverBefore, posting, reference);
      const studentBalanceBefore = studentBefore.availableKobo / 100;
      const studentBalanceAfter = studentProjection.fields.availableBalance;
      const driverBalanceBefore = driverBefore.availableKobo / 100;
      const driverBalanceAfter = driverProjection.fields.availableBalance;
      const shouldClearPinFailures =
        expectedPinFailureState != null &&
        studentSecuritySnapshot?.exists === true &&
        // Do not erase a failed attempt recorded after PIN verification.
        pinFailureStateMatches(
          studentSecuritySnapshot.data() ?? {},
          expectedPinFailureState
        );

      transaction.create(transactionDocumentRef, {
        txId: normalizedTxId,
        userId: normalizedStudentId,
        activityOwnerId: normalizedDriverId,
        activitySchemaVersion: WALLET_ACTIVITY_SCHEMA_VERSION,
        type: "permanent_qr_payment",
        direction: "debit",
        fromUserId: normalizedStudentId,
        fromUserName: normalizedStudentDisplayName,
        toUserId: normalizedDriverId,
        toUserName: normalizedDriverDisplayName,
        amount: normalizedAmount,
        walletDebitAmount: normalizedWalletDebitAmount,
        serviceChargeAmount: normalizedServiceChargeAmount,
        totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
        currency: WALLET_CURRENCY,
        commissionAmount: normalizedCommissionAmount,
        driverAmount,
        pricingPolicyVersion: pricing.pricingPolicyVersion,
        status: "successful",
        source: "driver_permanent_qr",
        clientRequestId: normalizedClientRequestId,
        createdAt: now,
        updatedAt: now,
      });

      transaction.set(
        studentWalletRef,
        {
          ...studentProjection.fields,
          totalSpent: money.addWholeNaira(studentTotalSpentBefore, normalizedWalletDebitAmount),
          currency: WALLET_CURRENCY,
          updatedAt: now,
        },
        { merge: true }
      );

      transaction.set(driverWalletRef, {
        ...driverProjection.fields,
        totalReceived: money.addWholeNaira(driverTotalReceivedBefore, driverAmount),
        updatedAt: now,
      }, { merge: true });

      transaction.create(studentLedgerRef, {
        ...studentProjection.ledger,
        ledgerId: studentLedgerRef.path.split("/").pop(),
        userId: normalizedStudentId,
        walletTransactionId: normalizedTxId,
        transactionId: normalizedTxId,
        direction: "debit",
        type: "qr_payment_sent",
        amount: normalizedWalletDebitAmount,
        grossAmount: normalizedAmount,
        serviceChargeAmount: normalizedServiceChargeAmount,
        commissionAmount: normalizedCommissionAmount,
        totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
        currency: WALLET_CURRENCY,
        balanceBefore: studentBalanceBefore,
        balanceAfter: studentBalanceAfter,
        counterpartyUserId: normalizedDriverId,
        counterpartyName: normalizedDriverDisplayName,
        source: "driver_permanent_qr",
        createdAt: now,
      });

      transaction.create(driverLedgerRef, {
        ...driverProjection.ledger,
        ledgerId: driverLedgerRef.path.split("/").pop(),
        userId: normalizedDriverId,
        walletTransactionId: normalizedTxId,
        transactionId: normalizedTxId,
        direction: "credit",
        type: "qr_payment_received",
        amount: driverAmount,
        grossAmount: normalizedAmount,
        commissionAmount: normalizedCommissionAmount,
        serviceChargeAmount: normalizedServiceChargeAmount,
        totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
        currency: WALLET_CURRENCY,
        balanceBefore: driverBalanceBefore,
        balanceAfter: driverBalanceAfter,
        counterpartyUserId: normalizedStudentId,
        counterpartyName: normalizedStudentDisplayName,
        source: "driver_permanent_qr",
        createdAt: now,
      });

      transaction.set(
        paymentAttemptRef,
        {
          recordType: "wallet_payment",
          schemaVersion: WALLET_PAYMENT_OPERATION_SCHEMA_VERSION,
          attemptId: paymentAttemptRef.path.split("/").pop(),
          clientRequestId: normalizedClientRequestId,
          studentId: normalizedStudentId,
          driverId: normalizedDriverId,
          studentDisplayName: normalizedStudentDisplayName,
          driverDisplayName: normalizedDriverDisplayName,
          amount: normalizedAmount,
          walletDebitAmount: normalizedWalletDebitAmount,
          serviceChargeAmount: normalizedServiceChargeAmount,
          driverAmount,
          commissionAmount: normalizedCommissionAmount,
          totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
          pricingPolicyVersion: pricing.pricingPolicyVersion,
          currency: WALLET_CURRENCY,
          status: "successful",
          adminResolutionBucket: ADMIN_PAYMENT_BUCKETS.HEALTHY,
          transactionId: normalizedTxId,
          walletBalanceAfter: studentBalanceAfter,
          authorizationMethod: "wallet_pin",
          authorizationCredentialUpdatedAt:
            authorizationCredentialUpdatedAt ?? null,
          authorizedAt: now,
          posting,
          journal: {
            studentDebitAmount: normalizedWalletDebitAmount,
            driverCreditAmount: driverAmount,
            platformFeeCreditAmount: normalizedTotalPlatformFeeAmount,
            balanced:
              normalizedWalletDebitAmount ===
              driverAmount + normalizedTotalPlatformFeeAmount,
          },
          requestCount: Number(paymentOperation?.requestCount ?? 0) + 1,
          idempotentRetryCount: Number(
            paymentOperation?.idempotentRetryCount ?? 0
          ),
          completedAt: now,
          failureCode: null,
          failureMessage: null,
          failedAt: null,
          updatedAt: now,
          ...(paymentOperationSnapshot.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      );

      if (shouldClearPinFailures) {
        transaction.set(
          studentSecurityRef,
          {
            pinFailedAttempts: 0,
            pinLockedUntil: null,
            pinLastFailedAt: null,
            updatedAt: now,
          },
          { merge: true }
        );
      }

      return {
        idempotent: false,
        txId: normalizedTxId,
        driverId: normalizedDriverId,
        driverDisplayName: normalizedDriverDisplayName,
        amount: normalizedAmount,
        driverAmount,
        commissionAmount: normalizedCommissionAmount,
        serviceChargeAmount: normalizedServiceChargeAmount,
        walletDebitAmount: normalizedWalletDebitAmount,
        totalPlatformFeeAmount: normalizedTotalPlatformFeeAmount,
        pricingPolicyVersion: pricing.pricingPolicyVersion,
        walletBalance: studentBalanceAfter,
        paymentOperationSchemaVersion:
          WALLET_PAYMENT_OPERATION_SCHEMA_VERSION,
      };
    });
    let paymentResult;
    let transactionDiagnostics;
    try {
      paymentResult = await paymentPromise;
    } finally {
      transactionDiagnostics = {
        attemptCount: transactionAttemptCount,
        durationMs: Date.now() - transactionStartedAtMs,
      };
      if (transactionDiagnosticsSink != null &&
          typeof transactionDiagnosticsSink === "object") {
        transactionDiagnosticsSink.attemptCount = transactionDiagnostics.attemptCount;
        transactionDiagnosticsSink.durationMs = transactionDiagnostics.durationMs;
      }
    }
    return {
      ...paymentResult,
      transactionDiagnostics,
    };
  }

  function adminPaymentAttemptQuery({
    bucket = null,
    studentId = null,
    driverId = null,
    from = null,
    to = null,
  } = {}) {
    let query = walletPaymentAttempts.where("currency", "==", WALLET_CURRENCY);
    if (bucket != null) {
      if (!ADMIN_PAYMENT_BUCKET_VALUES.includes(bucket)) {
        const error = new Error("Invalid payment resolution bucket.");
        error.code = "wallet/invalid-admin-filter";
        throw error;
      }
      query = query.where("adminResolutionBucket", "==", bucket);
    }
    if (studentId != null) {
      query = query.where(
        "studentId",
        "==",
        requireNonEmptyString(studentId, "studentId")
      );
    }
    if (driverId != null) {
      query = query.where(
        "driverId",
        "==",
        requireNonEmptyString(driverId, "driverId")
      );
    }
    if (from != null) query = query.where("createdAt", ">=", from);
    if (to != null) query = query.where("createdAt", "<=", to);
    return query;
  }

  async function listAdminWalletPaymentAttemptsPage({
    limit = ADMIN_LIST_DEFAULT_LIMIT,
    cursor = null,
    bucket = null,
    studentId = null,
    driverId = null,
    from = null,
    to = null,
  } = {}) {
    const safeLimit = safeAdminListLimit(limit);
    let query = adminPaymentAttemptQuery({
      bucket,
      studentId,
      driverId,
      from,
      to,
    })
      .orderBy("createdAt", "desc")
      .orderBy(FieldPath.documentId(), "desc");
    const decodedCursor = decodeAdminListCursor(cursor);
    if (decodedCursor != null) {
      query = query.startAfter(decodedCursor.createdAt, decodedCursor.id);
    }
    const snapshot = await query.limit(safeLimit + 1).get();
    const hasMore = snapshot.docs.length > safeLimit;
    const pageDocs = snapshot.docs.slice(0, safeLimit);
    return {
      records: pageDocs
      .map((doc) => serializeWalletPaymentAttempt(doc))
        .filter(Boolean),
      pageInfo: {
        limit: safeLimit,
        hasMore,
        nextCursor:
          hasMore && pageDocs.length > 0
            ? encodeAdminListCursor(pageDocs[pageDocs.length - 1])
            : null,
      },
    };
  }

  async function listAdminWalletPaymentAttempts(options = {}) {
    const page = await listAdminWalletPaymentAttemptsPage(options);
    return page.records;
  }

  async function getAdminPaymentSummary({
    studentId = null,
    driverId = null,
    from = null,
    to = null,
  } = {}) {
    const baseOptions = { studentId, driverId, from, to };
    const [total, ...counts] = await Promise.all([
      countQuery(adminPaymentAttemptQuery(baseOptions)),
      ...ADMIN_PAYMENT_BUCKET_VALUES.map((bucket) =>
        countQuery(adminPaymentAttemptQuery({ ...baseOptions, bucket }))
      ),
    ]);
    return {
      total,
      checks: Object.fromEntries(
        ADMIN_PAYMENT_BUCKET_VALUES.map((bucket, index) => [
          bucket,
          counts[index],
        ])
      ),
      classificationPending: Math.max(
        0,
        total - counts.reduce((sum, count) => sum + count, 0)
      ),
    };
  }

  async function findAdminWalletPaymentAttempts(
    search,
    { limit = ADMIN_LIST_DEFAULT_LIMIT } = {}
  ) {
    const normalizedSearch = requireNonEmptyString(search, "search");
    const safeLimit = safeAdminListLimit(limit);
    const [direct, byRequest, byStudent, byDriver, byTransaction] =
      await Promise.all([
        walletPaymentAttempts.doc(normalizedSearch).get(),
        walletPaymentAttempts
          .where("clientRequestId", "==", normalizedSearch)
          .limit(safeLimit)
          .get(),
        walletPaymentAttempts
          .where("studentId", "==", normalizedSearch)
          .limit(safeLimit)
          .get(),
        walletPaymentAttempts
          .where("driverId", "==", normalizedSearch)
          .limit(safeLimit)
          .get(),
        walletPaymentAttempts
          .where("transactionId", "==", normalizedSearch)
          .limit(safeLimit)
          .get(),
      ]);
    const records = new Map();
    for (const snapshot of [
      direct,
      ...byRequest.docs,
      ...byStudent.docs,
      ...byDriver.docs,
      ...byTransaction.docs,
    ]) {
      const attempt = serializeWalletPaymentAttempt(snapshot);
      if (attempt != null) records.set(attempt.attemptId, attempt);
    }
    return Array.from(records.values())
      .sort(
        (left, right) =>
          (timestampToMillis(right.createdAt) ?? 0) -
          (timestampToMillis(left.createdAt) ?? 0)
      )
      .slice(0, safeLimit);
  }

  async function listStaleWalletPaymentAttempts({
    olderThan,
    limit = 25,
  } = {}) {
    const cutoff =
      olderThan instanceof Date ? olderThan : new Date(Number(olderThan));
    if (Number.isNaN(cutoff.getTime())) {
      throw new Error("olderThan must be a valid Date or timestamp.");
    }
    const safeLimit =
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 25;
    const snapshots = await Promise.all(
      ["received", "authorized"].map((status) =>
        walletPaymentAttempts
          .where("status", "==", status)
          .where("updatedAt", "<=", cutoff)
          .orderBy("updatedAt", "asc")
          .limit(safeLimit)
          .get()
      )
    );
    return snapshots
      .flatMap((snapshot) => snapshot.docs)
      .map((doc) => serializeWalletPaymentAttempt(doc))
      .filter(Boolean)
      .sort(
        (left, right) =>
          timestampToMillis(left.updatedAt) - timestampToMillis(right.updatedAt)
      )
      .slice(0, safeLimit);
  }

  async function listAdminQrPayments({ limit = 50 } = {}) {
    const safeLimit =
      Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 50;
    const snapshot = await transactions
      .where("type", "==", "permanent_qr_payment")
      .orderBy("createdAt", "desc")
      .limit(safeLimit)
      .get();
    return snapshot.docs.map((doc) => serializeQrPayment(doc)).filter(Boolean);
  }

  async function getWalletPaymentAttemptForAdmin(attemptId) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    return serializeWalletPaymentAttempt(
      await walletPaymentAttempts.doc(normalizedAttemptId).get()
    );
  }

  async function getQrPaymentForAdmin(txId) {
    return serializeQrPayment(await transactionRef(txId).get());
  }

  async function getPaymentLedgerForAdmin(txId, side) {
    const normalizedTxId = requireNonEmptyString(txId, "txId");
    const normalizedSide = requireNonEmptyString(side, "side");
    if (!new Set(["student", "driver"]).has(normalizedSide)) {
      throw new Error("side must be student or driver.");
    }
    return serializePaymentLedger(
      await ledgerRef(`ledger_${normalizedTxId}_${normalizedSide}`).get()
    );
  }

  async function getPaymentIdempotencyForAdmin({
    studentId,
    clientRequestId,
  } = {}) {
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const operationSnapshot = await walletPaymentAttemptRef({
      studentId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    }).get();
    const operation = serializeWalletPaymentAttempt(operationSnapshot);
    if (operation?.status === "successful") {
      return {
        idempotencyId: operation.attemptId,
        userId: operation.studentId,
        clientRequestId: operation.clientRequestId,
        transactionId: operation.transactionId,
        driverId: operation.driverId,
        amount: operation.amount,
        driverAmount: operation.driverAmount,
        commissionAmount: operation.commissionAmount,
        walletBalanceAfter: operation.walletBalanceAfter,
        createdAt: operation.createdAt,
      };
    }

    const ref = paymentIdempotencyRef({
      userId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });
    const snapshot = await ref.get();
    if (!snapshot.exists) return null;
    const data = snapshot.data() ?? {};
    return {
      idempotencyId: snapshot.id,
      userId: data.userId ?? null,
      clientRequestId: data.clientRequestId ?? null,
      transactionId: data.transactionId ?? null,
      driverId: data.driverId ?? null,
      amount: Number(data.amount ?? 0),
      driverAmount: Number(data.driverAmount ?? data.amount ?? 0),
      commissionAmount: Number(data.commissionAmount ?? 0),
      walletBalanceAfter:
        data.walletBalanceAfter == null
          ? null
          : Number(data.walletBalanceAfter),
      createdAt: data.createdAt ?? null,
    };
  }

  async function recordWalletPaymentReconciliation({
    attemptId,
    adminId,
    resolutionBucket,
    status = null,
    transactionId = null,
  } = {}) {
    const normalizedAttemptId = requireNonEmptyString(attemptId, "attemptId");
    const normalizedAdminId = requireNonEmptyString(adminId, "adminId");
    const normalizedResolutionBucket = requireNonEmptyString(
      resolutionBucket,
      "resolutionBucket"
    );
    const ref = walletPaymentAttempts.doc(normalizedAttemptId);
    await firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      const now = FieldValue.serverTimestamp();
      const normalizedStatus = asNonEmptyString(status);
      const persistedBucket =
        ADMIN_PAYMENT_BUCKET_VALUES.includes(normalizedResolutionBucket)
          ? normalizedResolutionBucket
          : normalizedStatus === "successful"
            ? ADMIN_PAYMENT_BUCKETS.HEALTHY
            : deriveAdminPaymentBucket({
                ...(snapshot.data?.() ?? {}),
                status: normalizedStatus,
              });
      transaction.set(
        ref,
        {
          attemptId: normalizedAttemptId,
          lastReconciledAt: now,
          lastReconciledBy: normalizedAdminId,
          lastResolutionBucket: normalizedResolutionBucket,
          adminResolutionBucket: persistedBucket,
          updatedAt: now,
          ...(normalizedStatus == null ? {} : { status: normalizedStatus }),
          ...(asNonEmptyString(transactionId) == null
            ? {}
            : { transactionId }),
          ...(snapshot.exists ? {} : { createdAt: now }),
        },
        { merge: true }
      );
    });
    return getWalletPaymentAttemptForAdmin(normalizedAttemptId);
  }

  async function getPayDriverPaymentStatus(input = {}) {
    return readPayDriverPaymentStatus(input);
  }

  async function closePayDriverPayment(input = {}) {
    return firestore.runTransaction((transaction) =>
      readPayDriverPaymentStatus(input, transaction)
    );
  }

  async function readPayDriverPaymentStatus({
    studentId,
    clientRequestId,
    driverId = null,
    amount = null,
    failureCode = "PAYMENT_CANCELLED",
  }, transaction = null) {
    const normalizedStudentId = requireNonEmptyString(studentId, "studentId");
    const normalizedClientRequestId = normalizeClientRequestId(clientRequestId);
    const expectedDriverId = asNonEmptyString(driverId);
    const expectedAmount = amount == null ? null : normalizeMoneyAmount(amount);
    const ref = walletPaymentAttemptRef({
      studentId: normalizedStudentId,
      clientRequestId: normalizedClientRequestId,
    });
    const read = (doc) => transaction ? transaction.get(doc) : doc.get();
    const operationSnapshot = await read(ref);
    const operation = serializeWalletPaymentAttempt(operationSnapshot);
    if (
      operation &&
      (operation.studentId !== normalizedStudentId ||
        (expectedDriverId != null && operation.driverId != null &&
          operation.driverId !== expectedDriverId) ||
        (expectedAmount != null && operation.amount !== expectedAmount))
    ) {
      const error = new Error(
        "Payment status request conflicts with a previous payment."
      );
      error.code = "wallet/idempotency-conflict";
      throw error;
    }

    let recoveryRecord =
      operation?.status === "successful" && operation.walletBalanceAfter != null
        ? operationSnapshot.data()
        : null;
    if (recoveryRecord == null) {
      const legacySnapshot = await read(paymentIdempotencyRef({
        userId: normalizedStudentId,
        clientRequestId: normalizedClientRequestId,
      }));
      if (legacySnapshot.exists) recoveryRecord = legacySnapshot.data();
    }

    if (recoveryRecord == null) {
      if (operation?.status === "successful") {
        const error = new Error("Successful payment is missing its recovery snapshot.");
        error.code = "wallet/data-integrity";
        throw error;
      }
      const alreadyClosed = ["failed", "review_required"].includes(operation?.status);
      if (!alreadyClosed && transaction) {
        // The payment transaction reads the same document. Whichever commits
        // first determines whether this request ID paid or was closed unpaid.
        const now = FieldValue.serverTimestamp();
        transaction.set(ref, {
          recordType: "wallet_payment",
          schemaVersion: WALLET_PAYMENT_OPERATION_SCHEMA_VERSION,
          attemptId: ref.id,
          clientRequestId: normalizedClientRequestId,
          studentId: normalizedStudentId,
          ...(expectedDriverId == null ? {} : { driverId: expectedDriverId }),
          ...(expectedAmount == null ? {} : { amount: expectedAmount }),
          currency: WALLET_CURRENCY,
          status: "failed",
          adminResolutionBucket: ADMIN_PAYMENT_BUCKETS.NOT_COMPLETED,
          failureCode,
          failedAt: now,
          updatedAt: now,
          ...(operationSnapshot.exists ? {} : { createdAt: now }),
        }, { merge: true });
      }
      return {
        status: alreadyClosed || transaction ? "not_completed" : "pending",
        clientRequestId: normalizedClientRequestId,
        ...(!alreadyClosed && !transaction
          ? {}
          : {
              reasonCode: qrPaymentRecoveryReasonCode(
                alreadyClosed
                  ? operation
                  : { status: "failed", failureCode }
              ),
            }),
      };
    }

    const idempotency = recoveryRecord;
    if (
      (idempotency.userId != null &&
        idempotency.userId !== normalizedStudentId) ||
      (idempotency.studentId != null &&
        idempotency.studentId !== normalizedStudentId) ||
      (expectedDriverId != null && idempotency.driverId !== expectedDriverId) ||
      (expectedAmount != null && Number(idempotency.amount) !== expectedAmount)
    ) {
      const error = new Error("Payment status request conflicts with a previous payment.");
      error.code = "wallet/idempotency-conflict";
      throw error;
    }

    return {
      status: "successful",
      txId: idempotency.transactionId,
      clientRequestId: normalizedClientRequestId,
      amount: Number(idempotency.amount),
      driverId: idempotency.driverId,
      driverDisplayName:
        asNonEmptyString(idempotency.driverDisplayName) ??
        asNonEmptyString(idempotency.toUserName),
      driverAmount: Number(idempotency.driverAmount ?? idempotency.amount),
      commissionAmount: Number(idempotency.commissionAmount ?? 0),
      serviceChargeAmount: Number(idempotency.serviceChargeAmount ?? 0),
      walletDebitAmount: Number(
        idempotency.walletDebitAmount ?? idempotency.amount
      ),
      totalPlatformFeeAmount: Number(
        idempotency.totalPlatformFeeAmount ??
          Number(idempotency.commissionAmount ?? 0) +
            Number(idempotency.serviceChargeAmount ?? 0)
      ),
      pricingPolicyVersion:
        idempotency.pricingPolicyVersion ?? "qr_payment_v1",
      walletBalance: Number(idempotency.walletBalanceAfter ?? 0),
      currency: WALLET_CURRENCY,
    };
  }

  return {
    collectionNames: {
      wallets: WALLET_COLLECTION,
      transactions: WALLET_TRANSACTIONS_COLLECTION,
      ledger: WALLET_LEDGER_COLLECTION,
      driverPaymentProfiles: DRIVER_PAYMENT_PROFILES_COLLECTION,
      driverPaymentCodeIndex: DRIVER_PAYMENT_CODE_INDEX_COLLECTION,
      walletSecurity: WALLET_SECURITY_COLLECTION,
      paymentIdempotency: PAYMENT_IDEMPOTENCY_COLLECTION,
      walletPaymentAttempts: WALLET_PAYMENT_ATTEMPTS_COLLECTION,
      driverBankAccounts: DRIVER_BANK_ACCOUNTS_COLLECTION,
      withdrawals: WITHDRAWALS_COLLECTION,
      withdrawalAttempts: WITHDRAWAL_ATTEMPTS_COLLECTION,
      withdrawalJobs: WITHDRAWAL_JOBS_COLLECTION,
      withdrawalWebhookEvents: WITHDRAWAL_WEBHOOK_EVENTS_COLLECTION,
      withdrawalRuntime: WITHDRAWAL_RUNTIME_COLLECTION,
      withdrawalIdempotency: WITHDRAWAL_IDEMPOTENCY_COLLECTION,
      withdrawalDailyLimits: WITHDRAWAL_DAILY_LIMITS_COLLECTION,
      accountingAccounts: ACCOUNTING_ACCOUNTS_COLLECTION,
      accountingJournals: ACCOUNTING_JOURNALS_COLLECTION,
      accountingEntries: ACCOUNTING_ENTRIES_COLLECTION,
      accountingOpeningBalances: ACCOUNTING_OPENING_BALANCES_COLLECTION,
      providerSettlements: PROVIDER_SETTLEMENTS_COLLECTION,
      depositProviderTransactionClaims:
        DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION,
    },
    walletRef,
    requireProjection,
    projectJournal,
    transactionRef,
    ledgerRef,
    depositProviderTransactionClaimRef,
    driverPaymentProfileRef,
    driverPaymentCodeIndexRef,
    walletSecurityRef,
    paymentIdempotencyRef,
    walletPaymentAttemptRef,
    driverBankAccountRef,
    withdrawalRef,
    withdrawalAttemptRef,
    withdrawalJobRef,
    withdrawalWebhookEventRef,
    withdrawalRuntimeRef,
    withdrawalIdempotencyRef,
    withdrawalDailyLimitRef,
    accountingAccountRef,
    accountingJournalRef,
    accountingEntryRef,
    accountingOpeningBalanceRef,
    providerSettlementRef,
    postAccountingJournalInTransaction,
    postAccountingJournal,
    getWallet,
    getAdminWalletFinancialSummary,
    ensureWallet,
    createPendingDeposit,
    setDepositPaymentLink,
    findDepositByTxRef,
    listAdminDeposits,
    listAdminDepositsPage,
    getAdminDepositSummary,
    findAdminDeposits,
    getDepositForAdmin,
    getDepositLedgerForAdmin,
    recordDepositProviderVerification,
    listPendingDepositsForReconciliation,
    updateDepositConfirmationStatus,
    markDepositAbandoned,
    creditVerifiedDeposit,
    getUserProfile,
    getDriverPaymentProfile,
    resolveDriverIdByPaymentCode,
    ensureDriverPaymentProfile,
    createDriverBankAccount,
    updateDriverBankAccount,
    getDriverBankAccount,
    listDriverBankAccounts,
    deleteDriverBankAccount,
    findWithdrawalByReference,
    findWithdrawalAttemptByReference,
    findWithdrawalAttemptByTransferId,
    getWithdrawalAttempt,
    listWithdrawalAttemptsForWithdrawal,
    listWithdrawalsForDriver,
    listAdminWithdrawals,
    getWithdrawalForDriver,
    getWithdrawalStatusForDriver,
    getWithdrawalForAdmin,
    lockWithdrawalRequest,
    setWithdrawalTransferDispatch,
    markWithdrawalDispatchStarted,
    releaseWithdrawalDispatchForRetry,
    markWithdrawalReview,
    markWithdrawalAttemptDispatchFailed,
    claimWithdrawalDispatchRecovery,
    markWithdrawalDispatchRecoveryFailed,
    recordWithdrawalRecoveryAlert,
    reverseWithdrawalPending,
    recordWithdrawalAttemptProviderStatus,
    finalizeWithdrawal,
    getWithdrawalJob,
    claimWithdrawalJob,
    claimDueWithdrawalJobs,
    renewWithdrawalJobLease,
    rescheduleWithdrawalJob,
    advanceWithdrawalJobToVerification,
    completeWithdrawalJob,
    ensureWithdrawalJobForAttempt,
    recordWithdrawalWebhookEvent,
    updateWithdrawalDispatcherRuntime,
    getWithdrawalDispatcherReadiness,
    getWithdrawalOperationalHealth,
    listProcessingWithdrawalsForReconciliation,
    listProcessingWithdrawalAttemptsForReconciliation,
    listReviewRequiredWithdrawalsForAlert,
    getWalletSecurity,
    setWalletPin,
    recordWalletPinFailure,
    resetWalletPinFailures,
    startWalletPaymentAttempt,
    markWalletPaymentAttemptAuthorized,
    markWalletPaymentAttemptFailed,
    payDriverWithWallet,
    listAdminWalletPaymentAttempts,
    listAdminWalletPaymentAttemptsPage,
    getAdminPaymentSummary,
    findAdminWalletPaymentAttempts,
    listStaleWalletPaymentAttempts,
    listAdminQrPayments,
    getWalletPaymentAttemptForAdmin,
    getQrPaymentForAdmin,
    getPaymentLedgerForAdmin,
    getPaymentIdempotencyForAdmin,
    recordWalletPaymentReconciliation,
    getPayDriverPaymentStatus,
    closePayDriverPayment,
    buildWalletDocument,
    buildPendingDepositTransaction,
    calculateDepositCommission,
    buildFlutterwaveClearingAccountId,
    buildOperatingBankAccountId,
    buildUserAvailableLiabilityAccountId,
    buildUserPendingWithdrawalLiabilityAccountId,
    buildPlatformFeeRevenueAccountId,
    buildOpeningBalanceOffsetAccountId,
  };
}

module.exports = {
  buildAccountingPosting,
  buildUserFractionalLiabilityAccountId,
  userAccountingLine,
  platformAccountingLine,
  WALLET_COLLECTION,
  WALLET_TRANSACTIONS_COLLECTION,
  WALLET_LEDGER_COLLECTION,
  DRIVER_PAYMENT_PROFILES_COLLECTION,
  DRIVER_PAYMENT_CODE_INDEX_COLLECTION,
  WALLET_SECURITY_COLLECTION,
  PAYMENT_IDEMPOTENCY_COLLECTION,
  WALLET_PAYMENT_ATTEMPTS_COLLECTION,
  DRIVER_BANK_ACCOUNTS_COLLECTION,
  WITHDRAWALS_COLLECTION,
  WITHDRAWAL_ATTEMPTS_COLLECTION,
  WITHDRAWAL_JOBS_COLLECTION,
  WITHDRAWAL_WEBHOOK_EVENTS_COLLECTION,
  WITHDRAWAL_RUNTIME_COLLECTION,
  WITHDRAWAL_IDEMPOTENCY_COLLECTION,
  WITHDRAWAL_DAILY_LIMITS_COLLECTION,
  ACCOUNTING_ACCOUNTS_COLLECTION,
  ACCOUNTING_JOURNALS_COLLECTION,
  ACCOUNTING_ENTRIES_COLLECTION,
  ACCOUNTING_OPENING_BALANCES_COLLECTION,
  PROVIDER_SETTLEMENTS_COLLECTION,
  DEPOSIT_PROVIDER_TRANSACTION_CLAIMS_COLLECTION,
  WALLET_CURRENCY,
  WALLET_PROVIDER_FLUTTERWAVE,
  DEPOSIT_COMMISSION_RATE_BPS,
  ACCOUNTING_SCHEMA_VERSION,
  WALLET_PAYMENT_OPERATION_SCHEMA_VERSION,
  WITHDRAWAL_CONCURRENCY_VERSION,
  WITHDRAWAL_JOB_SCHEMA_VERSION,
  ADMIN_DEPOSIT_BUCKETS,
  ADMIN_PAYMENT_BUCKETS,
  ACCOUNTING_MINOR_UNITS_PER_NAIRA,
  buildDriverQrPayload,
  buildDriverPaymentCodePayload,
  buildWalletDocument,
  provisionWalletInTransaction,
  buildPendingDepositTransaction,
  buildFlutterwaveClearingAccountId,
  buildOperatingBankAccountId,
  buildUserAvailableLiabilityAccountId,
  buildUserPendingWithdrawalLiabilityAccountId,
  buildPlatformFeeRevenueAccountId,
  buildOpeningBalanceOffsetAccountId,
  normalizePaymentCode,
  serializeDriverBankAccount,
  serializeWithdrawal,
  serializeWithdrawalAttempt,
  serializeWithdrawalJob,
  isTerminalWithdrawal,
  calculateDepositCommission,
  createWalletStore,
  deriveAdminDepositBucket,
  deriveAdminPaymentBucket,
};
