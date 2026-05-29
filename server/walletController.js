const crypto = require("crypto");

const {
  DepositConfirmationError,
  confirmDeposit: confirmWalletDeposit,
} = require("./walletDepositConfirmation");
const {
  verifyFlutterwaveWebhookSignature,
} = require("./flutterwaveWebhook");
const { calculateDepositCommission } = require("./walletStore");

const DEFAULT_MIN_DEPOSIT_NGN = 100;
const DEFAULT_MAX_DEPOSIT_NGN = 20000;
const DEFAULT_WALLET_DEPOSIT_DEEP_LINK = "uniride://deposit-result";
const ALLOWED_DEPOSIT_ROLES = new Set(["student", "rider"]);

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

function sanitizeTxRefSegment(value) {
  return value.toString().replace(/[^A-Za-z0-9_-]/g, "_");
}

function createRandomToken() {
  return crypto.randomBytes(8).toString("hex");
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
    qrPayload: profile.qrPayload,
    displayName: profile.displayName,
    vehicleLabel: profile.vehicleLabel ?? null,
    plateNumberLast4: profile.plateNumberLast4 ?? null,
    photoUrl: profile.photoUrl ?? null,
    isActive: profile.isActive === true,
    canReceivePayment: profile.canReceivePayment === true,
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
        paymentOptions: "card, banktransfer, ussd",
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

    if (!flutterwave?.verifyTransactionById || !flutterwave?.verifyTransactionByReference) {
      logger?.error?.({
        event: "wallet_deposit_webhook_provider_missing",
      });
      return res.status(503).json({ error: "Payment provider is not configured." });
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

module.exports = {
  buildDepositResultDeepLink,
  createDepositReference,
  extractFlutterwaveWebhookDepositReference,
  generateDriverQrProfile,
  getDriverQrProfile,
  getWallet,
  handleFlutterwaveDepositWebhook,
  handleFlutterwaveDepositRedirect,
  getWalletRedirectUrl,
  initiateDeposit,
  parseDepositAmount,
  parseDepositVerificationBody,
  verifyDeposit,
};
