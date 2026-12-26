const { MAX_WHOLE_NAIRA, normalizeTransferMoney } = require("./money");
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
  applyFundingVerificationResult,
} = require("./services/fundingReconciler");
const {
  accountNumberLast4,
  decryptBankAccountNumber,
  encryptBankAccountNumber,
} = require("./bankAccountCrypto");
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
const {
  MIN_QR_PAYMENT_NGN,
  MAX_QR_PAYMENT_NGN,
  buildQrPaymentPricing,
} = require("./qrPaymentPricing");

const DEFAULT_MIN_DEPOSIT_NGN = 110;

const DEFAULT_MAX_DEPOSIT_NGN = 20000;
const DEFAULT_WALLET_DEPOSIT_DEEP_LINK = "uniride://deposit-result";
const WALLET_PIN_ALGORITHM = "scrypt_v1";
const WALLET_PIN_KEY_LENGTH = 32;
const WALLET_PIN_MAX_FAILED_ATTEMPTS = 5;
const WALLET_PIN_LOCK_DURATION_MS = 15 * 60 * 1000;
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

function paymentLoadTestPhase(requestId) {
  const normalized = typeof requestId === "string" ? requestId.trim() : "";
  const clean = /^lt-[a-z0-9]{1,20}-(smoke|warmup|hot_\d+|distributed_\d+|steady)-\d+$/.exec(
    normalized
  );
  if (clean) return clean[1];
  const fault = /^lt_[a-z0-9]{1,20}_fault_(lost_response|timeout|restart)_\d+(?:_(?:status|arm|state))?$/.exec(
    normalized
  );
  return fault ? `fault_${fault[1]}` : null;
}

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
  if (!Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA || amount <= 0) {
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

function isWithdrawalCanaryDriverAllowed(driverId) {
  const raw = process.env.WITHDRAWAL_CANARY_DRIVER_IDS_JSON?.toString().trim();
  if (!raw) return true;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 20) {
      return false;
    }
    const ids = new Set(
      parsed.map((value) => value?.toString().trim()).filter(Boolean)
    );
    if (
      ids.size !== parsed.length ||
      [...ids].some((value) => !/^[A-Za-z0-9:_-]{1,128}$/.test(value))
    ) {
      return false;
    }
    return ids.has(driverId);
  } catch (_) {
    return false;
  }
}

function areAsyncWithdrawalsEnabled() {
  return process.env.WITHDRAWAL_ASYNC_DISPATCH_ENABLED?.toString().trim().toLowerCase() === "true";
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
  if (keys.some((key) => !["amount", "receiptEmail"].includes(key)) || !keys.includes("amount")) {
    return { ok: false, error: "Only amount and receiptEmail are accepted." };
  }

  const amount = payload.amount;
  if (typeof amount !== "number" || !Number.isSafeInteger(amount)) {
    return { ok: false, error: "Deposit amount must be a whole number." };
  }

  const receiptEmail = asOptionalString(payload.receiptEmail);
  if (
    payload.receiptEmail != null &&
    (receiptEmail == null ||
      receiptEmail.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(receiptEmail))
  ) {
    return { ok: false, error: "Enter a valid receipt email." };
  }

  return { ok: true, amount, receiptEmail };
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

  const allowed = ["driverId", "paymentCode", "amount", "clientRequestId", "pin"];
  const required = ["amount", "clientRequestId", "pin"];
  const keys = Object.keys(payload);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !allowed.includes(key))
  ) {
    return {
      ok: false,
      error:
        "Exactly one of driverId or paymentCode, plus amount, clientRequestId, and pin, is required.",
    };
  }

  const hasDriverId = Object.hasOwn(payload, "driverId");
  const hasPaymentCode = Object.hasOwn(payload, "paymentCode");
  if (hasDriverId === hasPaymentCode) {
    return {
      ok: false,
      error: "Exactly one of driverId or paymentCode is required.",
    };
  }

  const driverId = payload.driverId?.toString().trim();
  const paymentCode = payload.paymentCode?.toString().trim().toLowerCase();
  const clientRequestId = payload.clientRequestId?.toString().trim();
  const pin = payload.pin?.toString().trim();
  const amount = Number(payload.amount);

  if (hasDriverId && !driverId) {
    return { ok: false, error: "driverId is required." };
  }
  if (hasPaymentCode && !/^[a-z0-9]{5}$/.test(paymentCode ?? "")) {
    return {
      ok: false,
      error: "paymentCode must be exactly 5 letters or digits.",
    };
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
  if (!Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA) {
    return { ok: false, error: "Payment amount must be a whole number." };
  }
  if (amount < MIN_QR_PAYMENT_NGN) {
    return { ok: false, error: `Minimum QR payment is ${MIN_QR_PAYMENT_NGN} NGN.` };
  }
  if (amount > MAX_QR_PAYMENT_NGN) {
    return { ok: false, error: `Maximum QR payment is ${MAX_QR_PAYMENT_NGN} NGN.` };
  }

  return {
    ok: true,
    driverId: driverId ?? null,
    paymentCode: paymentCode ?? null,
    clientRequestId,
    pin,
    amount,
  };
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
    if (!Number.isFinite(amount) || !Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA || amount <= 0) {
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
  if (!Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA) {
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
  if (!Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA) {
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

function isKnownDepositReference(txRef) {
  const reference = asOptionalString(txRef);
  return (
    reference?.startsWith("UNIRIDE_DEP_") === true ||
    reference?.startsWith("DGF-") === true
  );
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

  const normalizedMoney = normalizeTransferMoney(amountRaw, data.amountNormalization);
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
    amount: normalizedMoney.amount,
    amountNormalization: normalizedMoney.normalization,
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
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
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

function walletPinFailureStateToClear(security) {
  const pinFailedAttempts = Math.max(
    0,
    Number(security?.pinFailedAttempts ?? 0)
  );
  const pinLockedUntil = security?.pinLockedUntil ?? null;
  const pinLastFailedAt = security?.pinLastFailedAt ?? null;
  if (
    pinFailedAttempts === 0 &&
    pinLockedUntil == null &&
    pinLastFailedAt == null
  ) {
    return null;
  }
  return { pinFailedAttempts, pinLockedUntil, pinLastFailedAt };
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
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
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
    case "WALLET_INTEGRITY_HOLD":
      return [409, error.code, "This wallet is under review. Please try again later."];
    case "WALLET_SPENDING_PAUSED":
      return [503, error.code, "Wallet payments are temporarily paused."];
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
    case "wallet/account-deletion-pending":
      return [409, "ACCOUNT_DELETION_PENDING", "Account deletion is in progress."];
    default:
      return [500, "PAY_DRIVER_FAILED", "Unable to pay driver."];
  }
}

function qrPaymentFailureNeedsReview(statusCode, code) {
  // A planned operational pause is terminal and safe to retry later. It must
  // not be mixed with genuinely ambiguous server-side payment outcomes.
  return statusCode >= 500 && code !== "WALLET_SPENDING_PAUSED";
}

function payDriver({
  wallets,
  logger,
  now = Date.now,
  randomToken = createRandomToken,
} = {}) {
  return async (req, res) => {
    const paymentRequestStartedAtMs = now();
    const loadTestPhase = paymentLoadTestPhase(req.requestId);
    const loadTestRequestId = loadTestPhase == null ? null : req.requestId;
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const parsed = parsePayDriverBody(req.body);
    if (!parsed.ok) {
      return res.status(400).json({ error: parsed.error });
    }

    if (
      !wallets?.getWalletSecurity ||
      !wallets?.getUserProfile ||
      !wallets?.recordWalletPinFailure ||
      !wallets?.markWalletPaymentAttemptFailed ||
      !wallets?.payDriverWithWallet ||
      (parsed.paymentCode != null && !wallets?.resolveDriverIdByPaymentCode)
    ) {
      logger?.error?.({
        event: "wallet_pay_driver_store_missing",
        userId,
      });
      return res.status(503).json({ error: "Wallet payment service is unavailable." });
    }

    let pricing = null;
    let studentDisplayName = null;
    let paymentSecurity = null;
    let pinAuthorized = false;
    let resolvedDriverId = parsed.driverId;
    const storeTransactionDiagnostics = {};
    const markAttemptFailed = async ({ code, message, reviewRequired = false }) => {
      // PIN failures belong to wallet-security auditing. A payment operation is
      // only created after authorization, and is written once with its terminal
      // outcome instead of progressing through received/authorized states.
      if (!pinAuthorized || pricing == null || resolvedDriverId == null) return;
      try {
        await wallets.markWalletPaymentAttemptFailed({
          studentId: userId,
          driverId: resolvedDriverId,
          amount: parsed.amount,
          clientRequestId: parsed.clientRequestId,
          ...pricing,
          authorizationCredentialUpdatedAt:
            paymentSecurity?.walletPinUpdatedAt ?? null,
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
      pricing = buildQrPaymentPricing({ amount: parsed.amount });
      const recipientResolutionPromise = parsed.paymentCode == null
        ? Promise.resolve({ driverId: parsed.driverId, error: null })
        : wallets
            .resolveDriverIdByPaymentCode(parsed.paymentCode)
            .then((driverId) => ({ driverId, error: null }))
            .catch((error) => ({ driverId: null, error }));
      const [security, studentProfile, recipientResolution] = await Promise.all([
        wallets.getWalletSecurity(userId),
        wallets.getUserProfile(userId),
        recipientResolutionPromise,
      ]);
      studentDisplayName = studentProfile?.name ?? null;
      paymentSecurity = security;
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
      pinAuthorized = true;

      if (recipientResolution.error != null) {
        throw recipientResolution.error;
      }
      resolvedDriverId = recipientResolution.driverId;
      if (resolvedDriverId == null) {
        const error = new Error("Driver payment profile not found.");
        error.code = "wallet/driver-not-found";
        throw error;
      }

      const txId = createWalletPaymentReference({
        userId,
        nowMs,
        randomToken: randomToken(),
      });
      const result = await wallets.payDriverWithWallet({
        txId,
        studentId: userId,
        driverId: resolvedDriverId,
        amount: parsed.amount,
        clientRequestId: parsed.clientRequestId,
        studentDisplayName,
        authorizationCredentialUpdatedAt:
          security.walletPinUpdatedAt ?? null,
        pinFailureStateToClear: walletPinFailureStateToClear(security),
        transactionDiagnosticsSink: storeTransactionDiagnostics,
      });
      const paymentCompletedAtMs = now();
      const totalDurationMs = Math.max(
        0,
        paymentCompletedAtMs - paymentRequestStartedAtMs
      );

      logger?.info?.({
        event: result.idempotent ? "wallet_pay_driver_idempotent" : "wallet_pay_driver_success",
        requestId: loadTestRequestId,
        loadTestPhase,
        userId,
        driverId: resolvedDriverId,
        txId: result.txId,
        amount: result.amount,
        walletDebitAmount: result.walletDebitAmount ?? pricing.walletDebitAmount,
        serviceChargeAmount:
          result.serviceChargeAmount ?? pricing.serviceChargeAmount,
        pricingPolicyVersion:
          result.pricingPolicyVersion ?? pricing.pricingPolicyVersion,
        paymentOperationSchemaVersion:
          result.paymentOperationSchemaVersion ?? null,
        transactionAttemptCount:
          result.transactionDiagnostics?.attemptCount ?? null,
        transactionDurationMs:
          result.transactionDiagnostics?.durationMs ?? null,
        preTransactionDurationMs: Math.max(
          0,
          totalDurationMs -
            Number(result.transactionDiagnostics?.durationMs ?? 0)
        ),
        totalDurationMs,
      });

      return res.status(200).json({
        success: true,
        idempotent: result.idempotent === true,
        txId: result.txId,
        driverId: result.driverId,
        driverDisplayName: result.driverDisplayName,
        amount: result.amount,
        driverAmount: result.driverAmount,
        commissionAmount: result.commissionAmount,
        serviceChargeAmount:
          result.serviceChargeAmount ?? pricing.serviceChargeAmount,
        walletDebitAmount: result.walletDebitAmount ?? pricing.walletDebitAmount,
        totalPlatformFeeAmount:
          result.totalPlatformFeeAmount ?? pricing.totalPlatformFeeAmount,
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
        reviewRequired: qrPaymentFailureNeedsReview(statusCode, code),
      });
      logger?.error?.({
        event: "wallet_pay_driver_failed",
        requestId: loadTestRequestId,
        loadTestPhase,
        userId,
        driverId: resolvedDriverId,
        code,
        storeErrorCode: error?.code ?? null,
        transactionAttemptCount:
          storeTransactionDiagnostics.attemptCount ?? null,
        transactionDurationMs:
          storeTransactionDiagnostics.durationMs ?? null,
        totalDurationMs: Math.max(0, now() - paymentRequestStartedAtMs),
        err: String(error),
      });
      return res.status(statusCode).json({ error: message, code });
    }
  };
}

function getPayDriverStatus({ wallets, logger, close = false } = {}) {
  return async (req, res) => {
    const userId = req.auth?.uid;
    if (!userId) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const method = close ? "closePayDriverPayment" : "getPayDriverPaymentStatus";
    if (!wallets?.[method]) {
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

    if (close && (parsed.amount == null ||
      parsed.amount < MIN_QR_PAYMENT_NGN || parsed.amount > MAX_QR_PAYMENT_NGN)) {
      return res.status(400).json({ error: "Payment amount is outside the allowed range." });
    }

    try {
      const result = await wallets[method]({
        studentId: userId,
        clientRequestId: parsed.clientRequestId,
        driverId: parsed.driverId,
        amount: parsed.amount,
      });
      res.set?.("Cache-Control", "private, no-store, max-age=0");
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
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
      logger?.error?.({ event: "wallet_bank_create_failed", driverId, err: String(error) });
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
      if (error?.code === "wallet/active-withdrawal-exists") {
        return res.status(409).json({ error: error.message });
      }
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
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
    case "WALLET_INTEGRITY_HOLD":
      return [409, error.code, "This wallet is under review. Please try again later."];
    case "WALLET_SPENDING_PAUSED":
      return [503, error.code, "Wallet payouts are temporarily paused."];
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
    case "wallet/account-deletion-pending":
      return [409, "ACCOUNT_DELETION_PENDING", "Account deletion is in progress."];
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
    if (!isWithdrawalCanaryDriverAllowed(driverId)) {
      logger?.warn?.({ event: "wallet_withdrawal_canary_restricted", driverId });
      return res.status(503).json({
        error: "Withdrawals are temporarily unavailable.",
        code: "WITHDRAWAL_CANARY_RESTRICTED",
      });
    }
    const asyncDispatchEnabled = areAsyncWithdrawalsEnabled();
    if (
      !wallets?.getWalletSecurity ||
      !wallets?.recordWalletPinFailure ||
      !wallets?.resetWalletPinFailures ||
      !wallets?.lockWithdrawalRequest ||
      !wallets?.getWithdrawalStatusForDriver ||
      (asyncDispatchEnabled && !wallets?.getWithdrawalDispatcherReadiness) ||
      (!asyncDispatchEnabled &&
        (!wallets?.markWithdrawalDispatchStarted ||
          !wallets?.setWithdrawalTransferDispatch ||
          !wallets?.markWithdrawalAttemptDispatchFailed ||
          !wallets?.reverseWithdrawalPending))
    ) {
      logger?.error?.({ event: "wallet_withdrawal_store_missing", driverId });
      return res.status(503).json({ error: "Withdrawal service is unavailable." });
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

      const existing = await wallets.getWithdrawalStatusForDriver({
        driverId,
        clientRequestId: parsed.clientRequestId,
      });
      if (existing.withdrawal) {
        if (
          existing.withdrawal.bankAccountId !== parsed.bankAccountId ||
          Number(existing.withdrawal.amount) !== parsed.amount
        ) {
          const error = new Error("Withdrawal request conflicts with a previous request.");
          error.code = "wallet/withdrawal-idempotency-conflict";
          throw error;
        }
        return res.status(200).json({
          success: true,
          idempotent: true,
          withdrawal: existing.withdrawal,
          message: "Withdrawal processing. Most bank transfers complete shortly.",
        });
      }

      if (asyncDispatchEnabled && flutterwave?.providerTransport !== "fly_gateway_v1") {
        logger?.error?.({ event: "wallet_withdrawal_async_provider_missing", driverId });
        return res.status(503).json({
          error: "Withdrawal provider is unavailable.",
          code: "WITHDRAWAL_PROVIDER_UNAVAILABLE",
        });
      }
      if (flutterwave?.canDispatchTransfer && !flutterwave.canDispatchTransfer()) {
        return res.status(503).json({
          error: "Withdrawals are temporarily unavailable.",
          code: "WITHDRAWAL_PROVIDER_UNAVAILABLE",
        });
      }
      if (!asyncDispatchEnabled && !flutterwave?.createDirectBankTransfer) {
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
      if (asyncDispatchEnabled) {
        const readiness = await wallets.getWithdrawalDispatcherReadiness({ nowMs });
        if (!readiness.ready) {
          logger?.warn?.({
            event: "wallet_withdrawal_dispatcher_unavailable",
            driverId,
            reason: readiness.reason,
          });
          return res.status(503).json({
            error: "Withdrawals are temporarily unavailable.",
            code: "WITHDRAWAL_DISPATCHER_UNAVAILABLE",
          });
        }
      }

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

      if (asyncDispatchEnabled) {
        return res.status(202).json({
          success: true,
          idempotent: false,
          dispatchState: "queued",
          withdrawal: result.withdrawal,
          message: "Withdrawal queued. Most bank transfers complete shortly.",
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

    const authenticationEmail =
      req.user?.email?.toString().trim() || req.auth?.email?.toString().trim() || null;
    const isInternalPhoneAlias =
      authenticationEmail != null &&
      /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i.test(authenticationEmail);
    const authenticationEmailIsValid =
      authenticationEmail != null &&
      authenticationEmail.length <= 254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(authenticationEmail);
    const customerEmail = authenticationEmailIsValid
      ? (isInternalPhoneAlias ? parsed.receiptEmail ?? authenticationEmail : authenticationEmail)
      : parsed.receiptEmail;
    if (!customerEmail) {
      return res.status(400).json({
        error: "A valid customer email is required to start a Flutterwave checkout.",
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
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: "Account deletion is in progress.",
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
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
          ...((result.grossAmountKobo ?? result.deposit?.grossAmountKobo) == null ? {} : {
            creditedAmount: result.creditedAmount ?? result.deposit?.creditedAmount,
            grossAmountKobo: result.grossAmountKobo ?? result.deposit?.grossAmountKobo,
            digiCampFeeKobo: result.digiCampFeeKobo ?? result.deposit?.digiCampFeeKobo,
            netDepositKobo: result.netDepositKobo ?? result.deposit?.netDepositKobo,
            remainderBeforeKobo: result.remainderBeforeKobo ?? result.deposit?.remainderBeforeKobo,
            remainderAfterKobo: result.remainderAfterKobo ?? result.deposit?.remainderAfterKobo,
          }),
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
  funding,
  permanentFunding,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
  verifyWebhookSignature = verifyFlutterwaveWebhookSignature,
} = {}) {
  return async (req, res) => {
    const webhookReceivedAtMs = Date.now();
    try {
      if (!verifyWebhookSignature(req)) {
        logger?.warn?.({
          event: "flutterwave_webhook_rejected",
          reason: "invalid_signature",
        });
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
      if (!transfer.reference && !transfer.transferId) {
        return res.status(200).json({
          success: true,
          ignored: true,
          reason: "missing_reference",
        });
      }
      if (
        !wallets?.findWithdrawalAttemptByReference ||
        !wallets?.findWithdrawalAttemptByTransferId ||
        !wallets?.recordWithdrawalWebhookEvent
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
        let attempt = transfer.reference
          ? await wallets.findWithdrawalAttemptByReference(transfer.reference)
          : null;
        if (!attempt && transfer.transferId) {
          attempt = await wallets.findWithdrawalAttemptByTransferId(transfer.transferId);
        }
        const providerEventId =
          req.body?.id ??
          req.body?.event_id ??
          req.body?.webhook_id ??
          null;
        const eventId = `flw_${crypto
          .createHash("sha256")
          .update(
            providerEventId == null
              ? req.rawBody ?? JSON.stringify(req.body ?? {})
              : providerEventId.toString(),
            "utf8"
          )
          .digest("hex")}`;
        const webhookResult = await wallets.recordWithdrawalWebhookEvent({
          eventId,
          withdrawalId: attempt?.withdrawalId ?? null,
          attemptId: attempt?.attemptId ?? null,
          driverId: attempt?.driverId ?? null,
          dispatchPayloadFingerprint: attempt?.dispatchPayloadFingerprint ?? null,
          providerTransferId: transfer.transferId,
          providerReference: transfer.reference,
          providerStatus: transfer.status,
        });
        if (webhookResult?.contradiction) {
          logger?.error?.({
            event: "wallet_withdrawal_webhook_identity_contradiction",
            withdrawalId: attempt?.withdrawalId ?? null,
            attemptId: attempt?.attemptId ?? null,
            reference: transfer.reference,
            transferId: transfer.transferId,
          });
          return res.status(200).json({
            success: true,
            queued: false,
            reason: "provider_identity_contradiction",
          });
        }
        if (!attempt) {
          logger?.warn?.({
            event: "wallet_withdrawal_webhook_ignored",
            reference: transfer.reference,
            transferId: transfer.transferId,
            reason: "attempt_not_found",
          });
          return res.status(200).json({
            success: true,
            queued: false,
            reason: "attempt_not_found",
          });
        }
        return res.status(200).json({
          success: true,
          queued: true,
          status: "verification_queued",
        });
      } catch (error) {
        logger?.error?.({
          event: "wallet_withdrawal_webhook_failed",
          reference: transfer.reference,
          transferId: transfer.transferId,
          err: String(error),
        });
        return res.status(503).json({ error: "Unable to persist withdrawal webhook." });
      }
    }

    const v4ChargeId =
      typeof req.body?.data?.id === "string" ? req.body.data.id.trim() : "";
    const v4EventType = `${req.body?.type ?? req.body?.event ?? ""}`
      .trim()
      .toLowerCase();
    if (
      permanentFunding?.recordWebhookEvent &&
      v4EventType === "charge.completed" &&
      /^chg_[A-Za-z0-9_-]+$/.test(v4ChargeId)
    ) {
      logger?.info?.({
        event: "permanent_funding_webhook_received",
        providerChargeId: v4ChargeId,
        discoverySource: "webhook_delivery",
      });
      try {
        const receipt = await permanentFunding.recordWebhookEvent({ body: req.body });
        logger?.info?.({
          event: "permanent_funding_webhook_persisted",
          eventId: receipt.eventId,
          chargeId: receipt.chargeId,
          providerChargeId: receipt.chargeId,
          discoverySource: "webhook_delivery",
          persistenceDurationMs: Math.max(0, Date.now() - webhookReceivedAtMs),
        });
        return res.status(200).json({
          success: true,
          queued: true,
          eventId: receipt.eventId,
          status: "verification_queued",
        });
      } catch (error) {
        logger?.error?.({
          event: "permanent_funding_webhook_persist_failed",
          chargeId: v4ChargeId,
          providerChargeId: v4ChargeId,
          discoverySource: "webhook_delivery",
          persistenceDurationMs: Math.max(0, Date.now() - webhookReceivedAtMs),
          err: String(error),
        });
        return res.status(503).json({ error: "Unable to persist payment webhook." });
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

    if (txRef && !isKnownDepositReference(txRef)) {
      logger?.info?.({
        event: "wallet_deposit_webhook_ignored",
        txRef,
        transactionId,
        reason: "unrecognized_reference",
      });
      return res.status(200).json({
        success: true,
        ignored: true,
        reason: "unrecognized_reference",
      });
    }

    if (funding?.recordWebhookEvent) {
      try {
        const receipt = await funding.recordWebhookEvent({
          rawBody: req.rawBody,
          body: req.body,
          txRef,
          transactionId,
        });
        logger?.info?.({
          event: "wallet_deposit_webhook_persisted",
          eventId: receipt.eventId,
          txRef,
          transactionId,
        });
        return res.status(200).json({
          success: true,
          queued: true,
          eventId: receipt.eventId,
          status: "verification_queued",
        });
      } catch (error) {
        logger?.error?.({
          event: "wallet_deposit_webhook_persist_failed",
          txRef,
          transactionId,
          err: String(error),
        });
        return res.status(503).json({ error: "Unable to persist payment webhook." });
      }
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

  if (
    deposit.status === "review_required" ||
    deposit.fundingStatus === "REVIEW_REQUIRED"
  ) {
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

function adminFundingReview(intent) {
  if (!intent) return null;
  return {
    intentId: intent.intentId,
    status: intent.status,
    initiationState: intent.initiationState,
    failureCode: intent.failureCode ?? null,
    reviewCode: intent.reviewCode ?? null,
    reviewStage: intent.reviewStage ?? null,
    diagnostic: intent.failureReason ?? intent.reviewReason ?? null,
    reviewOpenedAt: intent.reviewOpenedAt ?? null,
    userAcknowledgedAt: intent.userAcknowledgedAt ?? null,
    userAcknowledgementAction: intent.userAcknowledgementAction ?? null,
    reviewResolvedAt: intent.reviewResolvedAt ?? null,
    reviewResolution: intent.reviewResolution ?? null,
    reviewResolvedBy: intent.reviewResolvedBy ?? null,
    reviewResolutionNote: intent.reviewResolutionNote ?? null,
  };
}

function getAdminDeposit({ wallets, funding, logger } = {}) {
  return async (req, res) => {
    try {
      const deposit = await wallets.getDepositForAdmin?.(req.params?.id);
      if (!deposit) return res.status(404).json({ error: "Deposit not found." });
      const fundingIntent =
        deposit.fundingIntentId && funding?.getIntentForUser
          ? await funding.getIntentForUser({
              intentId: deposit.fundingIntentId,
              userId: deposit.userId,
            })
          : null;
      return res.status(200).json({
        deposit: await enrichAdminDeposit(wallets, deposit, {
          includeLedger: true,
        }),
        fundingReview: adminFundingReview(fundingIntent),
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
  funding,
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
      if (deposit.fundingIntentId && funding?.getIntentForUser) {
        const fundingIntent = await funding.getIntentForUser({
          intentId: deposit.fundingIntentId,
          userId: deposit.userId,
        });
        await applyFundingVerificationResult({
          funding,
          intent: fundingIntent,
          result: verification,
          currentNow: Date.now(),
        });
      }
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

function classifyAdminPayment({ attempt, payment, checks }) {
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
  if (
    attempt.adminResolutionBucket ===
    PAYMENT_RESOLUTION_BUCKETS.POSSIBLE_DUPLICATE
  ) {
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

async function enrichAdminPayment(
  wallets,
  attempt,
  { payment = null, includeProfiles = false } = {}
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
  return enrichAdminPayment(wallets, resolvedAttempt, {
    payment,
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
    reviewCode: attempt.reviewCode,
    reviewSource: attempt.reviewSource,
    reviewEvidence: attempt.reviewEvidence,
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
        reviewCode: "ADMIN_REVIEW_REQUESTED",
        reviewSource: "admin",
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
      if (
        !verifiedTransferId ||
        !verifiedReference ||
        verifiedAmount == null ||
        !Number.isFinite(Number(verifiedAmount)) ||
        !verifiedCurrency
      ) {
        return res.status(502).json({
          error: "Flutterwave returned incomplete transfer details. Funds remain reserved.",
          code: "WITHDRAWAL_PROVIDER_RESPONSE_INCOMPLETE",
        });
      }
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
            reviewCode: "PROVIDER_IDENTITY_MISMATCH",
            reviewSource: "admin_reverify",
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
        amountNormalization: verified.amountNormalization,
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
        amountNormalization: verified.amountNormalization,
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
          reviewCode: "JOB_RECORD_IDENTITY_MISMATCH",
          reviewSource: "admin_return",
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

        if (
          !providerTransferId ||
          !providerReference ||
          providerAmount == null ||
          !Number.isFinite(Number(providerAmount)) ||
          !providerCurrency
        ) {
          return res.status(502).json({
            error: "Provider verification returned incomplete details. Funds remain reserved.",
            code: "WITHDRAWAL_PROVIDER_RESPONSE_INCOMPLETE",
          });
        }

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
            reviewCode: "PROVIDER_IDENTITY_MISMATCH",
            reviewSource: "admin_return",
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
          amountNormalization: verified.amountNormalization,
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
          amountNormalization: verified.amountNormalization,
            currency: providerCurrency,
          });
          return res.status(409).json({
            error: "Withdrawal was already successful at the provider.",
          });
        }
        if (verifiedStatus !== "failed") {
          return res.status(409).json({
            error: "Withdrawal funds cannot be returned while provider transfer is still pending.",
          });
        }
      } else if (
        activeAttempt.status !== "failed" ||
        activeAttempt.dispatchStatus !== "failed_before_provider"
      ) {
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

function getAdminWithdrawalHealth({ wallets, logger, now = Date.now } = {}) {
  return async (_req, res) => {
    res.set?.("Cache-Control", "private, no-store, max-age=0");
    if (!wallets?.getWithdrawalOperationalHealth) {
      return res.status(503).json({ error: "Withdrawal health service is unavailable." });
    }
    try {
      const health = await wallets.getWithdrawalOperationalHealth({ nowMs: now() });
      return res.status(200).json({ health });
    } catch (error) {
      logger?.error?.({
        event: "wallet_admin_withdrawal_health_failed",
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to load withdrawal health." });
    }
  };
}

module.exports = {
  buildDepositResultDeepLink,
  createWalletPaymentReference,
  createWalletPinHash,
  createDepositReference,
  createWithdrawalReference,
  extractDirectTransferProviderFields,
  extractFlutterwaveWebhookDepositReference,
  isKnownDepositReference,
  extractFlutterwaveTransferReference,
  generateDriverQrProfile,
  createDriverBankAccount,
  deleteDriverBankAccount,
  getWithdrawal,
  getWithdrawalStatus,
  getDriverQrProfile,
  getDriverPaymentProfile,
  getPayDriverStatus,
  getAdminWithdrawal,
  getAdminWithdrawalHealth,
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
  parseDepositAmount,
  parseDepositVerificationBody,
  parseResolveBankAccountBody,
  parseCreateBankAccountBody,
  parseAdminSaveBankAccountBody,
  parseAdminWithdrawalReverifyBody,
  parseWithdrawalRequestBody,
  parseWalletPinBody,
  payDriver,
  requestWithdrawal,
  resolveDriverBankAccount,
  returnAdminWithdrawalFunds,
  reverifyAdminWithdrawal,
  retryAdminWithdrawal,
  reverifyAdminDeposit,
  reconcileAdminPayment,
  setupWalletPin,
  verifyWalletPin,
  verifyDeposit,
};
