const crypto = require("crypto");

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

      return res.status(201).json({
        success: true,
        txRef: deposit.txRef,
        paymentLink: checkout.paymentLink,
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

module.exports = {
  buildDepositResultDeepLink,
  createDepositReference,
  getWallet,
  handleFlutterwaveDepositRedirect,
  getWalletRedirectUrl,
  initiateDeposit,
  parseDepositAmount,
};
