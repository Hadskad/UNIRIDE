const crypto = require("crypto");

const {
  DepositConfirmationError,
  confirmDeposit: confirmWalletDeposit,
} = require("./walletDepositConfirmation");
const {
  verifyFlutterwaveWebhookSignature,
} = require("./flutterwaveWebhook");
const { calculateDepositCommission } = require("./walletStore");
const { toErrorLogFields } = require("./errorUtils");
const {
  accountNumberLast4,
  decryptBankAccountNumber,
  encryptBankAccountNumber,
} = require("./bankAccountCrypto");
const { ACTIVE_RIDE_STATUSES } = require("./services/activeRidePolicy");
const {
  GATEWAY_KEY_VERSION,
  createProviderIdempotencyKey,
} = require("./payoutGatewayClient");
const {
  createWithdrawalDispatchFingerprint,
} = require("./withdrawalDispatchIdentity");
const {
  DEFAULT_WITHDRAWAL_SERVICE_FEE_NGN,
  quoteWithdrawal,
  resolveWithdrawalFeePolicy,
} = require("./withdrawalFeePolicy");

const DEFAULT_MIN_DEPOSIT_NGN = 110;

const DEFAULT_MAX_DEPOSIT_NGN = 20000;
const DEFAULT_WALLET_DEPOSIT_DEEP_LINK = "uniride://deposit-result";
const ACTIVE_RIDE_DRIVER_DEDUCTION_NGN = 20;
const NO_ACTIVE_RIDE_DRIVER_DEDUCTION_NGN = 0;
const NO_ACTIVE_RIDE_SERVICE_CHARGE_NGN = 10;
const LEGACY_QR_PAYMENT_PRICING_POLICY_VERSION = "qr_payment_v2";
const QR_PAYMENT_PRICING_POLICY_VERSION = "qr_payment_v3";
const QR_PAYMENT_QUOTE_TTL_MS = 5 * 60 * 1000;
const WALLET_PIN_ALGORITHM = "scrypt_v1";
const WALLET_PIN_KEY_LENGTH = 32;
const WALLET_PIN_MAX_FAILED_ATTEMPTS = 5;
const WALLET_PIN_LOCK_DURATION_MS = 15 * 60 * 1000;
const MIN_QR_PAYMENT_NGN = 50;
const MAX_QR_PAYMENT_NGN = 5000;
const DEFAULT_MIN_WITHDRAWAL_NGN = 500;
const DEFAULT_MAX_WITHDRAWAL_NGN = 20000;
const DEFAULT_DAILY_WITHDRAWAL_LIMIT_NGN = 50000;
const WITHDRAWAL_NARRATION = "UniRide Driver Withdrawal";
const WITHDRAWAL_PROTOCOL_HEADER = "x-uniride-withdrawal-protocol";
const LEGACY_WITHDRAWAL_PROTOCOL_VERSION = "2";
const WITHDRAWAL_PROTOCOL_VERSION = "3";
const SUPPORTED_WITHDRAWAL_PROTOCOL_VERSIONS = new Set([
  LEGACY_WITHDRAWAL_PROTOCOL_VERSION,
  WITHDRAWAL_PROTOCOL_VERSION,
]);
const ALLOWED_DEPOSIT_ROLES = new Set(["student", "rider"]);

function readRequestHeader(req, name) {
  const fromGetter = req?.get?.(name);
  if (typeof fromGetter === "string") return fromGetter.trim();
  const headers = req?.headers && typeof req.headers === "object" ? req.headers : {};
  const value = headers[name] ?? headers[name.toLowerCase()] ?? headers[name.toUpperCase()];
  return typeof value === "string" ? value.trim() : "";
}

function requireWithdrawalProtocol(req, res) {
  const version = readRequestHeader(req, WITHDRAWAL_PROTOCOL_HEADER);
  if (SUPPORTED_WITHDRAWAL_PROTOCOL_VERSIONS.has(version)) {
    return version;
  }
  res.status(426).json({
    error: "Update UniRide before requesting another withdrawal.",
    code: "WITHDRAWAL_CLIENT_UPGRADE_REQUIRED",
    requiredProtocol: WITHDRAWAL_PROTOCOL_VERSION,
    supportedProtocols: [...SUPPORTED_WITHDRAWAL_PROTOCOL_VERSIONS],
  });
  return null;
}

function logActiveWithdrawalMarkerMismatch({ logger, result, driverId, withdrawalId, source }) {
  if (result?.activeWithdrawalMarkerMismatch !== true) return;
  logger?.error?.({
    event: "wallet_active_withdrawal_marker_mismatch",
    driverId,
    withdrawalId,
    source,
  });
}

function withdrawalProviderAmount(withdrawal) {
  const amount = Number(withdrawal?.netAmount ?? withdrawal?.amount);
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new Error("Withdrawal provider amount is invalid.");
  }
  return amount;
}

function readPositiveIntegerEnv(key, fallback) {
  const raw = process.env[key];
  if (raw == null || raw === "") return fallback;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

function getDepositLimits() {
  const minDepositNgn = readPositiveIntegerEnv("MIN_DEPOSIT_NGN", DEFAULT_MIN_DEPOSIT_NGN);
  const maxFallback = Math.max(DEFAULT_MAX_DEPOSIT_NGN, minDepositNgn);
  const maxDepositNgn = readPositiveIntegerEnv("MAX_DEPOSIT_NGN", maxFallback);

  return {
    minDepositNgn,
    maxDepositNgn: Math.max(maxDepositNgn, minDepositNgn),
  };
}

function getWithdrawalLimits() {
  const minWithdrawalNgn = readPositiveIntegerEnv(
    "MIN_WITHDRAWAL_NGN",
    DEFAULT_MIN_WITHDRAWAL_NGN
  );
  const maxWithdrawalNgn = readPositiveIntegerEnv(
    "MAX_WITHDRAWAL_NGN",
    Math.max(DEFAULT_MAX_WITHDRAWAL_NGN, minWithdrawalNgn)
  );
  const dailyWithdrawalLimitNgn = readPositiveIntegerEnv(
    "DAILY_WITHDRAWAL_LIMIT_NGN",
    DEFAULT_DAILY_WITHDRAWAL_LIMIT_NGN
  );
  return {
    minWithdrawalNgn,
    maxWithdrawalNgn: Math.max(maxWithdrawalNgn, minWithdrawalNgn),
    dailyWithdrawalLimitNgn: Math.max(dailyWithdrawalLimitNgn, minWithdrawalNgn),
    serviceFeeNgn: DEFAULT_WITHDRAWAL_SERVICE_FEE_NGN,
  };
}

function getFlutterwaveTransferCallbackUrl() {
  const explicit = process.env.FLW_TRANSFER_CALLBACK_URL?.toString().trim();
  if (explicit) return explicit;
  const base = process.env.UNIRIDE_PUBLIC_API_BASE_URL?.toString().trim();
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}/webhooks/flutterwave`;
}

function areWithdrawalsEnabled() {
  const value = process.env.WITHDRAWALS_ENABLED?.toString().trim().toLowerCase();
  if (value == null) {
    return (
      process.env.WITHDRAWAL_PROVIDER_TRANSPORT?.toString().trim() !==
      "fly_gateway_v1"
    );
  }
  return !["false", "0", "off", "disabled"].includes(value);
}

function scryptAsync(secret, salt, keyLength = WALLET_PIN_KEY_LENGTH) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, keyLength, (error, derivedKey) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(derivedKey);
    });
  });
}

function joinUrlPath(baseUrl, path) {
  const base = baseUrl.toString().trim().replace(/\/+$/, "");
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${base}${suffix}`;
}

function getWalletRedirectUrl() {
  const explicit = process.env.FLW_REDIRECT_URL?.toString().trim();
  if (explicit) return explicit;

  const apiBaseUrl = process.env.UNIRIDE_PUBLIC_API_BASE_URL?.toString().trim();
  if (!apiBaseUrl) return null;

  return joinUrlPath(apiBaseUrl, "/payments/flutterwave/redirect");
}

function getWalletDepositDeepLinkBase() {
  const configured = process.env.WALLET_DEPOSIT_DEEP_LINK_BASE?.toString().trim();
  return configured || DEFAULT_WALLET_DEPOSIT_DEEP_LINK;
}

function buildDepositResultDeepLink({
  status,
  txRef,
  transactionId,
  baseUrl = getWalletDepositDeepLinkBase(),
}) {
  const url = new URL(baseUrl);
  const normalizedStatus = status?.toString().trim();
  const normalizedTxRef = txRef?.toString().trim();
  const normalizedTransactionId = transactionId?.toString().trim();

  if (normalizedStatus) url.searchParams.set("status", normalizedStatus);
  if (normalizedTxRef) url.searchParams.set("tx_ref", normalizedTxRef);
  if (normalizedTransactionId) {
    url.searchParams.set("transaction_id", normalizedTransactionId);
  }

  return url.toString();
}

function parseDepositAmount(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== "amount") {
    return { ok: false, error: "Only amount is accepted." };
  }

  const amount = Number(payload.amount);
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    return { ok: false, error: "Deposit amount must be a whole number." };
  }

  return { ok: true, amount };
}

function parseDepositVerificationBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const keys = Object.keys(payload);
  if (
    keys.length !== 2 ||
    !keys.includes("txRef") ||
    !keys.includes("transactionId")
  ) {
    return { ok: false, error: "Only txRef and transactionId are accepted." };
  }

  const txRef = payload.txRef?.toString().trim();
  const transactionId = payload.transactionId?.toString().trim();
  if (!txRef || !transactionId) {
    return { ok: false, error: "txRef and transactionId are required." };
  }

  return { ok: true, txRef, transactionId };
}

function parseWalletPinBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const keys = Object.keys(payload);
  const hasPinOnly = keys.length === 1 && keys[0] === "pin";
  const hasChangePins =
    keys.length === 2 && keys.includes("currentPin") && keys.includes("newPin");
  if (!hasPinOnly && !hasChangePins) {
    return {
      ok: false,
      error: "Only pin, or currentPin and newPin, are accepted.",
    };
  }

  const pin = hasPinOnly ? payload.pin?.toString().trim() : null;
  const currentPin = hasChangePins ? payload.currentPin?.toString().trim() : null;
  const newPin = hasChangePins ? payload.newPin?.toString().trim() : null;
  if (!/^[0-9]{4}$/.test(pin ?? "")) {
    if (hasPinOnly) {
      return { ok: false, error: "Wallet PIN must be exactly 4 digits." };
    }
  }
  if (hasChangePins && !/^[0-9]{4}$/.test(currentPin ?? "")) {
    return { ok: false, error: "Current wallet PIN must be exactly 4 digits." };
  }
  if (hasChangePins && !/^[0-9]{4}$/.test(newPin ?? "")) {
    return { ok: false, error: "New wallet PIN must be exactly 4 digits." };
  }

  if (hasPinOnly) return { ok: true, mode: "setup", pin };

  return { ok: true, mode: "change", currentPin, newPin };
}

function parsePayDriverBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }

  const required = ["driverId", "amount", "clientRequestId", "pin"];
  const allowed = [...required, "pricingQuoteToken"];
  const keys = Object.keys(payload);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !allowed.includes(key))
  ) {
    return {
      ok: false,
      error:
        "Only driverId, amount, clientRequestId, pin, and pricingQuoteToken are accepted.",
    };
  }

  const driverId = payload.driverId?.toString().trim();
  const clientRequestId = payload.clientRequestId?.toString().trim();
  const pin = payload.pin?.toString().trim();
  const amount = Number(payload.amount);
  const pricingQuoteToken = payload.pricingQuoteToken?.toString().trim() || null;

  if (!driverId) {
    return { ok: false, error: "driverId is required." };
  }
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientRequestId ?? "")) {
    return {
      ok: false,
      error:
        "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens.",
    };
  }
  if (!/^[0-9]{4}$/.test(pin ?? "")) {
    return { ok: false, error: "Wallet PIN must be exactly 4 digits." };
  }
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    return { ok: false, error: "Payment amount must be a whole number." };
  }
  if (amount < MIN_QR_PAYMENT_NGN) {
    return { ok: false, error: `Minimum QR payment is ${MIN_QR_PAYMENT_NGN} NGN.` };
  }
  if (amount > MAX_QR_PAYMENT_NGN) {
    return { ok: false, error: `Maximum QR payment is ${MAX_QR_PAYMENT_NGN} NGN.` };
  }

  if (pricingQuoteToken != null && pricingQuoteToken.length > 4096) {
    return { ok: false, error: "Pricing quote token is invalid." };
  }

  return {
    ok: true,
    driverId,
    clientRequestId,
    pin,
    amount,
    pricingQuoteToken,
  };
}

function parsePayDriverQuoteBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const allowed = ["driverId", "amount"];
  const keys = Object.keys(payload);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key))) {
    return { ok: false, error: "Only driverId and amount are accepted." };
  }

  const driverId = payload.driverId?.toString().trim();
  const amount = Number(payload.amount);
  if (!driverId) return { ok: false, error: "driverId is required." };
  if (!Number.isInteger(amount)) {
    return { ok: false, error: "Payment amount must be a whole number." };
  }
  if (amount < MIN_QR_PAYMENT_NGN) {
    return { ok: false, error: `Minimum QR payment is ${MIN_QR_PAYMENT_NGN} NGN.` };
  }
  if (amount > MAX_QR_PAYMENT_NGN) {
    return { ok: false, error: `Maximum QR payment is ${MAX_QR_PAYMENT_NGN} NGN.` };
  }
  return { ok: true, driverId, amount };
}

function buildQrPaymentPricing({ amount, hasActiveRide, activeRideId = null, activeRideStatus = null }) {
  const serviceChargeAmount = hasActiveRide
    ? 0
    : NO_ACTIVE_RIDE_SERVICE_CHARGE_NGN;
  const commissionAmount = hasActiveRide
    ? ACTIVE_RIDE_DRIVER_DEDUCTION_NGN
    : NO_ACTIVE_RIDE_DRIVER_DEDUCTION_NGN;
  const driverAmount = amount - commissionAmount;
  const walletDebitAmount = amount + serviceChargeAmount;
  return {
    amount,
    serviceChargeAmount,
    walletDebitAmount,
    driverAmount,
    commissionAmount,
    totalPlatformFeeAmount: serviceChargeAmount + commissionAmount,
    hasActiveRide: hasActiveRide === true,
    activeRideId: activeRideId ?? null,
    activeRideStatus: activeRideStatus ?? null,
    pricingPolicyVersion: QR_PAYMENT_PRICING_POLICY_VERSION,
  };
}

async function resolveQrPaymentPricing({ rides, studentId, driverId, amount }) {
  if (!rides?.getActiveRidePaymentContextByStudentAndDriver) {
    const error = new Error("Active ride pricing service is unavailable.");
    error.code = "wallet/pricing-unavailable";
    throw error;
  }

  const context = await rides.getActiveRidePaymentContextByStudentAndDriver(
    studentId,
    driverId,
    ACTIVE_RIDE_STATUSES
  );

  return buildQrPaymentPricing({
    amount,
    hasActiveRide: context?.hasActiveRide === true,
    activeRideId: context?.rideId ?? null,
    activeRideStatus: context?.rideStatus ?? null,
  });
}

function requirePricingSecret(pricingSecret) {
  const normalized = pricingSecret?.toString().trim();
  if (!normalized || Buffer.byteLength(normalized, "utf8") < 32) {
    const error = new Error("Wallet payment pricing is not configured.");
    error.code = "wallet/pricing-unavailable";
    throw error;
  }
  return normalized;
}

function createQrPaymentPricingQuote({ pricing, studentId, driverId, pricingSecret, nowMs }) {
  const secret = requirePricingSecret(pricingSecret);
  const payload = {
    ...pricing,
    studentId,
    driverId,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + QR_PAYMENT_QUOTE_TTL_MS,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");
  return {
    ...pricing,
    quoteToken: `${encodedPayload}.${signature}`,
    expiresAtMs: payload.expiresAtMs,
    currency: "NGN",
  };
}

function verifyQrPaymentPricingQuote({ token, studentId, driverId, amount, pricingSecret, nowMs }) {
  const secret = requirePricingSecret(pricingSecret);
  const parts = token?.split(".") ?? [];
  if (parts.length !== 2) {
    const error = new Error("Pricing quote is invalid.");
    error.code = "wallet/pricing-quote-invalid";
    throw error;
  }
  const [encodedPayload, providedSignature] = parts;
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(encodedPayload)
    .digest("base64url");
  const provided = Buffer.from(providedSignature, "utf8");
  const expected = Buffer.from(expectedSignature, "utf8");
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    const error = new Error("Pricing quote is invalid.");
    error.code = "wallet/pricing-quote-invalid";
    throw error;
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch (_) {
    const error = new Error("Pricing quote is invalid.");
    error.code = "wallet/pricing-quote-invalid";
    throw error;
  }
  if (
    payload.studentId !== studentId ||
    payload.driverId !== driverId ||
    payload.amount !== amount ||
    ![
      LEGACY_QR_PAYMENT_PRICING_POLICY_VERSION,
      QR_PAYMENT_PRICING_POLICY_VERSION,
    ].includes(payload.pricingPolicyVersion)
  ) {
    const error = new Error("Pricing quote does not match this payment.");
    error.code = "wallet/pricing-quote-conflict";
    throw error;
  }
  if (!Number.isFinite(payload.expiresAtMs) || payload.expiresAtMs < nowMs) {
    const error = new Error("Pricing quote has expired.");
    error.code = "wallet/pricing-quote-expired";
    throw error;
  }

  const expectedPricing = buildQrPaymentPricing({
    amount,
    hasActiveRide: payload.hasActiveRide === true,
    activeRideId: payload.activeRideId ?? null,
    activeRideStatus: payload.activeRideStatus ?? null,
  });
  for (const key of [
    "serviceChargeAmount",
    "walletDebitAmount",
    "driverAmount",
    "commissionAmount",
    "totalPlatformFeeAmount",
  ]) {
    if (payload[key] !== expectedPricing[key]) {
      const error = new Error("Pricing quote is invalid.");
      error.code = "wallet/pricing-quote-invalid";
      throw error;
    }
  }
  return {
    ...expectedPricing,
    pricingPolicyVersion: payload.pricingPolicyVersion,
  };
}

function qrPaymentPricingMatches(left, right) {
  return (
    left?.hasActiveRide === right?.hasActiveRide &&
    left?.serviceChargeAmount === right?.serviceChargeAmount &&
    left?.walletDebitAmount === right?.walletDebitAmount &&
    left?.driverAmount === right?.driverAmount &&
    left?.commissionAmount === right?.commissionAmount &&
    left?.totalPlatformFeeAmount === right?.totalPlatformFeeAmount
  );
}

function parsePayDriverStatusRequest(req) {
  const clientRequestId = req.params?.clientRequestId?.toString().trim();
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientRequestId ?? "")) {
    return {
      ok: false,
      error:
        "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens.",
    };
  }

  const driverId = req.query?.driverId?.toString().trim() || null;
  const rawAmount = req.query?.amount;
  const amount =
    rawAmount == null || rawAmount === "" ? null : Number(rawAmount);
  if (rawAmount != null && rawAmount !== "") {
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
      return { ok: false, error: "Payment amount must be a positive whole number." };
    }
  }

  return {
    ok: true,
    clientRequestId,
    driverId,
    amount,
  };
}

function parseResolveBankAccountBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const allowed = ["bankCode", "accountNumber"];
  const keys = Object.keys(payload);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key))) {
    return { ok: false, error: "Only bankCode and accountNumber are accepted." };
  }
  const bankCode = payload.bankCode?.toString().trim();
  const accountNumber = payload.accountNumber?.toString().replace(/\s+/g, "");
  if (!bankCode) return { ok: false, error: "bankCode is required." };
  if (!/^[0-9]{10,20}$/.test(accountNumber ?? "")) {
    return { ok: false, error: "Account number must be 10 to 20 digits." };
  }
  return { ok: true, bankCode, accountNumber };
}

function parseCreateBankAccountBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const allowed = ["bankName", "bankCode", "accountNumber", "accountName", "isDefault"];
  const keys = Object.keys(payload);
  if (keys.some((key) => !allowed.includes(key))) {
    return {
      ok: false,
      error: "Only bankName, bankCode, accountNumber, accountName, and isDefault are accepted.",
    };
  }
  const bankName = payload.bankName?.toString().trim();
  const bankCode = payload.bankCode?.toString().trim();
  const accountNumber = payload.accountNumber?.toString().replace(/\s+/g, "");
  const accountName = payload.accountName?.toString().trim();
  if (!bankName) return { ok: false, error: "bankName is required." };
  if (!bankCode) return { ok: false, error: "bankCode is required." };
  if (!/^[0-9]{10,20}$/.test(accountNumber ?? "")) {
    return { ok: false, error: "Account number must be 10 to 20 digits." };
  }
  if (!accountName) return { ok: false, error: "accountName is required." };
  return {
    ok: true,
    bankName,
    bankCode,
    accountNumber,
    accountName,
    isDefault: payload.isDefault !== false,
  };
}

function parseAdminSaveBankAccountBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const allowed = ["bankAccountId", "bankCode", "accountNumber"];
  const keys = Object.keys(payload);
  if (keys.some((key) => !allowed.includes(key))) {
    return {
      ok: false,
      error: "Only bankAccountId, bankCode, and accountNumber are accepted.",
    };
  }
  const bankAccountId = asOptionalString(payload.bankAccountId);
  const bankCode = asOptionalString(payload.bankCode);
  const accountNumber = payload.accountNumber?.toString().replace(/\s+/g, "");
  if (!bankCode) return { ok: false, error: "bankCode is required." };
  if (!/^[0-9]{10,20}$/.test(accountNumber ?? "")) {
    return { ok: false, error: "Account number must be 10 to 20 digits." };
  }
  return { ok: true, bankAccountId, bankCode, accountNumber };
}

function parseWithdrawalRequestBody(body, limits = getWithdrawalLimits()) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const allowed = ["amount", "bankAccountId", "clientRequestId", "pin"];
  const keys = Object.keys(payload);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key))) {
    return {
      ok: false,
      error: "Only amount, bankAccountId, clientRequestId, and pin are accepted.",
    };
  }
  const amount = Number(payload.amount);
  const bankAccountId = payload.bankAccountId?.toString().trim();
  const clientRequestId = payload.clientRequestId?.toString().trim();
  const pin = payload.pin?.toString().trim();
  if (!bankAccountId) return { ok: false, error: "bankAccountId is required." };
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientRequestId ?? "")) {
    return {
      ok: false,
      error:
        "clientRequestId must be 8 to 128 characters of letters, numbers, underscores, or hyphens.",
    };
  }
  if (!/^[0-9]{4}$/.test(pin ?? "")) {
    return { ok: false, error: "Wallet PIN must be exactly 4 digits." };
  }
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    return { ok: false, error: "Withdrawal amount must be a whole number." };
  }
  if (amount < limits.minWithdrawalNgn) {
    return {
      ok: false,
      error: `Minimum withdrawal is ${limits.minWithdrawalNgn} NGN.`,
    };
  }
  if (amount > limits.maxWithdrawalNgn) {
    return {
      ok: false,
      error: `Maximum withdrawal is ${limits.maxWithdrawalNgn} NGN.`,
    };
  }
  if (amount <= limits.serviceFeeNgn) {
    return { ok: false, error: "Withdrawal amount must exceed the service charge." };
  }
  return {
    ok: true,
    amount,
    feeAmount: limits.serviceFeeNgn,
    netAmount: amount - limits.serviceFeeNgn,
    bankAccountId,
    clientRequestId,
    pin,
  };
}

function parseWithdrawalQuoteQuery(query, limits = getWithdrawalLimits()) {
  const amount = Number(query?.amount);
  if (!Number.isFinite(amount) || !Number.isInteger(amount)) {
    return { ok: false, error: "Withdrawal amount must be a whole number." };
  }
  if (amount < limits.minWithdrawalNgn) {
    return {
      ok: false,
      error: `Minimum withdrawal is ${limits.minWithdrawalNgn} NGN.`,
    };
  }
  if (amount > limits.maxWithdrawalNgn) {
    return {
      ok: false,
      error: `Maximum withdrawal is ${limits.maxWithdrawalNgn} NGN.`,
    };
  }
  if (amount <= limits.serviceFeeNgn) {
    return { ok: false, error: "Withdrawal amount must exceed the service charge." };
  }
  return { ok: true, amount };
}

function parseAdminWithdrawalReverifyBody(body) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (payload == null) {
    return { ok: false, error: "Request body must be a JSON object." };
  }
  const keys = Object.keys(payload);
  if (keys.some((key) => key !== "providerTransferId")) {
    return { ok: false, error: "Only providerTransferId is accepted." };
  }
  const providerTransferId = asOptionalString(payload.providerTransferId);
  if (
    providerTransferId != null &&
    !/^[A-Za-z0-9_-]{6,160}$/.test(providerTransferId)
  ) {
    return { ok: false, error: "providerTransferId is invalid." };
  }
  return { ok: true, providerTransferId };
}

function quoteWithdrawalRequest({
  logger,
  now = Date.now,
  areWithdrawalsAvailable = areWithdrawalsEnabled,
  withdrawalFeePolicyResolver = quoteWithdrawal,
  withdrawalPolicyContextResolver = resolveWithdrawalFeePolicy,
} = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!areWithdrawalsAvailable()) {
      return res.status(503).json({
        error: "Withdrawals are temporarily unavailable.",
        code: "WITHDRAWALS_DISABLED",
      });
    }

    const baseLimits = getWithdrawalLimits();
    const nowMs = now();
    let policyContext;
    try {
      policyContext = withdrawalPolicyContextResolver({ nowMs });
    } catch (error) {
      logger?.error?.({
        event: "wallet_withdrawal_quote_policy_invalid",
        driverId,
        err: String(error),
      });
      return res.status(503).json({
        error: "Withdrawal pricing is temporarily unavailable.",
        code: "WITHDRAWAL_QUOTE_UNAVAILABLE",
      });
    }

    const parsed = parseWithdrawalQuoteQuery(req.query, {
      ...baseLimits,
      serviceFeeNgn: policyContext.isFreeWithdrawalWindow
        ? 0
        : policyContext.serviceFeeNgn,
    });
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const response = withdrawalFeePolicyResolver({
      amount: parsed.amount,
      nowMs,
    });
    logger?.info?.({
      event: "wallet_withdrawal_quote_created",
      driverId,
      amount: response.amount,
      feeAmount: response.feeAmount,
      netAmount: response.netAmount,
      isFreeWithdrawalWindow: response.isFreeWithdrawalWindow,
      feePolicyVersion: response.feePolicyVersion,
    });
    res.set?.("Cache-Control", "private, no-store, max-age=0");
    return res.status(200).json(response);
  };
}

function extractFlutterwaveWebhookDepositReference(payload) {
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const data = body.data && typeof body.data === "object" ? body.data : {};

  const txRef =
    asOptionalString(data.tx_ref) ??
    asOptionalString(data.reference) ??
    asOptionalString(data.txRef) ??
    asOptionalString(body.tx_ref) ??
    asOptionalString(body.reference) ??
    asOptionalString(body.txRef);
  const transactionId =
    asOptionalString(data.id) ??
    asOptionalString(data.transaction_id) ??
    asOptionalString(data.transactionId) ??
    asOptionalString(body.transaction_id) ??
    asOptionalString(body.transactionId) ??
    asOptionalString(body.id);

  return {
    txRef,
    transactionId,
  };
}

function asOptionalString(value) {
  const normalized = value?.toString().trim();
  return normalized == null || normalized.length === 0 ? null : normalized;
}

function normalizeAccountName(value) {
  return value?.toString().trim().replace(/\s+/g, " ").toUpperCase() ?? "";
}

function redactSensitiveText(value) {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(
      /\b(api[_-]?key|secret|token|authorization|password|pin|otp|bvn)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[redacted]"
    )
    .replace(/\b\d{10,}\b/g, "[redacted]");
}

function sanitizeFlutterwaveTransferData(value) {
  if (Array.isArray(value)) return value.map((item) => sanitizeFlutterwaveTransferData(item));
  if (typeof value === "string") return redactSensitiveText(value);
  if (value == null || typeof value !== "object") return value;
  const safe = {};
  for (const [key, entry] of Object.entries(value)) {
    const normalized = key.toLowerCase();
    if (
      normalized.includes("account_number") ||
      normalized.includes("accountnumber") ||
      normalized.includes("idempotency") ||
      normalized.includes("authorization") ||
      normalized.includes("secret") ||
      normalized.includes("token") ||
      normalized.includes("password") ||
      normalized.includes("otp") ||
      normalized.includes("pin") ||
      normalized.includes("bvn")
    ) {
      safe[key] = "[redacted]";
    } else {
      safe[key] = sanitizeFlutterwaveTransferData(entry);
    }
  }
  return safe;
}

function withdrawalDispatchLogContext({
  withdrawal,
  attempt = null,
  bankAccount,
  callbackUrl,
}) {
  return {
    withdrawalId: withdrawal.withdrawalId,
    driverId: withdrawal.driverId,
    attemptId: attempt?.attemptId ?? withdrawal.activeAttemptId ?? null,
    bankAccountId: bankAccount.bankAccountId,
    bankCode: bankAccount.bankCode,
    accountNumberLast4: bankAccount.accountNumberLast4,
    amount: withdrawal.amount,
    feeAmount: withdrawal.feeAmount,
    netAmount: withdrawal.netAmount,
    currency: withdrawal.currency,
    providerReference: attempt?.providerReference ?? withdrawal.flutterwaveReference,
    providerIdempotencyKey:
      attempt?.providerIdempotencyKey ?? withdrawal.idempotencyKey,
    traceId: attempt?.traceId ?? withdrawal.withdrawalId,
    callbackUrl,
  };
}

function sanitizeDispatchErrorResponse(error) {
  const responseBody = error?.responseBody;
  return responseBody == null ? null : sanitizeFlutterwaveTransferData(responseBody);
}

function withdrawalDispatchFailureDiagnostics(error, { beforeProvider = false } = {}) {
  const providerErrorResponse = sanitizeDispatchErrorResponse(error);
  const message = asOptionalString(error?.message);
  if (providerErrorResponse == null && message == null && error?.statusCode == null) {
    return null;
  }
  return sanitizeFlutterwaveTransferData({
    source: beforeProvider ? "pre_provider_dispatch_error" : "provider_dispatch_error",
    providerErrorStatus: error?.statusCode ?? null,
    providerErrorResponse,
    message,
  });
}

function extractFlutterwaveTransferReference(payload) {
  const body = payload && typeof payload === "object" && !Array.isArray(payload) ? payload : {};
  const data = body.data && typeof body.data === "object" ? body.data : {};
  const paymentInstruction =
    data.payment_instruction && typeof data.payment_instruction === "object"
      ? data.payment_instruction
      : {};
  const amountObject =
    data.amount && typeof data.amount === "object" ? data.amount : paymentInstruction.amount;
  const amountRaw =
    amountObject && typeof amountObject === "object"
      ? amountObject.value
      : data.amount ?? body.amount;

  return {
    reference:
      asOptionalString(data.reference) ??
      asOptionalString(data.tx_ref) ??
      asOptionalString(data.txRef) ??
      asOptionalString(body.reference) ??
      asOptionalString(body.tx_ref) ??
      asOptionalString(body.txRef),
    transferId:
      asOptionalString(data.id) ??
      asOptionalString(data.transfer_id) ??
      asOptionalString(data.transferId) ??
      asOptionalString(body.id) ??
      asOptionalString(body.transfer_id) ??
      asOptionalString(body.transferId),
    status:
      asOptionalString(data.status) ??
      asOptionalString(data.transfer_status) ??
      asOptionalString(body.status) ??
      asOptionalString(body.transfer_status),
    amount: Number.isFinite(Number(amountRaw)) ? Number(amountRaw) : null,
    currency:
      asOptionalString(data.currency) ??
      asOptionalString(data.destination_currency) ??
      asOptionalString(paymentInstruction.destination_currency) ??
      asOptionalString(body.currency),
    event: asOptionalString(body.event) ?? asOptionalString(body.type),
    data,
  };
}

function isFlutterwaveTransferWebhook(payload) {
  const transfer = extractFlutterwaveTransferReference(payload);
  return (
    transfer.reference?.startsWith("UNIRIDE_WD_") ||
    transfer.reference?.startsWith("UNIRIDEWD") ||
    transfer.event?.toLowerCase().includes("transfer") === true
  );
}

function normalizeFlutterwaveTransferStatus(status) {
  const normalized = status?.toString().trim().toLowerCase();
  if (!normalized) return "processing";
  if (["successful", "success", "completed", "complete"].includes(normalized)) {
    return "successful";
  }
  if (["failed", "failure", "cancelled", "canceled", "reversed"].includes(normalized)) {
    return "failed";
  }
  return "processing";
}

function extractDirectTransferProviderFields(response) {
  const data = response && typeof response === "object" ? response : {};
  return {
    transferId:
      asOptionalString(data.id) ??
      asOptionalString(data.transfer_id) ??
      asOptionalString(data.transferId),
    status:
      asOptionalString(data.status) ??
      asOptionalString(data.transfer_status) ??
      asOptionalString(data.state),
  };
}

function sanitizeTxRefSegment(value) {
  return value.toString().replace(/[^A-Za-z0-9_-]/g, "_");
}

function sanitizeAlphaNumericSegment(value) {
  return value.toString().replace(/[^A-Za-z0-9]/g, "");
}

function createRandomToken() {
  return crypto.randomBytes(8).toString("hex");
}

function createWalletPaymentReference({
  userId,
  nowMs = Date.now(),
  randomToken = createRandomToken(),
}) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Math.trunc(Number(nowMs)) : Date.now();
  const safeUserId = sanitizeTxRefSegment(userId);
  const safeRandom = sanitizeTxRefSegment(randomToken);

  return `wtx_qr_${safeUserId}_${timestamp}_${safeRandom}`;
}

function createWithdrawalReference({
  driverId,
  nowMs = Date.now(),
  randomToken = createRandomToken(),
} = {}) {
  const safeDriverId = sanitizeAlphaNumericSegment(driverId).slice(0, 8);
  const date = new Date(nowMs).toISOString().slice(0, 10).replace(/-/g, "");
  const safeRandom = sanitizeAlphaNumericSegment(randomToken).slice(0, 10);
  return `UNIRIDEWD${safeDriverId}${date}${safeRandom}`;
}

function createDepositReference({ userId, nowMs = Date.now(), randomToken = createRandomToken() }) {
  const timestamp = Number.isFinite(Number(nowMs)) ? Math.trunc(Number(nowMs)) : Date.now();
  const safeUserId = sanitizeTxRefSegment(userId);
  const safeRandom = sanitizeTxRefSegment(randomToken);

  return {
    txId: `dep_${timestamp}_${safeRandom}`,
    txRef: `UNIRIDE_DEP_${safeUserId}_${timestamp}_${safeRandom}`,
  };
}

function getWallet({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    try {
      const wallet = await wallets.ensureWallet({
        userId,
        role: req.auth?.appRole ?? null,
      });

      return res.status(200).json({
        wallet,
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_get_failed",
        userId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load wallet." });
    }
  };
}

function toDriverPaymentProfileResponse(profile) {
  return {
    driverId: profile.driverId,
    paymentCode: profile.paymentCode ?? null,
    qrPayload: profile.qrPayload,
    displayName: profile.displayName,
    vehicleLabel: profile.vehicleLabel ?? null,
    plateNumberLast4: profile.plateNumberLast4 ?? null,
    photoUrl: profile.photoUrl ?? null,
    isActive: profile.isActive === true,
    canReceivePayment: profile.canReceivePayment === true,
  };
}

function toPublicDriverPaymentProfileResponse(profile) {
  return {
    driverId: profile.driverId,
    paymentCode: profile.paymentCode ?? null,
    displayName: profile.displayName,
    photoUrl: profile.photoUrl ?? null,
    vehicleLabel: profile.vehicleLabel ?? null,
    plateNumberLast4: profile.plateNumberLast4 ?? null,
    canReceivePayment:
      profile.isActive === true && profile.canReceivePayment === true,
  };
}

function getDriverQrProfile({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    if (!wallets?.getDriverPaymentProfile) {
      logger?.error?.({
        event: "driver_qr_profile_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Driver QR profile service is unavailable." });
    }

    try {
      const profile = await wallets.getDriverPaymentProfile(userId);
      if (!profile) {
        return res.status(404).json({
          error: "Driver QR code has not been generated.",
          code: "DRIVER_QR_NOT_GENERATED",
        });
      }

      return res.status(200).json({
        profile: toDriverPaymentProfileResponse(profile),
      });
    } catch (error) {
      logger?.error?.({
        event: "driver_qr_profile_get_failed",
        userId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load driver QR profile." });
    }
  };
}

function generateDriverQrProfile({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    if (
      !wallets?.ensureDriverPaymentProfile ||
      !wallets?.getDriverPaymentProfile ||
      !wallets?.getUserProfile
    ) {
      logger?.error?.({
        event: "driver_qr_profile_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Driver QR profile service is unavailable." });
    }

    try {
      const existingProfile = await wallets.getDriverPaymentProfile(userId);
      if (
        existingProfile &&
        (existingProfile.isActive !== true ||
          existingProfile.canReceivePayment !== true)
      ) {
        return res.status(403).json({
          error: "Driver payment receiving is disabled.",
          code: "DRIVER_PAYMENT_DISABLED",
        });
      }

      const userProfile = await wallets.getUserProfile(userId);
      if (!userProfile || userProfile.role !== "rider" || !userProfile.name) {
        return res.status(409).json({
          error: "Driver profile is incomplete.",
          code: "DRIVER_PROFILE_INCOMPLETE",
        });
      }

      const profile = await wallets.ensureDriverPaymentProfile({
        driverId: userId,
        displayName: userProfile.name,
        vehicleLabel: userProfile.vehicleLabel,
        plateNumber: userProfile.plateNumber,
        photoUrl: userProfile.photoUrl,
      });

      logger?.info?.({
        event: "driver_qr_profile_generated",
        userId,
      });

      return res.status(201).json({
        profile: toDriverPaymentProfileResponse(profile),
      });
    } catch (error) {
      logger?.error?.({
        event: "driver_qr_profile_generate_failed",
        userId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to generate driver QR profile." });
    }
  };
}

function getDriverPaymentProfile({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    const driverId = req.params?.driverId?.toString().trim();
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!driverId) {
      return res.status(400).json({
        error: "driverId is required.",
        code: "INVALID_DRIVER_ID",
      });
    }

    if (!wallets?.getDriverPaymentProfile) {
      logger?.error?.({
        event: "driver_payment_profile_store_missing",
        userId,
        driverId,
      });
      return res.status(503).json({ error: "Driver payment profile service is unavailable." });
    }

    try {
      const profile = await wallets.getDriverPaymentProfile(driverId);
      if (!profile) {
        return res.status(404).json({
          error: "Driver payment profile not found.",
          code: "DRIVER_PROFILE_NOT_FOUND",
        });
      }
      if (profile.isActive !== true || profile.canReceivePayment !== true) {
        return res.status(403).json({
          error: "Driver payment receiving is disabled.",
          code: "DRIVER_PAYMENT_DISABLED",
        });
      }

      return res.status(200).json({
        profile: toPublicDriverPaymentProfileResponse(profile),
      });
    } catch (error) {
      logger?.error?.({
        event: "driver_payment_profile_get_failed",
        userId,
        driverId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load driver payment profile." });
    }
  };
}

function getDriverPaymentProfileByCode({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    const paymentCode = req.params?.paymentCode?.toString().trim().toLowerCase();
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!/^[a-z0-9]{5}$/.test(paymentCode ?? "")) {
      return res.status(400).json({
        error: "paymentCode must be exactly 5 lowercase letters or digits.",
        code: "INVALID_PAYMENT_CODE",
      });
    }

    if (!wallets?.findDriverPaymentProfileByPaymentCode) {
      logger?.error?.({
        event: "driver_payment_code_lookup_store_missing",
        userId,
        paymentCode,
      });
      return res.status(503).json({ error: "Driver payment profile service is unavailable." });
    }

    try {
      const profile = await wallets.findDriverPaymentProfileByPaymentCode(paymentCode);
      if (!profile) {
        return res.status(404).json({
          error: "Driver payment profile not found.",
          code: "DRIVER_PROFILE_NOT_FOUND",
        });
      }
      if (profile.isActive !== true || profile.canReceivePayment !== true) {
        return res.status(403).json({
          error: "Driver payment receiving is disabled.",
          code: "DRIVER_PAYMENT_DISABLED",
        });
      }

      return res.status(200).json({
        profile: toPublicDriverPaymentProfileResponse(profile),
      });
    } catch (error) {
      logger?.error?.({
        event: "driver_payment_profile_code_get_failed",
        userId,
        paymentCode,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load driver payment profile." });
    }
  };
}

async function createWalletPinHash(pin) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derivedKey = await scryptAsync(pin, salt);
  return {
    walletPinAlgorithm: WALLET_PIN_ALGORITHM,
    walletPinSalt: salt,
    walletPinHash: derivedKey.toString("hex"),
  };
}

async function verifyWalletPin(pin, security) {
  if (
    !security ||
    security.walletPinAlgorithm !== WALLET_PIN_ALGORITHM ||
    !security.walletPinSalt ||
    !security.walletPinHash
  ) {
    return false;
  }

  const expected = Buffer.from(security.walletPinHash, "hex");
  const actual = await scryptAsync(pin, security.walletPinSalt, expected.length);
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

function hasWalletPin(security) {
  return (
    security?.walletPinAlgorithm === WALLET_PIN_ALGORITHM &&
    typeof security.walletPinHash === "string" &&
    security.walletPinHash.length > 0
  );
}

function toMillis(value) {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value.toMillis === "function") return value.toMillis();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isWalletPinLocked(security, nowMs = Date.now()) {
  const lockedUntilMs = toMillis(security?.pinLockedUntil);
  return lockedUntilMs != null && lockedUntilMs > Number(nowMs);
}

function walletPinLockedResponse(res) {
  return res.status(423).json({
    error: "Wallet PIN is temporarily locked. Try again later.",
    code: "WALLET_PIN_LOCKED",
  });
}

async function recordWalletPinFailure({
  wallets,
  userId,
  nowMs,
}) {
  if (!wallets?.recordWalletPinFailure) return null;
  return wallets.recordWalletPinFailure({
    userId,
    maxAttempts: WALLET_PIN_MAX_FAILED_ATTEMPTS,
    lockDurationMs: WALLET_PIN_LOCK_DURATION_MS,
    nowMs,
  });
}

function getWalletPinStatus({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!wallets?.getWalletSecurity) {
      logger?.error?.({
        event: "wallet_pin_status_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Wallet PIN service is unavailable." });
    }

    try {
      const security = await wallets.getWalletSecurity(userId);
      return res.status(200).json({
        pinSet: hasWalletPin(security),
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_pin_status_failed",
        userId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load wallet PIN status." });
    }
  };
}

function setupWalletPin({ wallets, logger }) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (
      !wallets?.setWalletPin ||
      !wallets?.getWalletSecurity ||
      !wallets?.recordWalletPinFailure
    ) {
      logger?.error?.({
        event: "wallet_pin_setup_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Wallet PIN service is unavailable." });
    }

    const parsed = parseWalletPinBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    try {
      const security = await wallets.getWalletSecurity(userId);
      const pinAlreadySet = hasWalletPin(security);

      if (!pinAlreadySet && parsed.mode !== "setup") {
        return res.status(409).json({
          error: "Wallet PIN is not set.",
          code: "WALLET_PIN_NOT_SET",
        });
      }

      if (pinAlreadySet) {
        if (parsed.mode !== "change") {
          return res.status(409).json({
            error: "Current PIN is required to change wallet PIN.",
            code: "WALLET_PIN_ALREADY_SET",
          });
        }
        if (isWalletPinLocked(security)) {
          return walletPinLockedResponse(res);
        }

        const currentPinOk = await verifyWalletPin(parsed.currentPin, security);
        if (!currentPinOk) {
          const nextSecurity = await recordWalletPinFailure({
            wallets,
            userId,
            nowMs: Date.now(),
          });
          if (isWalletPinLocked(nextSecurity)) {
            return walletPinLockedResponse(res);
          }
          return res.status(403).json({
            error: "Wallet PIN is incorrect.",
            code: "INVALID_WALLET_PIN",
          });
        }
      }

      const hash = await createWalletPinHash(
        parsed.mode === "change" ? parsed.newPin : parsed.pin
      );
      await wallets.setWalletPin({
        userId,
        ...hash,
      });
      return res.status(200).json({ success: true, pinSet: true });
    } catch (error) {
      logger?.error?.({
        event: "wallet_pin_setup_failed",
        userId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to set wallet PIN." });
    }
  };
}

function qrPaymentErrorResponse(error) {
  switch (error?.code) {
    case "wallet/self-payment":
      return [400, "SELF_PAYMENT_NOT_ALLOWED", "Student cannot pay self."];
    case "wallet/student-wallet-not-found":
      return [404, "WALLET_NOT_FOUND", "Student wallet not found."];
    case "wallet/driver-not-found":
      return [404, "DRIVER_PROFILE_NOT_FOUND", "Driver payment profile not found."];
    case "wallet/driver-payment-disabled":
      return [403, "DRIVER_PAYMENT_DISABLED", "Driver payment receiving is disabled."];
    case "wallet/insufficient-balance":
      return [409, "INSUFFICIENT_BALANCE", "Insufficient wallet balance."];
    case "wallet/idempotency-conflict":
      return [409, "IDEMPOTENCY_CONFLICT", "Payment request conflicts with a previous request."];
    case "wallet/pricing-quote-expired":
      return [409, "PRICING_QUOTE_EXPIRED", "Payment pricing has expired. Review the updated total and try again."];
    case "wallet/pricing-quote-conflict":
      return [409, "PRICING_QUOTE_CONFLICT", "Payment pricing does not match this payment."];
    case "wallet/pricing-quote-invalid":
      return [400, "INVALID_PRICING_QUOTE", "Payment pricing is invalid."];
    case "wallet/pricing-unavailable":
      return [503, "PRICING_UNAVAILABLE", "Payment pricing is temporarily unavailable."];
    default:
      return [500, "PAY_DRIVER_FAILED", "Unable to pay driver."];
  }
}

function quotePayDriver({
  wallets,
  rides,
  logger,
  now = Date.now,
  pricingSecret = process.env.WALLET_PAYMENT_PRICING_SECRET,
} = {}) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!wallets?.getDriverPaymentProfile || !rides) {
      return res.status(503).json({
        error: "Payment pricing is temporarily unavailable.",
        code: "PRICING_UNAVAILABLE",
      });
    }

    const parsed = parsePayDriverQuoteBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    const startedAt = now();
    try {
      const [profile, pricing] = await Promise.all([
        wallets.getDriverPaymentProfile(parsed.driverId),
        resolveQrPaymentPricing({
          rides,
          studentId: userId,
          driverId: parsed.driverId,
          amount: parsed.amount,
        }),
      ]);
      if (!profile) {
        return res.status(404).json({
          error: "Driver payment profile not found.",
          code: "DRIVER_PROFILE_NOT_FOUND",
        });
      }
      if (profile.isActive !== true || profile.canReceivePayment !== true) {
        return res.status(403).json({
          error: "Driver payment receiving is disabled.",
          code: "DRIVER_PAYMENT_DISABLED",
        });
      }

      const quote = createQrPaymentPricingQuote({
        pricing,
        studentId: userId,
        driverId: parsed.driverId,
        pricingSecret,
        nowMs: startedAt,
      });
      logger?.info?.({
        event: "wallet_pay_driver_quote_created",
        userId,
        driverId: parsed.driverId,
        amount: parsed.amount,
        hasActiveRide: pricing.hasActiveRide,
        pricingPolicyVersion: pricing.pricingPolicyVersion,
        durationMs: Math.max(0, now() - startedAt),
      });
      return res.status(200).json(quote);
    } catch (error) {
      const [statusCode, code, message] = qrPaymentErrorResponse(error);
      logger?.error?.({
        event: "wallet_pay_driver_quote_failed",
        userId,
        driverId: parsed.driverId,
        code,
        durationMs: Math.max(0, now() - startedAt),
        err: String(error),
      });
      return res.status(statusCode).json({ error: message, code });
    }
  };
}

function payDriver({
  wallets,
  rides,
  logger,
  now = Date.now,
  randomToken = createRandomToken,
  pricingSecret = process.env.WALLET_PAYMENT_PRICING_SECRET,
} = {}) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (
      !wallets?.getWalletSecurity ||
      !wallets?.recordWalletPinFailure ||
      !wallets?.resetWalletPinFailures ||
      !wallets?.startWalletPaymentAttempt ||
      !wallets?.markWalletPaymentAttemptAuthorized ||
      !wallets?.markWalletPaymentAttemptFailed ||
      !wallets?.payDriverWithWallet
    ) {
      logger?.error?.({
        event: "wallet_pay_driver_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Wallet payment service is unavailable." });
    }

    const parsed = parsePayDriverBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    let attemptStarted = false;
    const markAttemptFailed = async ({ code, message, reviewRequired = false }) => {
      if (!attemptStarted) return;
      try {
        await wallets.markWalletPaymentAttemptFailed({
          studentId: userId,
          clientRequestId: parsed.clientRequestId,
          failureCode: code,
          failureMessage: message,
          reviewRequired,
        });
      } catch (trackingError) {
        logger?.error?.({
          event: "wallet_pay_driver_attempt_update_failed",
          userId,
          clientRequestId: parsed.clientRequestId,
          code,
          err: String(trackingError),
        });
      }
    };

    try {
      const nowMs = now();
      let pricing;
      if (parsed.pricingQuoteToken) {
        const quotedPricing = verifyQrPaymentPricingQuote({
          token: parsed.pricingQuoteToken,
          studentId: userId,
          driverId: parsed.driverId,
          amount: parsed.amount,
          pricingSecret,
          nowMs,
        });
        if (
          quotedPricing.pricingPolicyVersion ===
          LEGACY_QR_PAYMENT_PRICING_POLICY_VERSION
        ) {
          const currentPricing = await resolveQrPaymentPricing({
            rides,
            studentId: userId,
            driverId: parsed.driverId,
            amount: parsed.amount,
          });
          if (!qrPaymentPricingMatches(quotedPricing, currentPricing)) {
            const error = new Error(
              "Payment pricing no longer matches the current ride context."
            );
            error.code = "wallet/pricing-quote-conflict";
            throw error;
          }
          pricing = currentPricing;
        } else {
          pricing = quotedPricing;
        }
      } else {
        pricing = await resolveQrPaymentPricing({
          rides,
          studentId: userId,
          driverId: parsed.driverId,
          amount: parsed.amount,
        });
      }
      const attempt = await wallets.startWalletPaymentAttempt({
        studentId: userId,
        driverId: parsed.driverId,
        amount: parsed.amount,
        clientRequestId: parsed.clientRequestId,
        ...pricing,
      });
      attemptStarted = true;

      const security = await wallets.getWalletSecurity(userId);
      if (!security) {
        await markAttemptFailed({
          code: "WALLET_PIN_NOT_SET",
          message: "Wallet PIN is not set.",
        });
        return res.status(409).json({
          error: "Wallet PIN is not set.",
          code: "WALLET_PIN_NOT_SET",
        });
      }
      if (isWalletPinLocked(security, nowMs)) {
        await markAttemptFailed({
          code: "WALLET_PIN_LOCKED",
          message: "Wallet PIN is temporarily locked.",
        });
        return walletPinLockedResponse(res);
      }

      const pinOk = await verifyWalletPin(parsed.pin, security);
      if (!pinOk) {
        const nextSecurity = await recordWalletPinFailure({
          wallets,
          userId,
          nowMs,
        });
        if (isWalletPinLocked(nextSecurity, nowMs)) {
          await markAttemptFailed({
            code: "WALLET_PIN_LOCKED",
            message: "Wallet PIN is temporarily locked.",
          });
          return walletPinLockedResponse(res);
        }
        await markAttemptFailed({
          code: "INVALID_WALLET_PIN",
          message: "Wallet PIN is incorrect.",
        });
        return res.status(403).json({
          error: "Wallet PIN is incorrect.",
          code: "INVALID_WALLET_PIN",
        });
      }
      await wallets.resetWalletPinFailures(userId);
      await wallets.markWalletPaymentAttemptAuthorized({
        studentId: userId,
        clientRequestId: parsed.clientRequestId,
      });

      const txId = createWalletPaymentReference({
        userId,
        nowMs,
        randomToken: randomToken(),
      });
      const result = await wallets.payDriverWithWallet({
        txId,
        studentId: userId,
        driverId: parsed.driverId,
        amount: parsed.amount,
        clientRequestId: parsed.clientRequestId,
        ...pricing,
      });
      if (!result.idempotent && wallets.markRecentWalletPaymentDuplicates) {
        try {
          await wallets.markRecentWalletPaymentDuplicates({
            attemptId: `${userId}_${parsed.clientRequestId}`,
            studentId: userId,
            driverId: parsed.driverId,
            amount: parsed.amount,
          });
        } catch (duplicateError) {
          logger?.error?.({
            event: "wallet_payment_duplicate_check_failed",
            userId,
            driverId: parsed.driverId,
            txId: result.txId,
            err: String(duplicateError),
          });
        }
      }

      logger?.info?.({
        event: result.idempotent ? "wallet_pay_driver_idempotent" : "wallet_pay_driver_success",
        userId,
        driverId: parsed.driverId,
        txId: result.txId,
        amount: result.amount,
        walletDebitAmount: result.walletDebitAmount ?? pricing.walletDebitAmount,
        serviceChargeAmount:
          result.serviceChargeAmount ?? pricing.serviceChargeAmount,
        hasActiveRide: result.hasActiveRide ?? pricing.hasActiveRide,
        pricingPolicyVersion:
          result.pricingPolicyVersion ?? pricing.pricingPolicyVersion,
        attemptPricingPolicyVersion: attempt?.pricingPolicyVersion ?? null,
      });

      return res.status(200).json({
        success: true,
        idempotent: result.idempotent === true,
        txId: result.txId,
        amount: result.amount,
        driverAmount: result.driverAmount,
        commissionAmount: result.commissionAmount,
        serviceChargeAmount:
          result.serviceChargeAmount ?? pricing.serviceChargeAmount,
        walletDebitAmount: result.walletDebitAmount ?? pricing.walletDebitAmount,
        totalPlatformFeeAmount:
          result.totalPlatformFeeAmount ?? pricing.totalPlatformFeeAmount,
        hasActiveRide: result.hasActiveRide ?? pricing.hasActiveRide,
        activeRideId: result.activeRideId ?? pricing.activeRideId,
        activeRideStatus: result.activeRideStatus ?? pricing.activeRideStatus,
        pricingPolicyVersion:
          result.pricingPolicyVersion ?? pricing.pricingPolicyVersion,
        currency: "NGN",
        walletBalance: result.walletBalance,
      });
    } catch (error) {
      const [statusCode, code, message] = qrPaymentErrorResponse(error);
      await markAttemptFailed({
        code,
        message,
        reviewRequired: statusCode >= 500,
      });
      logger?.error?.({
        event: "wallet_pay_driver_failed",
        userId,
        driverId: parsed.driverId,
        code,
        err: String(error),
      });
      return res.status(statusCode).json({ error: message, code });
    }
  };
}

function getPayDriverStatus({ wallets, logger } = {}) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!wallets?.getPayDriverPaymentStatus) {
      logger?.error?.({
        event: "wallet_pay_driver_status_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Wallet payment status service is unavailable." });
    }

    const parsed = parsePayDriverStatusRequest(req);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    try {
      const result = await wallets.getPayDriverPaymentStatus({
        studentId: userId,
        clientRequestId: parsed.clientRequestId,
        driverId: parsed.driverId,
        amount: parsed.amount,
      });
      return res.status(200).json(result);
    } catch (error) {
      const [statusCode, code, message] = qrPaymentErrorResponse(error);
      logger?.error?.({
        event: "wallet_pay_driver_status_failed",
        userId,
        clientRequestId: parsed.clientRequestId,
        code,
        err: String(error),
      });
      return res.status(statusCode).json({ error: message, code });
    }
  };
}

function listBanks({ flutterwave, logger } = {}) {
  return async (_req, res) => {
    if (!flutterwave?.listBanks) {
      logger?.error?.({ event: "wallet_bank_list_provider_missing" });
      return res.status(503).json({ error: "Bank list service is unavailable." });
    }
    try {
      const banks = await flutterwave.listBanks({ country: "NG" });
      return res.status(200).json({
        banks: banks
          .map((bank) => ({
            id: asOptionalString(bank.id),
            name: asOptionalString(bank.name),
            code: asOptionalString(bank.code),
          }))
          .filter((bank) => bank.name && bank.code),
      });
    } catch (error) {
      logger?.error?.({ event: "wallet_bank_list_failed", err: String(error) });
      return res.status(500).json({ error: "Unable to load banks." });
    }
  };
}

function resolveDriverBankAccount({ flutterwave, logger } = {}) {
  return async (req, res) => {
    if (!flutterwave?.resolveBankAccount) {
      logger?.error?.({ event: "wallet_bank_resolve_provider_missing" });
      return res.status(503).json({ error: "Bank account verification is unavailable." });
    }
    const parsed = parseResolveBankAccountBody(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    try {
      const resolved = await flutterwave.resolveBankAccount({
        accountNumber: parsed.accountNumber,
        accountBank: parsed.bankCode,
      });
      const accountName = asOptionalString(resolved?.account_name);
      if (!accountName) {
        return res.status(422).json({ error: "Unable to verify account name." });
      }
      return res.status(200).json({
        accountName,
        accountNumberLast4: accountNumberLast4(parsed.accountNumber),
        bankCode: parsed.bankCode,
      });
    } catch (error) {
      logger?.warn?.({ event: "wallet_bank_resolve_failed", err: String(error) });
      return res.status(422).json({ error: "Unable to verify account details." });
    }
  };
}

function createDriverBankAccount({ wallets, flutterwave, logger, randomToken = createRandomToken } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    if (!wallets?.createDriverBankAccount || !flutterwave?.resolveBankAccount) {
      logger?.error?.({ event: "wallet_bank_create_service_missing", driverId });
      return res.status(503).json({ error: "Bank account service is unavailable." });
    }
    const parsed = parseCreateBankAccountBody(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    try {
      const resolved = await flutterwave.resolveBankAccount({
        accountNumber: parsed.accountNumber,
        accountBank: parsed.bankCode,
      });
      const resolvedName = asOptionalString(resolved?.account_name);
      if (
        !resolvedName ||
        normalizeAccountName(resolvedName) !== normalizeAccountName(parsed.accountName)
      ) {
        return res.status(409).json({ error: "Confirmed account name does not match." });
      }
      const account = await wallets.createDriverBankAccount({
        bankAccountId: `ba_${driverId}_${Date.now()}_${randomToken()}`,
        driverId,
        bankName: parsed.bankName,
        bankCode: parsed.bankCode,
        encryptedAccountNumber: encryptBankAccountNumber(parsed.accountNumber),
        accountNumberLast4: accountNumberLast4(parsed.accountNumber),
        accountName: resolvedName,
        isDefault: parsed.isDefault,
      });
      return res.status(201).json({ account });
    } catch (error) {
      if (error?.code === "wallet/manual-payout-active") {
        return res.status(409).json({ error: error.message });
      }
      logger?.error?.({ event: "wallet_bank_create_failed", driverId, err: String(error) });
      return res.status(500).json({ error: "Unable to save bank account." });
    }
  };
}

function saveAdminDriverBankAccount({
  wallets,
  flutterwave,
  logger,
  randomToken = createRandomToken,
} = {}) {
  return async (req, res) => {
    const adminId = req.auth?.uid;
    const driverId = asOptionalString(req.params?.driverId);
    if (!adminId) return res.status(401).json({ error: "Authentication required." });
    if (!driverId) return res.status(400).json({ error: "driverId is required." });
    if (
      !wallets?.getUserProfile ||
      !wallets?.listDriverBankAccounts ||
      !wallets?.createDriverBankAccount ||
      !wallets?.updateDriverBankAccount ||
      !flutterwave?.listBanks ||
      !flutterwave?.resolveBankAccount
    ) {
      logger?.error?.({ event: "wallet_admin_bank_save_service_missing", adminId, driverId });
      return res.status(503).json({ error: "Bank account service is unavailable." });
    }
    const parsed = parseAdminSaveBankAccountBody(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });

    try {
      const profile = await wallets.getUserProfile(driverId);
      if (!profile || profile.role !== "rider") {
        return res.status(404).json({ error: "Driver not found." });
      }
      const existingAccounts = await wallets.listDriverBankAccounts(driverId);
      if (!parsed.bankAccountId && existingAccounts.length > 0) {
        return res.status(409).json({
          error: "This driver already has a bank account. Edit the existing account.",
        });
      }

      let banks;
      let resolved;
      try {
        [banks, resolved] = await Promise.all([
          flutterwave.listBanks({ country: "NG" }),
          flutterwave.resolveBankAccount({
            accountNumber: parsed.accountNumber,
            accountBank: parsed.bankCode,
          }),
        ]);
      } catch (error) {
        logger?.warn?.({
          event: "wallet_admin_bank_verification_failed",
          adminId,
          driverId,
          err: String(error),
        });
        return res.status(422).json({ error: "Unable to verify account details." });
      }
      const bank = (banks ?? []).find(
        (candidate) => asOptionalString(candidate?.code) === parsed.bankCode
      );
      const bankName = asOptionalString(bank?.name);
      const accountName = asOptionalString(resolved?.account_name);
      if (!bankName || !accountName) {
        return res.status(422).json({ error: "Unable to verify account details." });
      }

      const input = {
        bankAccountId:
          parsed.bankAccountId ?? `ba_${driverId}_${Date.now()}_${randomToken()}`,
        driverId,
        bankName,
        bankCode: parsed.bankCode,
        encryptedAccountNumber: encryptBankAccountNumber(parsed.accountNumber),
        accountNumberLast4: accountNumberLast4(parsed.accountNumber),
        accountName,
      };
      const account = parsed.bankAccountId
        ? await wallets.updateDriverBankAccount(input)
        : await wallets.createDriverBankAccount({ ...input, isDefault: true });

      logger?.info?.({
        event: parsed.bankAccountId
          ? "wallet_admin_bank_account_updated"
          : "wallet_admin_bank_account_created",
        adminId,
        driverId,
        bankAccountId: account.bankAccountId,
      });
      return res.status(parsed.bankAccountId ? 200 : 201).json({
        account: {
          bankAccountId: account.bankAccountId,
          bankName: account.bankName ?? null,
          bankCode: account.bankCode ?? null,
          accountName: account.accountName ?? null,
          accountNumberLast4: account.accountNumberLast4 ?? null,
          isDefault: account.isDefault === true,
          isVerified: account.isVerified === true,
        },
      });
    } catch (error) {
      const conflictCodes = new Set([
        "wallet/manual-payout-active",
        "wallet/bank-account-not-found",
        "wallet/bank-account-exists",
      ]);
      if (conflictCodes.has(error?.code)) {
        return res.status(409).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_bank_save_failed",
        adminId,
        driverId,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to save bank account." });
    }
  };
}

function listDriverBankAccounts({ wallets, logger } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    if (!wallets?.listDriverBankAccounts) {
      logger?.error?.({ event: "wallet_bank_list_store_missing", driverId });
      return res.status(503).json({ error: "Bank account service is unavailable." });
    }
    try {
      const accounts = await wallets.listDriverBankAccounts(driverId);
      return res.status(200).json({ accounts });
    } catch (error) {
      logger?.error?.({ event: "wallet_bank_list_driver_failed", driverId, err: String(error) });
      return res.status(500).json({ error: "Unable to load bank accounts." });
    }
  };
}

function deleteDriverBankAccount({ wallets, logger } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    if (!wallets?.deleteDriverBankAccount) {
      logger?.error?.({ event: "wallet_bank_delete_store_missing", driverId });
      return res.status(503).json({ error: "Bank account service is unavailable." });
    }
    try {
      await wallets.deleteDriverBankAccount({
        driverId,
        bankAccountId: req.params?.id,
      });
      return res.status(200).json({ success: true });
    } catch (error) {
      logger?.warn?.({ event: "wallet_bank_delete_failed", driverId, err: String(error) });
      if (error?.code === "wallet/manual-payout-active") {
        return res.status(409).json({ error: error.message });
      }
      if (error?.code === "wallet/active-withdrawal-exists") {
        return res.status(409).json({ error: error.message });
      }
      return res.status(404).json({ error: "Bank account not found." });
    }
  };
}

function withdrawalErrorResponse(error) {
  switch (error?.code) {
    case "withdrawal/policy-config-invalid":
      return [
        503,
        "WITHDRAWAL_POLICY_UNAVAILABLE",
        "Withdrawal pricing is temporarily unavailable.",
      ];
    case "wallet/bank-account-not-verified":
      return [409, "BANK_ACCOUNT_NOT_VERIFIED", "Choose a verified bank account."];
    case "wallet/driver-withdrawal-disabled":
      return [403, "DRIVER_WITHDRAWAL_DISABLED", "Driver account is not active for withdrawals."];
    case "wallet/driver-wallet-not-found":
      return [404, "WALLET_NOT_FOUND", "Driver wallet not found."];
    case "wallet/negative-balance":
      return [409, "WALLET_REVIEW_REQUIRED", "Wallet balance requires review."];
    case "wallet/insufficient-balance":
      return [409, "INSUFFICIENT_BALANCE", "Insufficient wallet balance."];
    case "wallet/daily-withdrawal-limit":
      return [409, "DAILY_WITHDRAWAL_LIMIT", "Daily withdrawal limit exceeded."];
    case "wallet/withdrawal-idempotency-conflict":
      return [409, "IDEMPOTENCY_CONFLICT", "Withdrawal request conflicts with a previous request."];
    case "wallet/active-withdrawal-exists":
      return [409, "ACTIVE_WITHDRAWAL_EXISTS", "A withdrawal is already in progress."];
    case "wallet/active-withdrawal-invalid":
      return [409, "WALLET_REVIEW_REQUIRED", "Withdrawal state requires review."];
    case "wallet/withdrawal-concurrency-not-ready":
      return [
        503,
        "WITHDRAWAL_TEMPORARILY_UNAVAILABLE",
        "Withdrawals are temporarily unavailable.",
      ];
    case "wallet/withdrawal-status-inconsistent":
      return [500, "WITHDRAWAL_STATUS_INCONSISTENT", "Withdrawal state requires review."];
    case "wallet/manual-payout-active":
      return [409, "MANUAL_PAYOUT_ACTIVE", "A manual payout is already in progress."];
    default:
      return [500, "WITHDRAWAL_FAILED", "Unable to request withdrawal."];
  }
}

async function verifyWalletPinForRequest({ wallets, userId, pin, nowMs, res }) {
  const security = await wallets.getWalletSecurity(userId);
  if (!security) {
    res.status(409).json({
      error: "Wallet PIN is not set.",
      code: "WALLET_PIN_NOT_SET",
    });
    return false;
  }
  if (isWalletPinLocked(security, nowMs)) {
    walletPinLockedResponse(res);
    return false;
  }
  const pinOk = await verifyWalletPin(pin, security);
  if (!pinOk) {
    const nextSecurity = await recordWalletPinFailure({ wallets, userId, nowMs });
    if (isWalletPinLocked(nextSecurity, nowMs)) {
      walletPinLockedResponse(res);
      return false;
    }
    res.status(403).json({
      error: "Wallet PIN is incorrect.",
      code: "INVALID_WALLET_PIN",
    });
    return false;
  }
  await wallets.resetWalletPinFailures(userId);
  return true;
}

async function dispatchWithdrawalTransfer({
  withdrawal,
  attempt = null,
  bankAccount,
  accountNumber,
  flutterwave,
  wallets,
  logger,
  callbackUrl = null,
  narration = WITHDRAWAL_NARRATION,
}) {
  const effectiveCallbackUrl = callbackUrl ?? getFlutterwaveTransferCallbackUrl();
  if (!effectiveCallbackUrl) {
    throw new Error("Flutterwave transfer callback URL is not configured.");
  }
  const effectiveAttemptId = attempt?.attemptId ?? withdrawal.activeAttemptId;
  const dispatchPayloadFingerprint = createWithdrawalDispatchFingerprint({
    withdrawalId: withdrawal.withdrawalId,
    attemptId: effectiveAttemptId,
    driverId: withdrawal.driverId,
    bankAccountId: withdrawal.bankAccountId,
    bankCode: bankAccount.bankCode,
    encryptedAccountNumber: bankAccount.encryptedAccountNumber,
    amountNaira: withdrawalProviderAmount(withdrawal),
    currency: withdrawal.currency,
    callbackUrl: effectiveCallbackUrl,
    narration,
    reference: attempt?.providerReference ?? withdrawal.flutterwaveReference,
    idempotencyKey: attempt?.providerIdempotencyKey ?? withdrawal.idempotencyKey,
    traceId: attempt?.traceId ?? withdrawal.withdrawalId,
  });
  if (attempt?.dispatchPayloadFingerprint !== dispatchPayloadFingerprint) {
    const error = new Error("Withdrawal dispatch identity does not match the locked request.");
    error.code = "wallet/withdrawal-dispatch-identity-mismatch";
    error.dispatchOutcome = "outcome_unknown";
    throw error;
  }
  await wallets.markWithdrawalDispatchStarted({
    withdrawalId: withdrawal.withdrawalId,
    driverId: withdrawal.driverId,
    attemptId: effectiveAttemptId,
  });
  logger?.info?.({
    event: "wallet_withdrawal_transfer_dispatch_started",
    ...withdrawalDispatchLogContext({
      withdrawal,
      attempt,
      bankAccount,
      callbackUrl: effectiveCallbackUrl,
    }),
  });
  const response = await flutterwave.createDirectBankTransfer({
    accountBank: bankAccount.bankCode,
    accountNumber,
    amountNaira: withdrawalProviderAmount(withdrawal),
    currency: withdrawal.currency,
    callbackUrl: effectiveCallbackUrl,
    narration,
    reference: attempt?.providerReference ?? withdrawal.flutterwaveReference,
    idempotencyKey: attempt?.providerIdempotencyKey ?? withdrawal.idempotencyKey,
    traceId: attempt?.traceId ?? withdrawal.withdrawalId,
    meta: {
      withdrawalId: withdrawal.withdrawalId,
      driverId: withdrawal.driverId,
      attemptId: effectiveAttemptId ?? null,
    },
  });
  const provider = extractDirectTransferProviderFields(response);
  const dispatchUpdate = await wallets.setWithdrawalTransferDispatch({
    withdrawalId: withdrawal.withdrawalId,
    driverId: withdrawal.driverId,
    attemptId: effectiveAttemptId,
    flutterwaveTransferId: provider.transferId,
    flutterwaveStatus: provider.status,
    providerResponse: sanitizeFlutterwaveTransferData(response),
  });
  if (dispatchUpdate?.updated !== true) {
    const error = new Error("Provider transfer identity could not be persisted.");
    error.code = "wallet/withdrawal-dispatch-persistence-failed";
    error.dispatchOutcome = "outcome_unknown";
    throw error;
  }
  logger?.info?.({
    event: "wallet_withdrawal_transfer_dispatched",
    withdrawalId: withdrawal.withdrawalId,
    driverId: withdrawal.driverId,
    providerTransferId: provider.transferId,
    providerStatus: provider.status,
  });
  return { providerTransferId: provider.transferId, providerStatus: provider.status };
}

function isPreProviderDispatchError(error) {
  if (["not_sent", "provider_rejected"].includes(error?.dispatchOutcome)) return true;
  if (error?.dispatchOutcome === "outcome_unknown") return false;
  const message = error?.message?.toString?.() ?? "";
  const statusCode = Number(error?.statusCode);
  const responseBody = error?.responseBody;
  const providerError =
    responseBody?.error && typeof responseBody.error === "object"
      ? responseBody.error
      : null;
  const providerErrorType = providerError?.type?.toString?.().trim?.() ?? "";
  const providerErrorCode = providerError?.code?.toString?.().trim?.() ?? "";
  const validationErrors = Array.isArray(providerError?.validation_errors)
    ? providerError.validation_errors
    : [];
  const isDeterministicProviderValidationReject =
    statusCode === 400 &&
    (
      providerErrorType === "REQUEST_NOT_VALID" ||
      providerErrorCode === "10400" ||
      validationErrors.length > 0
    );
  return (
    message.includes("callback URL is not configured") ||
    message.includes("Invalid Flutterwave transfer") ||
    message.includes("Missing Flutterwave transfer client credentials") ||
    message.includes("Missing Flutterwave credentials") ||
    isDeterministicProviderValidationReject
  );
}

function requestWithdrawal({
  wallets,
  flutterwave,
  logger,
  now = Date.now,
  randomToken = createRandomToken,
  withdrawalFeePolicyResolver = quoteWithdrawal,
  withdrawalPolicyContextResolver = resolveWithdrawalFeePolicy,
} = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    const withdrawalProtocol = requireWithdrawalProtocol(req, res);
    if (withdrawalProtocol == null) return;
    if (!areWithdrawalsEnabled()) {
      return res.status(503).json({
        error: "Withdrawals are temporarily unavailable.",
        code: "WITHDRAWALS_DISABLED",
      });
    }
    if (flutterwave?.canDispatchTransfer && !flutterwave.canDispatchTransfer()) {
      return res.status(503).json({
        error: "Withdrawals are temporarily unavailable.",
        code: "WITHDRAWAL_PROVIDER_UNAVAILABLE",
      });
    }
    if (
      !wallets?.getWalletSecurity ||
      !wallets?.recordWalletPinFailure ||
      !wallets?.resetWalletPinFailures ||
      !wallets?.lockWithdrawalRequest ||
      !wallets?.markWithdrawalDispatchStarted ||
      !wallets?.setWithdrawalTransferDispatch ||
      !wallets?.markWithdrawalAttemptDispatchFailed ||
      !wallets?.reverseWithdrawalPending
    ) {
      logger?.error?.({ event: "wallet_withdrawal_store_missing", driverId });
      return res.status(503).json({ error: "Withdrawal service is unavailable." });
    }
    if (!flutterwave?.createDirectBankTransfer) {
      logger?.error?.({ event: "wallet_withdrawal_provider_missing", driverId });
      return res.status(503).json({ error: "Withdrawal provider is unavailable." });
    }

    const providerCallbackUrl = getFlutterwaveTransferCallbackUrl();
    if (!providerCallbackUrl) {
      return res.status(503).json({
        error: "Withdrawals are temporarily unavailable.",
        code: "WITHDRAWAL_CALLBACK_NOT_CONFIGURED",
      });
    }

    const nowMs = now();
    try {
      const policyContext = withdrawalPolicyContextResolver({ nowMs });
      const feePolicyApplies = withdrawalProtocol === WITHDRAWAL_PROTOCOL_VERSION;
      const limits = {
        ...getWithdrawalLimits(),
        serviceFeeNgn: 0,
      };
      if (feePolicyApplies) {
        limits.serviceFeeNgn = policyContext.isFreeWithdrawalWindow
          ? 0
          : policyContext.serviceFeeNgn;
      }
      const parsed = parseWithdrawalRequestBody(req.body, limits);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });

      const feeQuote = withdrawalFeePolicyResolver({
        amount: parsed.amount,
        nowMs,
      });
      logger?.info?.({
        event: "wallet_withdrawal_request_received",
        driverId,
        bankAccountId: parsed.bankAccountId,
        amount: parsed.amount,
        feeAmount: feePolicyApplies ? feeQuote.feeAmount : 0,
        netAmount: feePolicyApplies ? feeQuote.netAmount : parsed.amount,
        clientRequestId: parsed.clientRequestId,
        minWithdrawalNgn: limits.minWithdrawalNgn,
        maxWithdrawalNgn: limits.maxWithdrawalNgn,
        dailyWithdrawalLimitNgn: limits.dailyWithdrawalLimitNgn,
        withdrawalDayKey: policyContext.dayKey,
        isFreeWithdrawalWindow: feeQuote.isFreeWithdrawalWindow,
        feePolicyVersion: feePolicyApplies ? feeQuote.feePolicyVersion : null,
      });
      const pinOk = await verifyWalletPinForRequest({
        wallets,
        userId: driverId,
        pin: parsed.pin,
        nowMs,
        res,
      });
      if (!pinOk) return;

      const withdrawalId = createWithdrawalReference({
        driverId,
        nowMs,
        randomToken: randomToken(),
      });
      const flutterwaveReference = withdrawalId;
      const providerIdempotencyKey = createProviderIdempotencyKey({
        withdrawalId,
        operation: "create",
        attemptIdentity: "1",
      });
      const result = await wallets.lockWithdrawalRequest({
        withdrawalId,
        driverId,
        bankAccountId: parsed.bankAccountId,
        amount: parsed.amount,
        clientRequestId: parsed.clientRequestId,
        flutterwaveReference,
        idempotencyKey: providerIdempotencyKey,
        providerTransport: flutterwave.providerTransport ?? "direct_legacy",
        providerKeyVersion: flutterwave.providerKeyVersion ?? GATEWAY_KEY_VERSION,
        providerCallbackUrl,
        providerNarration: WITHDRAWAL_NARRATION,
        dayKey: policyContext.dayKey,
        dailyLimitAmount: limits.dailyWithdrawalLimitNgn,
        feeAmount: feePolicyApplies ? feeQuote.feeAmount : 0,
        feePolicyVersion: feePolicyApplies
          ? feeQuote.feePolicyVersion
          : null,
      });

      logger?.info?.({
        event: "wallet_withdrawal_lock_committed",
        driverId,
        withdrawalId,
        attemptId: result.attempt?.attemptId ?? result.withdrawal.activeAttemptId ?? null,
        bankAccountId: parsed.bankAccountId,
        amount: parsed.amount,
        feeAmount: feePolicyApplies ? feeQuote.feeAmount : 0,
        netAmount: feePolicyApplies ? feeQuote.netAmount : parsed.amount,
        idempotent: result.idempotent === true,
        withdrawalStatus: result.withdrawal?.status ?? null,
        pendingWithdrawalBalance:
          result.withdrawal?.pendingWithdrawalBalance ?? null,
        repairedActiveWithdrawalId: result.repairedActiveWithdrawalId ?? null,
      });

      if (result.repairedActiveWithdrawalId != null) {
        logger?.warn?.({
          event: "wallet_active_withdrawal_pointer_repaired",
          driverId,
          previousWithdrawalId: result.repairedActiveWithdrawalId,
          withdrawalId: result.withdrawal.withdrawalId,
        });
      }

      if (result.idempotent === true) {
        return res.status(200).json({
          success: true,
          idempotent: true,
          withdrawal: result.withdrawal,
          message: "Withdrawal processing. Most bank transfers complete shortly.",
        });
      }

      try {
        const accountNumber = decryptBankAccountNumber(
          result.bankAccount.encryptedAccountNumber
        );
        await dispatchWithdrawalTransfer({
          withdrawal: result.withdrawal,
          attempt: result.attempt,
          bankAccount: result.bankAccount,
          accountNumber,
          flutterwave,
          wallets,
          logger,
          callbackUrl: providerCallbackUrl,
          narration: WITHDRAWAL_NARRATION,
        });
      } catch (dispatchError) {
        const beforeProvider = isPreProviderDispatchError(dispatchError);
        const rawSafeProviderResponse = withdrawalDispatchFailureDiagnostics(
          dispatchError,
          { beforeProvider }
        );
        const dispatchState = await wallets.markWithdrawalAttemptDispatchFailed({
          withdrawalId: result.withdrawal.withdrawalId,
          attemptId: result.attempt?.attemptId ?? result.withdrawal.activeAttemptId,
          reason: "Transfer dispatch did not return a provider confirmation.",
          beforeProvider,
          rawSafeProviderResponse,
        });
        logger?.error?.({
          event: "wallet_withdrawal_dispatch_failed",
          driverId,
          withdrawalId: result.withdrawal.withdrawalId,
          attemptId: result.attempt?.attemptId ?? result.withdrawal.activeAttemptId ?? null,
          beforeProvider,
          providerErrorStatus: dispatchError?.statusCode ?? null,
          providerErrorResponse: sanitizeDispatchErrorResponse(dispatchError),
          ...toErrorLogFields(dispatchError, "dispatchError"),
        });
        if (beforeProvider && dispatchState.updated !== false) {
          try {
            const reversed = await wallets.reverseWithdrawalPending({
              withdrawalId: result.withdrawal.withdrawalId,
              attemptId: result.attempt?.attemptId ?? result.withdrawal.activeAttemptId,
              reason: "Transfer dispatch failed before reaching Flutterwave.",
              failureReason: "Withdrawal could not be sent. Funds were returned to wallet.",
            });
            logActiveWithdrawalMarkerMismatch({
              logger,
              result: reversed,
              driverId,
              withdrawalId: result.withdrawal.withdrawalId,
              source: "request_pre_provider_reversal",
            });
            return res.status(503).json({
              error: "Withdrawal could not be sent. Your funds have been returned to your wallet.",
              code: "WITHDRAWAL_DISPATCH_FAILED_FUNDS_RETURNED",
              withdrawal: reversed.withdrawal,
              message: "Withdrawal could not be sent. Your funds have been returned to your wallet.",
            });
          } catch (reverseError) {
            logger?.error?.({
              event: "wallet_withdrawal_pre_provider_reverse_failed",
              driverId,
              withdrawalId: result.withdrawal.withdrawalId,
              err: String(reverseError),
            });
          }
        }
        if (!beforeProvider) {
          return res.status(202).json({
            success: true,
            code: "WITHDRAWAL_RECOVERY_PENDING",
            withdrawal: dispatchState.withdrawal,
            message: "Withdrawal processing. We are safely confirming it with Flutterwave.",
          });
        }
        return res.status(503).json({
          error: "Withdrawal could not be completed automatically.",
          code: "WITHDRAWAL_DISPATCH_FAILED",
          withdrawal: dispatchState.withdrawal,
          message: "Withdrawal could not be completed automatically.",
        });
      }

      return res.status(201).json({
        success: true,
        idempotent: false,
        withdrawal: result.withdrawal,
        message: "Withdrawal processing. Most bank transfers complete shortly.",
      });
    } catch (error) {
      const [statusCode, code, message] = withdrawalErrorResponse(error);
      logger?.error?.({
        event: "wallet_withdrawal_request_failed",
        driverId,
        code,
        err: String(error),
      });
      return res.status(statusCode).json({
        error: message,
        code,
        ...(code === "ACTIVE_WITHDRAWAL_EXISTS" && error?.withdrawal
          ? { withdrawal: error.withdrawal }
          : {}),
      });
    }
  };
}

function listWithdrawals({ wallets, logger } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    try {
      const withdrawals = await wallets.listWithdrawalsForDriver({ driverId, limit: 25 });
      return res.status(200).json({ withdrawals });
    } catch (error) {
      logger?.error?.({ event: "wallet_withdrawal_list_failed", driverId, err: String(error) });
      return res.status(500).json({ error: "Unable to load withdrawals." });
    }
  };
}

function getWithdrawalStatus({ wallets, logger } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    if (!requireWithdrawalProtocol(req, res)) return;
    if (!wallets?.getWithdrawalStatusForDriver) {
      return res.status(503).json({ error: "Withdrawal status service is unavailable." });
    }

    const clientRequestId = req.params?.clientRequestId?.toString().trim();
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(clientRequestId ?? "")) {
      return res.status(400).json({ error: "Invalid withdrawal request identifier." });
    }

    try {
      const result = await wallets.getWithdrawalStatusForDriver({
        driverId,
        clientRequestId,
      });
      logger?.info?.({
        event: "wallet_withdrawal_status_recovered",
        driverId,
        clientRequestId,
        status: result.status,
        terminal: result.terminal === true,
      });
      res.set?.("Cache-Control", "private, no-store, max-age=0");
      return res.status(200).json(result);
    } catch (error) {
      logger?.error?.({
        event: "wallet_withdrawal_status_failed",
        driverId,
        clientRequestId,
        code: error?.code ?? null,
        err: String(error),
      });
      if (error?.code === "wallet/withdrawal-status-inconsistent") {
        return res.status(500).json({
          error: "Withdrawal status requires support review.",
          code: "WITHDRAWAL_STATUS_INCONSISTENT",
        });
      }
      return res.status(500).json({ error: "Unable to load withdrawal status." });
    }
  };
}

function getWithdrawal({ wallets, logger } = {}) {
  return async (req, res) => {
    const driverId = req.auth?.uid;
    if (!driverId) return res.status(401).json({ error: "Authentication required." });
    try {
      const withdrawal = await wallets.getWithdrawalForDriver({
        driverId,
        withdrawalId: req.params?.id,
      });
      if (!withdrawal) return res.status(404).json({ error: "Withdrawal not found." });
      return res.status(200).json({ withdrawal });
    } catch (error) {
      logger?.error?.({ event: "wallet_withdrawal_get_failed", driverId, err: String(error) });
      return res.status(500).json({ error: "Unable to load withdrawal." });
    }
  };
}

function handleFlutterwaveDepositRedirect({ logger } = {}) {
  return async (req, res) => {
    const status = req.query?.status;
    const txRef = req.query?.tx_ref;
    const transactionId = req.query?.transaction_id;
    const deepLink = buildDepositResultDeepLink({
      status,
      txRef,
      transactionId,
    });

    logger?.info?.({
      event: "wallet_deposit_redirect_received",
      status: status?.toString?.() ?? null,
      txRef: txRef?.toString?.() ?? null,
      transactionId: transactionId?.toString?.() ?? null,
    });

    return res.redirect(302, deepLink);
  };
}

function initiateDeposit({
  wallets,
  flutterwave,
  logger,
  minDepositNgn,
  maxDepositNgn,
  redirectUrl,
  now = Date.now,
  randomToken = createRandomToken,
} = {}) {
  const envLimits = getDepositLimits();
  const minAmount = Number.isInteger(minDepositNgn) ? minDepositNgn : envLimits.minDepositNgn;
  const configuredMaxAmount = Number.isInteger(maxDepositNgn)
    ? maxDepositNgn
    : envLimits.maxDepositNgn;
  const maxAmount = Math.max(configuredMaxAmount, minAmount);

  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const role = req.auth?.appRole ?? null;
    if (!ALLOWED_DEPOSIT_ROLES.has(role)) {
      return res.status(403).json({ error: "User is not allowed to deposit." });
    }

    const parsed = parseDepositAmount(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    if (parsed.amount < minAmount) {
      return res.status(400).json({
        error: `Minimum deposit is ${minAmount} NGN.`,
      });
    }

    if (parsed.amount > maxAmount) {
      return res.status(400).json({
        error: `Maximum deposit is ${maxAmount} NGN.`,
      });
    }

    const reference = createDepositReference({
      userId,
      nowMs: now(),
      randomToken: randomToken(),
    });
    const checkoutRedirectUrl = redirectUrl ?? getWalletRedirectUrl();
    if (!checkoutRedirectUrl) {
      logger?.error?.({
        event: "wallet_deposit_redirect_url_missing",
        userId,
      });
      return res.status(503).json({ error: "Payment redirect URL is not configured." });
    }

    if (!flutterwave?.initializeWalletDepositPayment) {
      logger?.error?.({
        event: "wallet_deposit_provider_missing",
        userId,
      });
      return res.status(503).json({ error: "Payment provider is not configured." });
    }

    const customerEmail =
      req.user?.email?.toString().trim() || req.auth?.email?.toString().trim() || null;
    if (!customerEmail) {
      return res.status(400).json({
        error: "A customer email is required to start a Flutterwave checkout.",
      });
    }

    try {
      const deposit = await wallets.createPendingDeposit({
        ...reference,
        userId,
        role,
        amount: parsed.amount,
        source: "wallet_screen",
      });
      const commission = calculateDepositCommission(deposit.amount);
      logger?.info?.({
        event: "wallet_deposit_initiated",
        userId,
        txId: deposit.txId,
        txRef: deposit.txRef,
        amount: deposit.amount,
        grossAmount: deposit.grossAmount ?? commission.grossAmount,
        commissionAmount: deposit.commissionAmount ?? commission.commissionAmount,
        creditedAmount: deposit.creditedAmount ?? commission.creditedAmount,
        currency: deposit.currency,
      });
      const profile = await wallets.getUserProfile?.(userId);
      const checkout = await flutterwave.initializeWalletDepositPayment({
        txRef: deposit.txRef,
        amountNaira: deposit.amount,
        redirectUrl: checkoutRedirectUrl,
        customerEmail,
        customerName: profile?.name ?? req.user?.name ?? null,
        customerPhone: profile?.phone ?? req.user?.phone_number ?? null,
        meta: {
          userId,
          purpose: "wallet_deposit",
          walletTransactionId: deposit.txId,
        },
        paymentOptions: "banktransfer, card, ussd",
      });

      await wallets.setDepositPaymentLink({
        txId: deposit.txId,
        userId,
        txRef: deposit.txRef,
        paymentLink: checkout.paymentLink,
      });
      logger?.info?.({
        event: "wallet_deposit_checkout_created",
        userId,
        txId: deposit.txId,
        txRef: deposit.txRef,
        amount: deposit.amount,
        grossAmount: deposit.grossAmount ?? commission.grossAmount,
        commissionAmount: deposit.commissionAmount ?? commission.commissionAmount,
        creditedAmount: deposit.creditedAmount ?? commission.creditedAmount,
        currency: deposit.currency,
        provider: "flutterwave",
      });

      return res.status(201).json({
        success: true,
        txRef: deposit.txRef,
        paymentLink: checkout.paymentLink,
        amount: deposit.amount,
        commissionAmount: deposit.commissionAmount ?? commission.commissionAmount,
        creditedAmount: deposit.creditedAmount ?? commission.creditedAmount,
        currency: deposit.currency,
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_deposit_initiate_failed",
        userId,
        txRef: reference.txRef,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to initiate deposit." });
    }
  };
}

function verifyDeposit({
  wallets,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
} = {}) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }

    const parsed = parseDepositVerificationBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
      logger?.error?.({
        event: "wallet_deposit_verify_provider_missing",
        userId,
        txRef: parsed.txRef,
      });
      return res.status(503).json({ error: "Payment provider is not configured." });
    }

    try {
      const deposit = await wallets.findDepositByTxRef(parsed.txRef);
      if (!deposit || deposit.userId !== userId) {
        return res.status(404).json({ error: "Deposit not found." });
      }

      const result = await confirmDeposit({
        wallets,
        flutterwave,
        txRef: parsed.txRef,
        transactionId: parsed.transactionId,
        logger,
      });

      if (result.status === "successful") {
        const wallet =
          result.walletBalance == null ? await wallets.getWallet(userId) : null;
        const walletBalance =
          result.walletBalance ?? Number(wallet?.availableBalance ?? 0);

        return res.status(200).json({
          success: true,
          status: "successful",
          walletBalance,
        });
      }

      if (result.status === "pending") {
        return res.status(200).json({
          success: false,
          status: "pending",
          message: result.message ?? "Payment is still being confirmed.",
        });
      }

      return res.status(200).json({
        success: false,
        status: result.status,
        message:
          result.reason ??
          result.message ??
          "Deposit could not be confirmed automatically.",
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_deposit_verify_failed",
        userId,
        txRef: parsed.txRef,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to verify deposit." });
    }
  };
}

function handleFlutterwaveDepositWebhook({
  wallets,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
  verifyWebhookSignature = verifyFlutterwaveWebhookSignature,
} = {}) {
  return async (req, res) => {
    try {
      if (!verifyWebhookSignature(req)) {
        return res.status(401).json({ error: "Invalid webhook signature." });
      }
    } catch (error) {
      logger?.error?.({
        event: "wallet_deposit_webhook_signature_failed",
        err: String(error),
      });
      return res.status(503).json({ error: "Webhook verification is not configured." });
    }

    if (isFlutterwaveTransferWebhook(req.body)) {
      const transfer = extractFlutterwaveTransferReference(req.body);
      if (!transfer.reference) {
        return res.status(200).json({
          success: true,
          ignored: true,
          reason: "missing_reference",
        });
      }
      if (
        !wallets?.findWithdrawalAttemptByReference ||
        !wallets?.findWithdrawalAttemptByTransferId ||
        !wallets?.getWithdrawalForAdmin ||
        !wallets?.recordWithdrawalAttemptProviderStatus ||
        !wallets?.finalizeWithdrawal
      ) {
        logger?.error?.({ event: "wallet_withdrawal_webhook_store_missing" });
        return res.status(503).json({ error: "Withdrawal webhook service is unavailable." });
      }
      logger?.info?.({
        event: "wallet_withdrawal_webhook_received",
        reference: transfer.reference,
        transferId: transfer.transferId,
        status: transfer.status,
      });

      try {
        let attempt = await wallets.findWithdrawalAttemptByReference(transfer.reference);
        if (!attempt && transfer.transferId) {
          attempt = await wallets.findWithdrawalAttemptByTransferId(transfer.transferId);
        }
        const withdrawal = attempt
          ? await wallets.getWithdrawalForAdmin(attempt.withdrawalId)
          : null;
        if (!withdrawal) {
          logger?.warn?.({
            event: "wallet_withdrawal_webhook_ignored",
            reference: transfer.reference,
            reason: "withdrawal_not_found",
          });
          return res.status(200).json({
            success: true,
            ignored: true,
            reason: "withdrawal_not_found",
          });
        }

        let verifiedTransfer = null;
        const providerTransferId = transfer.transferId ?? attempt.providerTransferId;
        if (flutterwave?.retrieveTransfer && providerTransferId) {
          verifiedTransfer = await flutterwave.retrieveTransfer(
            providerTransferId,
            {
              idempotencyKey: attempt.providerIdempotencyKey,
              traceId: attempt.traceId,
            }
          );
        }
        if (!verifiedTransfer) {
          await wallets.markWithdrawalReview?.({
            withdrawalId: withdrawal.withdrawalId,
            reason: "Transfer webhook could not be verified with Flutterwave.",
          });
          return res.status(200).json({ success: true, status: "review_required" });
        }
        const verified = verifiedTransfer
          ? extractFlutterwaveTransferReference({ data: verifiedTransfer })
          : transfer;
        const providerDetailsMatch =
          verified.transferId === providerTransferId &&
          verified.reference === attempt.providerReference &&
          Number(verified.amount) === withdrawalProviderAmount(withdrawal) &&
          verified.currency === withdrawal.currency;
        if (!providerDetailsMatch) {
          if (withdrawal.status !== "successful" && withdrawal.finalizedAttemptId == null) {
            await wallets.markWithdrawalReview?.({
              withdrawalId: withdrawal.withdrawalId,
              attemptId: attempt.attemptId,
              reason: "Provider transfer details did not match the withdrawal attempt.",
            });
          }
          return res.status(200).json({
            success: true,
            status: "review_required",
          });
        }
        const finalStatus = normalizeFlutterwaveTransferStatus(
          verified.status ?? transfer.status
        );
        const rawProviderStatus = verified.status ?? transfer.status;
        const verifiedProviderStatus =
          rawProviderStatus?.toString().trim().toLowerCase() === "reversed"
            ? rawProviderStatus
            : finalStatus;
        await wallets.recordWithdrawalAttemptProviderStatus({
          attemptId: attempt.attemptId,
          providerTransferId: verified.transferId,
          providerReference: verified.reference,
          providerStatus: verifiedProviderStatus,
          amount:
            verified.amount,
          currency: verified.currency,
          providerResponse: sanitizeFlutterwaveTransferData(verifiedTransfer),
          failureReason: finalStatus === "failed" ? "Flutterwave transfer failed." : null,
        });
        if (finalStatus === "processing") {
          return res.status(200).json({ success: true, status: "processing" });
        }
        const result = await wallets.finalizeWithdrawal({
          withdrawalId: withdrawal.withdrawalId,
          attemptId: attempt.attemptId,
          flutterwaveReference: verified.reference,
          providerTransferId: verified.transferId,
          providerStatus: verifiedProviderStatus,
          amount:
            verified.amount,
          currency: verified.currency,
          failureReason: finalStatus === "failed" ? "Flutterwave transfer failed." : null,
        });
        logActiveWithdrawalMarkerMismatch({
          logger,
          result,
          driverId: withdrawal.driverId,
          withdrawalId: withdrawal.withdrawalId,
          source: "flutterwave_webhook",
        });
        return res.status(200).json({
          success: result.withdrawal?.status === "successful",
          status: result.withdrawal?.status ?? finalStatus,
          alreadyFinalized: result.alreadyFinalized === true,
        });
      } catch (error) {
        logger?.error?.({
          event: "wallet_withdrawal_webhook_failed",
          reference: transfer.reference,
          transferId: transfer.transferId,
          err: String(error),
        });
        return res.status(500).json({ error: "Unable to process withdrawal webhook." });
      }
    }

    const { txRef, transactionId } = extractFlutterwaveWebhookDepositReference(req.body);
    logger?.info?.({
      event: "wallet_deposit_webhook_received",
      txRef,
      transactionId,
      provider: "flutterwave",
    });
    if (!txRef && !transactionId) {
      logger?.warn?.({
        event: "wallet_deposit_webhook_missing_reference",
      });
      return res.status(200).json({
        success: true,
        ignored: true,
        reason: "missing_reference",
      });
    }

    if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
      logger?.error?.({
        event: "wallet_deposit_webhook_provider_missing",
      });
      return res.status(503).json({ error: "Payment provider is not configured." });
    }

    try {
      const result = await confirmDeposit({
        wallets,
        flutterwave,
        txRef,
        transactionId,
        logger,
      });
      if (result.status === "successful") {
        logger?.info?.({
          event: "wallet_deposit_webhook_confirmed",
          txRef,
          transactionId,
          status: result.status,
          alreadyCredited: result.alreadyCredited === true,
        });
      }

      return res.status(200).json({
        success: result.status === "successful",
        status: result.status,
        alreadyCredited: result.alreadyCredited === true,
      });
    } catch (error) {
      if (
        error instanceof DepositConfirmationError &&
        (error.code === "wallet/deposit-not-found" ||
          error.code === "wallet/provider-tx-ref-missing")
      ) {
        logger?.warn?.({
          event: "wallet_deposit_webhook_ignored",
          txRef,
          transactionId,
          code: error.code,
        });
        return res.status(200).json({
          success: true,
          ignored: true,
          reason: error.code,
        });
      }

      logger?.error?.({
        event: "wallet_deposit_webhook_failed",
        txRef,
        transactionId,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to process webhook." });
    }
  };
}

function getAdminWalletFinancialSummary({ wallets, logger } = {}) {
  return async (_req, res) => {
    res.set?.("Cache-Control", "private, no-store, max-age=0");
    res.set?.("Pragma", "no-cache");
    if (!wallets?.getAdminWalletFinancialSummary) {
      logger?.error?.({ event: "wallet_admin_summary_store_missing" });
      return res.status(503).json({ error: "Wallet summary service is unavailable." });
    }

    try {
      const summary = await wallets.getAdminWalletFinancialSummary();
      logger?.info?.({
        event: "wallet_admin_summary_loaded",
        userWalletCount: summary.userWalletCount,
        driverWalletCount: summary.driverWalletCount,
        excludedWalletCount: summary.excludedWalletCount,
        complete: summary.complete,
        calculatedAt: summary.calculatedAt,
      });
      return res.status(200).json({ summary });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_summary_failed",
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to load wallet summary." });
    }
  };
}

function listAdminWithdrawals({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const limit = Number(req.query?.limit);
      const withdrawals = await wallets.listAdminWithdrawals({
        limit: Number.isInteger(limit) && limit > 0 ? Math.min(limit, 100) : 50,
        status: asOptionalString(req.query?.status),
      });
      const enriched = await Promise.all(
        withdrawals.map(async (withdrawal) => {
          const activeAttempt = withdrawal.activeAttemptId
            ? await wallets.getWithdrawalAttempt?.(withdrawal.activeAttemptId)
            : null;
          return toAdminWithdrawalResponse(withdrawal, {
            activeAttempt,
            includeAttempts: false,
          });
        })
      );
      return res.status(200).json({ withdrawals: enriched });
    } catch (error) {
      logger?.error?.({ event: "wallet_admin_withdrawals_failed", err: String(error) });
      return res.status(500).json({ error: "Unable to load withdrawals." });
    }
  };
}

const DEPOSIT_RESOLUTION_BUCKETS = Object.freeze({
  USER_DID_NOT_COMPLETE: "user_did_not_complete_payment",
  PAID_PROVIDER_NOT_CONFIRMED: "paid_provider_not_confirmed",
  PROVIDER_CONFIRMED_NOT_CREDITED: "provider_confirmed_not_credited",
  CREDITED_APP_STALE: "credited_app_stale",
  UNSAFE_TO_AUTO_CREDIT: "unsafe_to_auto_credit",
  HEALTHY: "healthy",
});

const NON_TERMINAL_PROVIDER_STATUSES = new Set([
  "pending",
  "processing",
  "queued",
  "initiated",
]);

function classifyAdminDeposit(deposit, { ledger = undefined } = {}) {
  if (!deposit) return null;

  if (deposit.status === "review_required") {
    return {
      resolutionBucket: DEPOSIT_RESOLUTION_BUCKETS.UNSAFE_TO_AUTO_CREDIT,
      recommendedAction:
        "Inspect the provider and local payment details. Do not credit automatically.",
    };
  }

  if (deposit.providerStatus === "successful" && deposit.credited !== true) {
    return {
      resolutionBucket:
        DEPOSIT_RESOLUTION_BUCKETS.PROVIDER_CONFIRMED_NOT_CREDITED,
      recommendedAction:
        "Reverify now. The existing idempotent confirmation path will credit only if all details match.",
    };
  }

  if (
    deposit.credited !== true &&
    NON_TERMINAL_PROVIDER_STATUSES.has(deposit.providerStatus)
  ) {
    return {
      resolutionBucket: DEPOSIT_RESOLUTION_BUCKETS.PAID_PROVIDER_NOT_CONFIRMED,
      recommendedAction:
        "Reverify with Flutterwave. Leave the deposit uncredited until the provider confirms success.",
    };
  }

  if (deposit.credited === true || deposit.status === "successful") {
    if (ledger === null) {
      return {
        resolutionBucket: DEPOSIT_RESOLUTION_BUCKETS.UNSAFE_TO_AUTO_CREDIT,
        recommendedAction:
          "Escalate for ledger integrity review. The deposit is credited but its ledger row is missing.",
      };
    }
    return {
      resolutionBucket: DEPOSIT_RESOLUTION_BUCKETS.HEALTHY,
      recommendedAction: "No payment action is required.",
    };
  }

  return {
    resolutionBucket: DEPOSIT_RESOLUTION_BUCKETS.USER_DID_NOT_COMPLETE,
    recommendedAction:
      "Reverify if the user reports a debit. Otherwise no wallet credit is due.",
  };
}

function toAdminDepositResponse(
  deposit,
  { profile = null, wallet = null, ledger = undefined } = {}
) {
  const classification = classifyAdminDeposit(deposit, { ledger });
  const response = {
    ...deposit,
    ...classification,
    user: {
      userId: deposit.userId,
      name: profile?.name ?? null,
      phone: profile?.phone ?? null,
      role: profile?.role ?? wallet?.role ?? null,
    },
    wallet: wallet
      ? {
          userId: wallet.userId,
          currency: wallet.currency,
          availableBalance: wallet.availableBalance,
          totalDeposited: wallet.totalDeposited,
          updatedAt: wallet.updatedAt,
        }
      : null,
  };
  if (ledger !== undefined) response.ledger = ledger;
  return response;
}

async function enrichAdminDeposit(wallets, deposit, { includeLedger = false } = {}) {
  const [profile, wallet, ledger] = await Promise.all([
    wallets.getUserProfile?.(deposit.userId) ?? null,
    wallets.getWallet?.(deposit.userId) ?? null,
    includeLedger
      ? wallets.getDepositLedgerForAdmin?.(deposit.txId) ?? null
      : Promise.resolve(undefined),
  ]);
  return toAdminDepositResponse(deposit, { profile, wallet, ledger });
}

function summarizeAdminDeposits(deposits) {
  const counts = {
    [DEPOSIT_RESOLUTION_BUCKETS.USER_DID_NOT_COMPLETE]: 0,
    [DEPOSIT_RESOLUTION_BUCKETS.PAID_PROVIDER_NOT_CONFIRMED]: 0,
    [DEPOSIT_RESOLUTION_BUCKETS.PROVIDER_CONFIRMED_NOT_CREDITED]: 0,
    [DEPOSIT_RESOLUTION_BUCKETS.UNSAFE_TO_AUTO_CREDIT]: 0,
    [DEPOSIT_RESOLUTION_BUCKETS.HEALTHY]: 0,
  };
  for (const deposit of deposits) {
    if (Object.hasOwn(counts, deposit.resolutionBucket)) {
      counts[deposit.resolutionBucket] += 1;
    }
  }
  return {
    total: deposits.length,
    checks: {
      ...counts,
      [DEPOSIT_RESOLUTION_BUCKETS.CREDITED_APP_STALE]: null,
    },
    instrumentation: {
      [DEPOSIT_RESOLUTION_BUCKETS.CREDITED_APP_STALE]: false,
    },
  };
}

function parseAdminOperationDate(value, fieldName) {
  const normalized = asOptionalString(value);
  if (normalized == null) return null;
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) {
    const error = new Error(`${fieldName} must be a valid ISO date.`);
    error.code = "wallet/invalid-admin-filter";
    throw error;
  }
  return parsed;
}

function listAdminDeposits({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const requestedLimit = Number(req.query?.limit);
      const limit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 50;
      const bucket = asOptionalString(req.query?.bucket);
      const userId = asOptionalString(req.query?.userId);
      const search = asOptionalString(req.query?.search);
      const from = parseAdminOperationDate(req.query?.from, "from");
      const to = parseAdminOperationDate(req.query?.to, "to");
      const pageOptions = {
        limit,
        cursor: asOptionalString(req.query?.cursor),
        bucket,
        userId,
        from,
        to,
      };
      let deposits;
      let pageInfo;
      if (search != null && wallets.findAdminDeposits) {
        deposits = await wallets.findAdminDeposits(search, { limit });
        pageInfo = { limit, hasMore: false, nextCursor: null };
      } else if (wallets.listAdminDepositsPage) {
        const page = await wallets.listAdminDepositsPage(pageOptions);
        deposits = page.records;
        pageInfo = page.pageInfo;
      } else {
        deposits = await wallets.listAdminDeposits({ limit });
        pageInfo = { limit, hasMore: false, nextCursor: null };
      }
      const enriched = deposits.map((deposit) => toAdminDepositResponse(deposit));
      const filtered =
        bucket == null
          ? enriched
          : enriched.filter(
              (deposit) => deposit.resolutionBucket === bucket
            );
      const globalSummary = wallets.getAdminDepositSummary
        ? await wallets.getAdminDepositSummary({ userId, from, to })
        : summarizeAdminDeposits(enriched);
      return res.status(200).json({
        deposits: filtered,
        summary: {
          ...globalSummary,
          checks: {
            ...globalSummary.checks,
            [DEPOSIT_RESOLUTION_BUCKETS.CREDITED_APP_STALE]: null,
          },
          instrumentation: {
            ...(globalSummary.instrumentation ?? {}),
            [DEPOSIT_RESOLUTION_BUCKETS.CREDITED_APP_STALE]: false,
          },
        },
        pageInfo,
      });
    } catch (error) {
      if (
        error?.code === "wallet/invalid-admin-cursor" ||
        error?.code === "wallet/invalid-admin-filter"
      ) {
        return res.status(400).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_deposits_failed",
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load deposits." });
    }
  };
}

function getAdminDeposit({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const deposit = await wallets.getDepositForAdmin?.(req.params?.id);
      if (!deposit) return res.status(404).json({ error: "Deposit not found." });
      return res.status(200).json({
        deposit: await enrichAdminDeposit(wallets, deposit, {
          includeLedger: true,
        }),
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_deposit_get_failed",
        txId: req.params?.id,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load deposit." });
    }
  };
}

function reverifyAdminDeposit({
  wallets,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
} = {}) {
  return async (req, res) => {
    const txId = req.params?.id;
    try {
      const deposit = await wallets.getDepositForAdmin?.(txId);
      if (!deposit) return res.status(404).json({ error: "Deposit not found." });
      if (
        !flutterwave?.verifyTransactionById ||
        !flutterwave?.verifyTransactionByReference
      ) {
        return res
          .status(503)
          .json({ error: "Payment provider is not configured." });
      }

      const verification = await confirmDeposit({
        wallets,
        flutterwave,
        txRef: deposit.txRef,
        transactionId:
          deposit.flutterwaveTransactionId == null
            ? null
            : String(deposit.flutterwaveTransactionId),
        logger,
      });
      const refreshed =
        (await wallets.getDepositForAdmin?.(txId)) ?? deposit;
      return res.status(200).json({
        verification: {
          status: verification.status,
          message:
            verification.reason ??
            verification.message ??
            (verification.status === "successful"
              ? "Deposit verified successfully."
              : null),
        },
        deposit: await enrichAdminDeposit(wallets, refreshed, {
          includeLedger: true,
        }),
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_deposit_reverify_failed",
        txId,
        adminId: req.auth?.uid,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to reverify deposit." });
    }
  };
}

const PAYMENT_RESOLUTION_BUCKETS = Object.freeze({
  NOT_COMPLETED: "payment_not_completed",
  OUTCOME_UNKNOWN: "payment_outcome_unknown",
  DEBIT_CREDIT_MISMATCH: "debit_credit_mismatch",
  AUDIT_MISMATCH: "payment_audit_mismatch",
  POSSIBLE_DUPLICATE: "possible_duplicate",
  HEALTHY: "healthy",
});

function timestampMillis(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value?.toMillis === "function") return value.toMillis();
  if (typeof value?._seconds === "number") return value._seconds * 1000;
  if (typeof value?.seconds === "number") return value.seconds * 1000;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

function syntheticAttemptFromPayment(payment) {
  return {
    attemptId: payment.txId,
    clientRequestId: payment.clientRequestId,
    studentId: payment.studentId,
    driverId: payment.driverId,
    amount: payment.amount,
    driverAmount: payment.driverAmount,
    commissionAmount: payment.commissionAmount,
    currency: payment.currency,
    status: "successful",
    failureCode: null,
    failureMessage: null,
    transactionId: payment.txId,
    requestCount: 1,
    idempotentRetryCount: 0,
    createdAt: payment.createdAt,
    receivedAt: payment.createdAt,
    authorizedAt: null,
    completedAt: payment.createdAt,
    failedAt: null,
    updatedAt: payment.updatedAt,
    lastReconciledAt: null,
    lastReconciledBy: null,
    lastResolutionBucket: null,
    legacy: true,
  };
}

function paymentCheckState({ attempt, payment, studentLedger, driverLedger, idempotency }) {
  const amount = Number(attempt.amount || payment?.amount || 0);
  const driverAmount = Number(
    attempt.driverAmount ?? payment?.driverAmount ?? 0
  );
  const commissionAmount = Number(
    attempt.commissionAmount ?? payment?.commissionAmount ?? 0
  );
  const studentId = attempt.studentId ?? payment?.studentId ?? null;
  const driverId = attempt.driverId ?? payment?.driverId ?? null;
  const clientRequestId =
    attempt.clientRequestId ?? payment?.clientRequestId ?? null;
  const txId = payment?.txId ?? attempt.transactionId ?? null;

  const amountMath =
    Number.isInteger(amount) &&
    amount > 0 &&
    Number.isInteger(driverAmount) &&
    driverAmount > 0 &&
    Number.isInteger(commissionAmount) &&
    commissionAmount >= 0 &&
    amount - commissionAmount === driverAmount;
  const transaction =
    payment != null &&
    payment.status === "successful" &&
    payment.source === "driver_permanent_qr" &&
    payment.studentId === studentId &&
    payment.driverId === driverId &&
    payment.clientRequestId === clientRequestId &&
    payment.amount === amount &&
    payment.driverAmount === driverAmount &&
    payment.commissionAmount === commissionAmount;
  const studentDebit =
    studentLedger != null &&
    studentLedger.userId === studentId &&
    studentLedger.transactionId === txId &&
    studentLedger.direction === "debit" &&
    studentLedger.type === "qr_payment_sent" &&
    studentLedger.amount === amount &&
    studentLedger.currency === "NGN" &&
    studentLedger.counterpartyUserId === driverId &&
    studentLedger.balanceBefore != null &&
    studentLedger.balanceAfter === studentLedger.balanceBefore - amount;
  const driverCredit =
    driverLedger != null &&
    driverLedger.userId === driverId &&
    driverLedger.transactionId === txId &&
    driverLedger.direction === "credit" &&
    driverLedger.type === "qr_payment_received" &&
    driverLedger.amount === driverAmount &&
    driverLedger.grossAmount === amount &&
    driverLedger.commissionAmount === commissionAmount &&
    driverLedger.currency === "NGN" &&
    driverLedger.counterpartyUserId === studentId &&
    driverLedger.balanceBefore != null &&
    driverLedger.balanceAfter ===
      driverLedger.balanceBefore + driverAmount;
  const idempotencyRecord =
    idempotency != null &&
    idempotency.userId === studentId &&
    idempotency.clientRequestId === clientRequestId &&
    idempotency.transactionId === txId &&
    idempotency.driverId === driverId &&
    idempotency.amount === amount &&
    idempotency.driverAmount === driverAmount &&
    idempotency.commissionAmount === commissionAmount;

  return {
    amountMath,
    transaction,
    studentDebit,
    driverCredit,
    idempotency: idempotencyRecord,
  };
}

function classifyAdminPayment({ attempt, payment, checks, possibleDuplicate = false }) {
  if (payment == null) {
    if (attempt.status === "failed") {
      return {
        resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.NOT_COMPLETED,
        recommendedAction:
          "No transfer was committed. Review the failure code; no wallet action is required.",
      };
    }
    if (["received", "authorized"].includes(attempt.status)) {
      return {
        resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.OUTCOME_UNKNOWN,
        recommendedAction:
          "Reconcile the request against its transaction and idempotency records.",
      };
    }
    return {
      resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.AUDIT_MISMATCH,
      recommendedAction:
        "The attempt has no matching payment transaction. Escalate for integrity review.",
    };
  }

  if (checks.studentDebit && !checks.driverCredit) {
    return {
      resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.DEBIT_CREDIT_MISMATCH,
      recommendedAction:
        "Critical: the student debit is recorded without a matching driver credit. Do not adjust balances automatically.",
    };
  }
  if (!Object.values(checks).every(Boolean)) {
    return {
      resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.AUDIT_MISMATCH,
      recommendedAction:
        "One or more transaction, amount, ledger, or idempotency checks failed. Escalate for integrity review.",
    };
  }
  if (possibleDuplicate) {
    return {
      resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.POSSIBLE_DUPLICATE,
      recommendedAction:
        "Review the nearby payment with the same parties and amount before taking any action.",
    };
  }
  return {
    resolutionBucket: PAYMENT_RESOLUTION_BUCKETS.HEALTHY,
    recommendedAction: "No payment action is required.",
  };
}

function isPossibleDuplicatePayment(payment, candidates) {
  if (!payment || payment.status !== "successful") return false;
  const paymentTime = timestampMillis(payment.createdAt);
  if (paymentTime == null) return false;
  return candidates.some((candidate) => {
    if (candidate.txId === payment.txId) return false;
    if (candidate.clientRequestId === payment.clientRequestId) return false;
    if (
      candidate.studentId !== payment.studentId ||
      candidate.driverId !== payment.driverId ||
      candidate.amount !== payment.amount
    ) {
      return false;
    }
    const candidateTime = timestampMillis(candidate.createdAt);
    return (
      candidateTime != null &&
      Math.abs(candidateTime - paymentTime) <= 2 * 60 * 1000
    );
  });
}

async function enrichAdminPayment(
  wallets,
  attempt,
  { payment = null, duplicateCandidates = [], includeProfiles = false } = {}
) {
  let idempotency = null;
  if (attempt.studentId && attempt.clientRequestId) {
    idempotency = await wallets.getPaymentIdempotencyForAdmin?.({
      studentId: attempt.studentId,
      clientRequestId: attempt.clientRequestId,
    });
  }
  const txId =
    payment?.txId ?? attempt.transactionId ?? idempotency?.transactionId ?? null;
  const resolvedPayment =
    payment ?? (txId ? await wallets.getQrPaymentForAdmin?.(txId) : null);
  const [studentLedger, driverLedger, studentProfile, driverProfile, studentWallet, driverWallet] =
    await Promise.all([
      txId ? wallets.getPaymentLedgerForAdmin?.(txId, "student") : null,
      txId ? wallets.getPaymentLedgerForAdmin?.(txId, "driver") : null,
      includeProfiles && attempt.studentId
        ? wallets.getUserProfile?.(attempt.studentId)
        : null,
      includeProfiles && attempt.driverId
        ? wallets.getUserProfile?.(attempt.driverId)
        : null,
      includeProfiles && attempt.studentId
        ? wallets.getWallet?.(attempt.studentId)
        : null,
      includeProfiles && attempt.driverId
        ? wallets.getWallet?.(attempt.driverId)
        : null,
    ]);
  const checks = paymentCheckState({
    attempt,
    payment: resolvedPayment,
    studentLedger,
    driverLedger,
    idempotency,
  });
  const classification = classifyAdminPayment({
    attempt,
    payment: resolvedPayment,
    checks,
    possibleDuplicate:
      attempt.adminResolutionBucket ===
        PAYMENT_RESOLUTION_BUCKETS.POSSIBLE_DUPLICATE ||
      isPossibleDuplicatePayment(resolvedPayment, duplicateCandidates),
  });
  return {
    ...attempt,
    transactionId: txId,
    ...classification,
    checks,
    transaction: resolvedPayment,
    studentLedger,
    driverLedger,
    idempotency,
    student: {
      userId: attempt.studentId,
      name: studentProfile?.name ?? resolvedPayment?.studentName ?? null,
      phone: studentProfile?.phone ?? null,
    },
    driver: {
      userId: attempt.driverId,
      name: driverProfile?.name ?? null,
      phone: driverProfile?.phone ?? null,
    },
    studentWallet: studentWallet
      ? {
          availableBalance: studentWallet.availableBalance,
          updatedAt: studentWallet.updatedAt,
        }
      : null,
    driverWallet: driverWallet
      ? {
          availableBalance: driverWallet.availableBalance,
          updatedAt: driverWallet.updatedAt,
        }
      : null,
  };
}

function summarizeAdminPayments(payments) {
  const counts = Object.values(PAYMENT_RESOLUTION_BUCKETS).reduce(
    (result, bucket) => ({ ...result, [bucket]: 0 }),
    {}
  );
  for (const payment of payments) {
    if (Object.hasOwn(counts, payment.resolutionBucket)) {
      counts[payment.resolutionBucket] += 1;
    }
  }
  return { total: payments.length, checks: counts };
}

function adminPaymentListClassification(attempt) {
  const bucket = Object.values(PAYMENT_RESOLUTION_BUCKETS).includes(
    attempt.adminResolutionBucket
  )
    ? attempt.adminResolutionBucket
    : attempt.status === "failed"
      ? PAYMENT_RESOLUTION_BUCKETS.NOT_COMPLETED
      : ["received", "authorized"].includes(attempt.status)
        ? PAYMENT_RESOLUTION_BUCKETS.OUTCOME_UNKNOWN
        : attempt.status === "successful"
          ? PAYMENT_RESOLUTION_BUCKETS.HEALTHY
          : PAYMENT_RESOLUTION_BUCKETS.AUDIT_MISMATCH;
  const actions = {
    [PAYMENT_RESOLUTION_BUCKETS.NOT_COMPLETED]:
      "No transfer was committed. Review the failure code; no wallet action is required.",
    [PAYMENT_RESOLUTION_BUCKETS.OUTCOME_UNKNOWN]:
      "Reconcile the request against its transaction and idempotency records.",
    [PAYMENT_RESOLUTION_BUCKETS.DEBIT_CREDIT_MISMATCH]:
      "Critical: the student debit is recorded without a matching driver credit. Do not adjust balances automatically.",
    [PAYMENT_RESOLUTION_BUCKETS.AUDIT_MISMATCH]:
      "One or more transaction, amount, ledger, or idempotency checks failed. Escalate for integrity review.",
    [PAYMENT_RESOLUTION_BUCKETS.POSSIBLE_DUPLICATE]:
      "Review the nearby payment with the same parties and amount before taking any action.",
    [PAYMENT_RESOLUTION_BUCKETS.HEALTHY]: "No payment action is required.",
  };
  return { resolutionBucket: bucket, recommendedAction: actions[bucket] };
}

function toAdminPaymentListResponse(attempt) {
  const classification = adminPaymentListClassification(attempt);
  const healthy = classification.resolutionBucket === PAYMENT_RESOLUTION_BUCKETS.HEALTHY;
  return {
    ...attempt,
    ...classification,
    checks: {
      amountMath: healthy,
      transaction: healthy,
      studentDebit: healthy,
      driverCredit: healthy,
      idempotency: healthy,
    },
    transaction: null,
    studentLedger: null,
    driverLedger: null,
    idempotency: null,
    student: {
      userId: attempt.studentId,
      name: null,
      phone: null,
    },
    driver: {
      userId: attempt.driverId,
      name: null,
      phone: null,
    },
    studentWallet: null,
    driverWallet: null,
  };
}

async function loadAdminPayments(
  wallets,
  {
    limit,
    cursor = null,
    bucket = null,
    studentId = null,
    driverId = null,
    from = null,
    to = null,
    search = null,
  }
) {
  let attempts;
  let pageInfo;
  let includeLegacyPayments = false;
  let lightweight = false;
  if (search != null && wallets.findAdminWalletPaymentAttempts) {
    attempts = await wallets.findAdminWalletPaymentAttempts(search, { limit });
    pageInfo = { limit, hasMore: false, nextCursor: null };
    lightweight = true;
  } else if (wallets.listAdminWalletPaymentAttemptsPage) {
    const page = await wallets.listAdminWalletPaymentAttemptsPage({
      limit,
      cursor,
      bucket,
      studentId,
      driverId,
      from,
      to,
    });
    attempts = page.records;
    pageInfo = page.pageInfo;
    lightweight = true;
  } else {
    attempts =
      (await wallets.listAdminWalletPaymentAttempts?.({ limit })) ?? [];
    pageInfo = { limit, hasMore: false, nextCursor: null };
    includeLegacyPayments = true;
  }
  if (lightweight) {
    return {
      payments: attempts.map(toAdminPaymentListResponse),
      pageInfo,
    };
  }
  const qrPayments =
    (await wallets.listAdminQrPayments?.({ limit: Math.max(limit, 100) })) ?? [];
  const linkedTransactionIds = new Set(
    attempts.map((attempt) => attempt.transactionId).filter(Boolean)
  );
  const combined = [
    ...attempts,
    ...(includeLegacyPayments
      ? qrPayments
          .filter((payment) => !linkedTransactionIds.has(payment.txId))
          .map(syntheticAttemptFromPayment)
      : []),
  ];
  const paymentById = new Map(qrPayments.map((payment) => [payment.txId, payment]));
  const enriched = await Promise.all(
    combined.map((attempt) =>
      enrichAdminPayment(wallets, attempt, {
        payment: paymentById.get(attempt.transactionId) ?? null,
        duplicateCandidates: qrPayments,
      })
    )
  );
  return {
    payments: enriched.sort(
      (left, right) =>
        (timestampMillis(right.createdAt) ?? 0) -
        (timestampMillis(left.createdAt) ?? 0)
    ),
    pageInfo,
  };
}

function listAdminPayments({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const requestedLimit = Number(req.query?.limit);
      const limit =
        Number.isInteger(requestedLimit) && requestedLimit > 0
          ? Math.min(requestedLimit, 100)
          : 50;
      const bucket = asOptionalString(req.query?.bucket);
      const studentId = asOptionalString(req.query?.studentId);
      const driverId = asOptionalString(req.query?.driverId);
      const from = parseAdminOperationDate(req.query?.from, "from");
      const to = parseAdminOperationDate(req.query?.to, "to");
      const { payments, pageInfo } = await loadAdminPayments(wallets, {
        limit,
        cursor: asOptionalString(req.query?.cursor),
        bucket,
        studentId,
        driverId,
        from,
        to,
        search: asOptionalString(req.query?.search),
      });
      const globalSummary = wallets.getAdminPaymentSummary
        ? await wallets.getAdminPaymentSummary({
            studentId,
            driverId,
            from,
            to,
          })
        : summarizeAdminPayments(payments);
      return res.status(200).json({
        payments:
          bucket == null
            ? payments
            : payments.filter(
                (payment) => payment.resolutionBucket === bucket
              ),
        summary: globalSummary,
        pageInfo,
      });
    } catch (error) {
      if (
        error?.code === "wallet/invalid-admin-cursor" ||
        error?.code === "wallet/invalid-admin-filter"
      ) {
        return res.status(400).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_payments_failed",
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load payments." });
    }
  };
}

async function loadAdminPaymentDetail(wallets, id) {
  const attempt = await wallets.getWalletPaymentAttemptForAdmin?.(id);
  let payment = null;
  let resolvedAttempt = attempt;
  if (!resolvedAttempt) {
    payment = await wallets.getQrPaymentForAdmin?.(id);
    if (!payment) return null;
    resolvedAttempt = syntheticAttemptFromPayment(payment);
  }
  const duplicateCandidates = await wallets.listAdminQrPayments?.({ limit: 100 });
  return enrichAdminPayment(wallets, resolvedAttempt, {
    payment,
    duplicateCandidates: duplicateCandidates ?? [],
    includeProfiles: true,
  });
}

function getAdminPayment({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const payment = await loadAdminPaymentDetail(wallets, req.params?.id);
      if (!payment) return res.status(404).json({ error: "Payment not found." });
      return res.status(200).json({ payment });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_payment_get_failed",
        paymentId: req.params?.id,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load payment." });
    }
  };
}

function reconcileAdminPayment({ wallets, logger } = {}) {
  return async (req, res) => {
    const paymentId = req.params?.id;
    try {
      let payment = await loadAdminPaymentDetail(wallets, paymentId);
      if (!payment) return res.status(404).json({ error: "Payment not found." });
      if (!payment.legacy) {
        await wallets.recordWalletPaymentReconciliation?.({
          attemptId: payment.attemptId,
          adminId: req.auth?.uid,
          resolutionBucket: payment.resolutionBucket,
          status:
            payment.resolutionBucket === PAYMENT_RESOLUTION_BUCKETS.HEALTHY ||
            payment.resolutionBucket ===
              PAYMENT_RESOLUTION_BUCKETS.POSSIBLE_DUPLICATE
              ? "successful"
              : payment.status,
          transactionId: payment.transactionId,
        });
        payment = await loadAdminPaymentDetail(wallets, paymentId);
      }
      logger?.info?.({
        event: "wallet_admin_payment_reconciled",
        paymentId,
        adminId: req.auth?.uid,
        resolutionBucket: payment.resolutionBucket,
      });
      return res.status(200).json({
        payment,
        reconciliation: {
          status: payment.resolutionBucket,
          message: "Payment records reconciled. No wallet balances were changed.",
        },
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_payment_reconcile_failed",
        paymentId,
        adminId: req.auth?.uid,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to reconcile payment." });
    }
  };
}

function toAdminAttemptResponse(attempt) {
  if (!attempt) return null;
  return {
    attemptId: attempt.attemptId,
    withdrawalId: attempt.withdrawalId,
    attemptNumber: attempt.attemptNumber,
    provider: attempt.provider,
    providerTransferId: attempt.providerTransferId,
    providerReference: attempt.providerReference,
    providerStatus: attempt.providerStatus,
    status: attempt.status,
    dispatchStatus: attempt.dispatchStatus,
    failureReason: attempt.failureReason,
    reviewReason: attempt.reviewReason,
    retryOfAttemptId: attempt.retryOfAttemptId,
    createdBy: attempt.createdBy,
    createdByAdminId: attempt.createdByAdminId,
    createdAt: attempt.createdAt,
    sentAt: attempt.sentAt,
    verifiedAt: attempt.verifiedAt,
    terminalAt: attempt.terminalAt,
    rawSafeProviderResponse:
      attempt.rawSafeProviderResponse == null
        ? null
        : sanitizeFlutterwaveTransferData(attempt.rawSafeProviderResponse),
  };
}

function retryEligibilityForWithdrawal() {
  return { canRetry: false, reason: "retry_disabled" };
}

function reverifyEligibilityForWithdrawal(withdrawal, activeAttempt) {
  if (!withdrawal) return { canReverify: false, reason: "withdrawal_not_found" };
  if (["failed", "reversed"].includes(withdrawal.status) && withdrawal.reversedAt != null) {
    return { canReverify: false, reason: "withdrawal_closed" };
  }
  if (!activeAttempt) return { canReverify: false, reason: "attempt_missing" };
  if (activeAttempt.providerTransferId) {
    return { canReverify: true, reason: "provider_transfer_available" };
  }
  return { canReverify: true, reason: "provider_transfer_id_required" };
}

function returnFundsEligibilityForWithdrawal(withdrawal, activeAttempt) {
  if (!withdrawal) {
    return { canReturnFunds: false, reason: "withdrawal_not_found" };
  }
  if (withdrawal.status === "successful" || withdrawal.finalizedAttemptId != null) {
    return { canReturnFunds: false, reason: "withdrawal_successful" };
  }
  if (["failed", "reversed"].includes(withdrawal.status) && withdrawal.reversedAt != null) {
    return { canReturnFunds: false, reason: "funds_already_returned" };
  }
  if (!activeAttempt) {
    return { canReturnFunds: false, reason: "active_attempt_missing" };
  }
  if (
    activeAttempt.status === "failed" &&
    activeAttempt.dispatchStatus === "failed_before_provider"
  ) {
    return { canReturnFunds: true, reason: "failed_before_provider" };
  }
  if (
    activeAttempt.status === "failed" &&
    activeAttempt.verifiedAt != null &&
    activeAttempt.providerTransferId != null
  ) {
    return { canReturnFunds: true, reason: "provider_verified_failed" };
  }
  if (activeAttempt.dispatchStatus === "dispatch_unknown") {
    return { canReturnFunds: false, reason: "provider_state_unknown" };
  }
  return { canReturnFunds: false, reason: "active_attempt_not_terminal_failed" };
}

function toAdminWithdrawalResponse(
  withdrawal,
  { activeAttempt = null, attempts = null, includeAttempts = false } = {}
) {
  const response = {
    ...withdrawal,
    activeAttempt: toAdminAttemptResponse(activeAttempt),
    retryEligibility: retryEligibilityForWithdrawal(withdrawal, activeAttempt),
    reverifyEligibility: reverifyEligibilityForWithdrawal(withdrawal, activeAttempt),
    returnFundsEligibility: returnFundsEligibilityForWithdrawal(withdrawal, activeAttempt),
  };
  if (includeAttempts) {
    response.attempts = Array.isArray(attempts)
      ? attempts.map((attempt) => toAdminAttemptResponse(attempt)).filter(Boolean)
      : [];
  }
  return response;
}

function getAdminWithdrawal({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const withdrawal = await wallets.getWithdrawalForAdmin?.(req.params?.id);
      if (!withdrawal) return res.status(404).json({ error: "Withdrawal not found." });
      const attempts = await wallets.listWithdrawalAttemptsForWithdrawal?.({
        withdrawalId: withdrawal.withdrawalId,
      });
      const activeAttempt = withdrawal.activeAttemptId
        ? attempts?.find((attempt) => attempt.attemptId === withdrawal.activeAttemptId) ??
          (await wallets.getWithdrawalAttempt?.(withdrawal.activeAttemptId))
        : null;
      return res.status(200).json({
        withdrawal: toAdminWithdrawalResponse(withdrawal, {
          activeAttempt,
          attempts,
          includeAttempts: true,
        }),
      });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_withdrawal_get_failed",
        withdrawalId: req.params?.id,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to load withdrawal." });
    }
  };
}

function markAdminWithdrawalReview({ wallets, logger } = {}) {
  return async (req, res) => {
    try {
      const withdrawal = await wallets.markWithdrawalReview({
        withdrawalId: req.params?.id,
        reason: asOptionalString(req.body?.reason) ?? "Marked for review by admin.",
        adminId: req.auth?.uid,
      });
      return res.status(200).json({ withdrawal });
    } catch (error) {
      if (error?.code === "wallet/withdrawal-not-found") {
        return res.status(404).json({ error: "Withdrawal not found." });
      }
      if (error?.code === "wallet/withdrawal-terminal") {
        return res.status(409).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_mark_review_failed",
        withdrawalId: req.params?.id,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to mark withdrawal for review." });
    }
  };
}

function reverifyAdminWithdrawal({ wallets, flutterwave, logger } = {}) {
  return async (req, res) => {
    const parsed = parseAdminWithdrawalReverifyBody(req.body ?? {});
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    if (
      !wallets?.getWithdrawalForAdmin ||
      !wallets?.getWithdrawalAttempt ||
      !wallets?.recordWithdrawalAttemptProviderStatus ||
      !wallets?.finalizeWithdrawal ||
      !flutterwave?.retrieveTransfer
    ) {
      return res.status(503).json({ error: "Withdrawal verification service is unavailable." });
    }

    try {
      const withdrawal = await wallets.getWithdrawalForAdmin(req.params?.id);
      if (!withdrawal) return res.status(404).json({ error: "Withdrawal not found." });
      if (
        ["failed", "reversed"].includes(withdrawal.status) &&
        withdrawal.reversedAt != null
      ) {
        return res.status(200).json({
          withdrawal,
          resolution: "failed",
          alreadyResolved: true,
        });
      }

      const attemptId = withdrawal.finalizedAttemptId ?? withdrawal.activeAttemptId;
      const attempt = attemptId
        ? await wallets.getWithdrawalAttempt(attemptId)
        : null;
      if (!attempt || attempt.withdrawalId !== withdrawal.withdrawalId) {
        return res.status(409).json({
          error: "Withdrawal cannot be verified because its payout attempt is missing.",
          code: "WITHDRAWAL_ATTEMPT_MISSING",
        });
      }

      if (
        attempt.providerTransferId != null &&
        parsed.providerTransferId != null &&
        attempt.providerTransferId !== parsed.providerTransferId
      ) {
        return res.status(409).json({
          error: "The supplied provider transfer ID does not match this withdrawal.",
          code: "WITHDRAWAL_PROVIDER_ID_MISMATCH",
        });
      }
      const providerTransferId =
        attempt.providerTransferId ?? parsed.providerTransferId;
      if (!providerTransferId) {
        return res.status(409).json({
          error:
            "Find the transfer by its unique reference in Flutterwave, then provide its transfer ID for verification.",
          code: "WITHDRAWAL_PROVIDER_ID_REQUIRED",
          providerReference: attempt.providerReference,
        });
      }

      const providerResponse = await flutterwave.retrieveTransfer(providerTransferId, {
        idempotencyKey: attempt.providerIdempotencyKey,
        traceId: attempt.traceId,
      });
      const verified = extractFlutterwaveTransferReference({ data: providerResponse });
      const verifiedStatus = normalizeFlutterwaveTransferStatus(verified.status);
      const verifiedProviderStatus =
        verified.status?.toString().trim().toLowerCase() === "reversed"
          ? verified.status
          : verifiedStatus;
      const verifiedTransferId = verified.transferId;
      const verifiedReference = verified.reference;
      const verifiedAmount = verified.amount;
      const verifiedCurrency = verified.currency;
      const mismatched =
        verifiedTransferId !== providerTransferId ||
        verifiedReference !== attempt.providerReference ||
        Number(verifiedAmount) !== withdrawalProviderAmount(withdrawal) ||
        verifiedCurrency !== withdrawal.currency;
      if (mismatched) {
        if (withdrawal.status !== "successful" && withdrawal.finalizedAttemptId == null) {
          await wallets.markWithdrawalReview?.({
            withdrawalId: withdrawal.withdrawalId,
            attemptId: attempt.attemptId,
            reason: "Provider transfer details did not match the withdrawal attempt.",
            adminId: req.auth?.uid,
          });
        }
        return res.status(409).json({
          error: "Provider transfer details do not match this withdrawal.",
          code: "WITHDRAWAL_PROVIDER_DETAILS_MISMATCH",
        });
      }

      await wallets.recordWithdrawalAttemptProviderStatus({
        attemptId: attempt.attemptId,
        providerTransferId: verifiedTransferId,
        providerReference: verifiedReference,
        providerStatus: verifiedProviderStatus,
        amount: verifiedAmount,
        currency: verifiedCurrency,
        providerResponse: sanitizeFlutterwaveTransferData(providerResponse),
        failureReason: verifiedStatus === "failed" ? "Flutterwave transfer failed." : null,
      });
      if (verifiedStatus === "processing") {
        return res.status(200).json({
          withdrawal,
          resolution: "pending",
          providerStatus: verified.status ?? "processing",
        });
      }

      const result = await wallets.finalizeWithdrawal({
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        flutterwaveReference: verifiedReference,
        providerTransferId: verifiedTransferId,
        providerStatus: verifiedProviderStatus,
        amount: verifiedAmount,
        currency: verifiedCurrency,
        failureReason: verifiedStatus === "failed" ? "Flutterwave transfer failed." : null,
      });
      logActiveWithdrawalMarkerMismatch({
        logger,
        result,
        driverId: withdrawal.driverId,
        withdrawalId: withdrawal.withdrawalId,
        source: "admin_reverify",
      });
      logger?.info?.({
        event: "wallet_admin_withdrawal_reverified",
        adminId: req.auth?.uid,
        withdrawalId: withdrawal.withdrawalId,
        attemptId: attempt.attemptId,
        providerTransferId: verifiedTransferId,
        resolution: result.withdrawal?.status ?? verifiedStatus,
      });
      return res.status(200).json({
        withdrawal: result.withdrawal,
        resolution: result.withdrawal?.status ?? verifiedStatus,
        alreadyResolved: result.alreadyFinalized === true,
      });
    } catch (error) {
      if (
        [
          "wallet/withdrawal-attempt-not-active",
          "wallet/withdrawal-provider-identity-mismatch",
        ].includes(error?.code)
      ) {
        return res.status(409).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_withdrawal_reverify_failed",
        withdrawalId: req.params?.id,
        adminId: req.auth?.uid,
        ...toErrorLogFields(error),
      });
      return res.status(502).json({
        error: "Unable to verify this withdrawal with Flutterwave. Funds remain reserved.",
        code: "WITHDRAWAL_PROVIDER_VERIFICATION_FAILED",
      });
    }
  };
}

function returnAdminWithdrawalFunds({ wallets, flutterwave, logger } = {}) {
  return async (req, res) => {
    if (!wallets?.getWithdrawalForAdmin || !wallets?.getWithdrawalAttempt) {
      logger?.error?.({ event: "wallet_admin_return_store_missing" });
      return res.status(503).json({ error: "Withdrawal service is unavailable." });
    }
    if (!wallets?.reverseWithdrawalPending || !wallets?.recordWithdrawalAttemptProviderStatus) {
      logger?.error?.({ event: "wallet_admin_return_resolution_store_missing" });
      return res.status(503).json({ error: "Withdrawal resolution service is unavailable." });
    }

    try {
      const withdrawal = await wallets.getWithdrawalForAdmin(req.params?.id);
      if (!withdrawal) return res.status(404).json({ error: "Withdrawal not found." });
      if (withdrawal.status === "successful" || withdrawal.finalizedAttemptId != null) {
        return res.status(409).json({ error: "Withdrawal has already been finalized." });
      }
      if (["failed", "reversed"].includes(withdrawal.status) && withdrawal.reversedAt != null) {
        return res.status(409).json({ error: "Withdrawal funds have already been returned." });
      }

      const activeAttempt = withdrawal.activeAttemptId
        ? await wallets.getWithdrawalAttempt(withdrawal.activeAttemptId)
        : null;
      if (!activeAttempt) {
        await wallets.markWithdrawalReview?.({
          withdrawalId: withdrawal.withdrawalId,
          reason: "Return funds blocked because the withdrawal has no active payout attempt.",
        });
        return res.status(409).json({
          error: "Withdrawal cannot be closed until the active payout attempt is known.",
        });
      }

      let providerStatus = activeAttempt.providerStatus;
      let providerTransferId = activeAttempt.providerTransferId;
      let providerReference = activeAttempt.providerReference;
      let providerAmount = withdrawalProviderAmount(withdrawal);
      let providerCurrency = withdrawal.currency;

      if (activeAttempt.providerTransferId) {
        if (!flutterwave?.retrieveTransfer) {
          return res.status(503).json({ error: "Withdrawal provider verifier is unavailable." });
        }
        let providerResponse;
        try {
          providerResponse = await flutterwave.retrieveTransfer(activeAttempt.providerTransferId, {
            idempotencyKey: activeAttempt.providerIdempotencyKey,
            traceId: activeAttempt.traceId,
          });
        } catch (providerError) {
          await wallets.markWithdrawalReview?.({
            withdrawalId: withdrawal.withdrawalId,
            reason: "Return funds blocked because provider transfer verification failed.",
          });
          logger?.warn?.({
            event: "wallet_admin_return_provider_verify_failed",
            withdrawalId: withdrawal.withdrawalId,
            attemptId: activeAttempt.attemptId,
            err: String(providerError),
          });
          return res.status(409).json({
            error: "Withdrawal funds cannot be returned until provider verification succeeds.",
          });
        }

        const verified = extractFlutterwaveTransferReference({ data: providerResponse });
        const verifiedStatus = normalizeFlutterwaveTransferStatus(verified.status);
        providerStatus = verifiedStatus;
        providerTransferId = verified.transferId;
        providerReference = verified.reference;
        providerAmount = verified.amount;
        providerCurrency = verified.currency;

        const mismatched =
          providerTransferId !== activeAttempt.providerTransferId ||
          Number(providerAmount) !== withdrawalProviderAmount(withdrawal) ||
          providerCurrency !== withdrawal.currency ||
          providerReference !== activeAttempt.providerReference;
        if (mismatched) {
          await wallets.markWithdrawalReview?.({
            withdrawalId: withdrawal.withdrawalId,
            attemptId: activeAttempt.attemptId,
            reason: "Return funds blocked because provider transfer details did not match.",
          });
          return res.status(409).json({
            error: "Withdrawal funds cannot be returned because provider details do not match.",
          });
        }

        await wallets.recordWithdrawalAttemptProviderStatus({
          attemptId: activeAttempt.attemptId,
          providerTransferId,
          providerReference,
          providerStatus: verifiedStatus,
          amount: providerAmount,
          currency: providerCurrency,
          providerResponse: sanitizeFlutterwaveTransferData(providerResponse),
          failureReason: verifiedStatus === "failed" ? "Flutterwave transfer failed." : null,
        });

        if (verifiedStatus === "successful") {
          await wallets.finalizeWithdrawal?.({
            withdrawalId: withdrawal.withdrawalId,
            attemptId: activeAttempt.attemptId,
            flutterwaveReference: providerReference,
            providerTransferId,
            providerStatus: verifiedStatus,
            amount: providerAmount,
            currency: providerCurrency,
          });
          return res.status(409).json({
            error: "Withdrawal was already successful at the provider.",
          });
        }
        if (verifiedStatus !== "failed") {
          await wallets.markWithdrawalReview?.({
            withdrawalId: withdrawal.withdrawalId,
            reason: "Return funds blocked because provider transfer is not terminal failed.",
          });
          return res.status(409).json({
            error: "Withdrawal funds cannot be returned while provider transfer is still pending.",
          });
        }
      } else if (
        activeAttempt.status !== "failed" ||
        activeAttempt.dispatchStatus !== "failed_before_provider"
      ) {
        await wallets.markWithdrawalReview?.({
          withdrawalId: withdrawal.withdrawalId,
          reason: "Return funds blocked because provider transfer state is unknown.",
        });
        return res.status(409).json({
          error: "Withdrawal funds cannot be returned because provider state is unknown.",
        });
      }

      const result = await wallets.reverseWithdrawalPending({
        withdrawalId: withdrawal.withdrawalId,
        attemptId: activeAttempt.attemptId,
        reason: asOptionalString(req.body?.reason) ?? "Funds returned by admin.",
        adminId: req.auth?.uid,
        providerStatus,
        providerTransferId,
        failureReason:
          asOptionalString(req.body?.failureReason) ??
          "Withdrawal failed and funds were returned to wallet.",
      });
      logActiveWithdrawalMarkerMismatch({
        logger,
        result,
        driverId: withdrawal.driverId,
        withdrawalId: withdrawal.withdrawalId,
        source: "admin_return_funds",
      });
      return res.status(200).json({
        withdrawal: result.withdrawal,
        alreadyReversed: result.alreadyReversed === true,
      });
    } catch (error) {
      if (error?.code === "wallet/withdrawal-not-found") {
        return res.status(404).json({ error: "Withdrawal not found." });
      }
      if (
        [
          "wallet/withdrawal-terminal",
          "wallet/withdrawal-attempt-not-found",
          "wallet/withdrawal-return-blocked",
          "wallet/pending-withdrawal-invalid",
        ].includes(error?.code)
      ) {
        return res.status(409).json({ error: error.message });
      }
      logger?.error?.({
        event: "wallet_admin_return_failed",
        withdrawalId: req.params?.id,
        err: String(error),
      });
      return res.status(500).json({ error: "Unable to return withdrawal funds." });
    }
  };
}

function retryAdminWithdrawal() {
  return async (_req, res) =>
    res.status(409).json({
      error:
        "Withdrawal retries are disabled. Failed withdrawals are returned to the wallet and must be submitted as a new request.",
      code: "WITHDRAWAL_RETRY_DISABLED",
    });
}

module.exports = {
  buildDepositResultDeepLink,
  createWalletPaymentReference,
  createQrPaymentPricingQuote,
  createWalletPinHash,
  createDepositReference,
  createWithdrawalReference,
  extractDirectTransferProviderFields,
  extractFlutterwaveWebhookDepositReference,
  extractFlutterwaveTransferReference,
  generateDriverQrProfile,
  createDriverBankAccount,
  deleteDriverBankAccount,
  getWithdrawal,
  getWithdrawalStatus,
  getDriverQrProfile,
  getDriverPaymentProfile,
  getDriverPaymentProfileByCode,
  getPayDriverStatus,
  getAdminWithdrawal,
  getAdminDeposit,
  getAdminPayment,
  getWallet,
  quoteWithdrawalRequest,
  getAdminWalletFinancialSummary,
  getWalletPinStatus,
  handleFlutterwaveDepositWebhook,
  handleFlutterwaveDepositRedirect,
  getWalletRedirectUrl,
  initiateDeposit,
  isFlutterwaveTransferWebhook,
  listAdminWithdrawals,
  listAdminDeposits,
  listAdminPayments,
  listBanks,
  listDriverBankAccounts,
  listWithdrawals,
  markAdminWithdrawalReview,
  normalizeFlutterwaveTransferStatus,
  parsePayDriverBody,
  parsePayDriverQuoteBody,
  parseDepositAmount,
  parseDepositVerificationBody,
  parseResolveBankAccountBody,
  parseCreateBankAccountBody,
  parseAdminSaveBankAccountBody,
  parseAdminWithdrawalReverifyBody,
  parseWithdrawalRequestBody,
  parseWalletPinBody,
  payDriver,
  quotePayDriver,
  resolveQrPaymentPricing,
  verifyQrPaymentPricingQuote,
  requestWithdrawal,
  resolveDriverBankAccount,
  saveAdminDriverBankAccount,
  returnAdminWithdrawalFunds,
  reverifyAdminWithdrawal,
  retryAdminWithdrawal,
  reverifyAdminDeposit,
  reconcileAdminPayment,
  setupWalletPin,
  verifyWalletPin,
  verifyDeposit,
};
