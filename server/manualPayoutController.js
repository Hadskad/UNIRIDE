const crypto = require("node:crypto");

const { decryptBankAccountNumber } = require("./bankAccountCrypto");
const { toErrorLogFields } = require("./errorUtils");

const DEFAULT_PAGE_SIZE = 25;
const MAX_PAGE_SIZE = 50;
const CURSOR_VERSION = 1;

function bodyObject(body) {
  return body != null && typeof body === "object" && !Array.isArray(body)
    ? body
    : null;
}

function exactKeys(body, allowed) {
  return Object.keys(body).every((key) => allowed.includes(key));
}

function requiredString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function encodeCursor(driverId) {
  if (!driverId) return null;
  return Buffer.from(
    JSON.stringify({ version: CURSOR_VERSION, driverId }),
    "utf8"
  ).toString("base64url");
}

function decodeCursor(value) {
  if (value == null || value === "") return null;
  try {
    const payload = JSON.parse(
      Buffer.from(value.toString(), "base64url").toString("utf8")
    );
    if (
      payload?.version !== CURSOR_VERSION ||
      typeof payload.driverId !== "string" ||
      !payload.driverId.trim()
    ) {
      throw new Error("invalid cursor");
    }
    return payload.driverId.trim();
  } catch (_) {
    const error = new Error("cursor is invalid.");
    error.statusCode = 400;
    throw error;
  }
}

function safeLimit(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_PAGE_SIZE;
  return Math.min(MAX_PAGE_SIZE, Math.trunc(parsed));
}

function preventSensitiveCaching(res) {
  res.set?.("Cache-Control", "private, no-store, max-age=0");
  res.set?.("Pragma", "no-cache");
}

function publicIntent(intent) {
  if (!intent) return null;
  return {
    ...intent,
    hasTransferReference: Boolean(intent.transferReference),
  };
}

function errorResponse(error) {
  if (error?.statusCode === 400) {
    return { status: 400, message: error?.message ?? "Invalid request." };
  }
  if (
    ["wallet/manual-payout-not-found", "wallet/driver-wallet-not-found"].includes(
      error?.code
    )
  ) {
    return { status: 404, message: error.message };
  }
  if (typeof error?.code === "string" && error.code.startsWith("wallet/")) {
    return { status: 409, message: error.message };
  }
  return null;
}

async function destinationForIntent({ wallets, intent }) {
  const account = await wallets.getDriverBankAccount({
    driverId: intent.driverId,
    bankAccountId: intent.bankAccountId,
    includeSecret: true,
  });
  if (!account?.encryptedAccountNumber || account.isVerified !== true) {
    const error = new Error("Verified bank account not found.");
    error.code = "wallet/bank-account-not-verified";
    throw error;
  }
  return {
    bankAccountId: account.bankAccountId,
    bankName: account.bankName,
    bankCode: account.bankCode,
    accountName: account.accountName,
    accountNumber: decryptBankAccountNumber(account.encryptedAccountNumber),
    accountNumberLast4: account.accountNumberLast4,
  };
}

function listCandidates({ driverDirectory, wallets, manualPayouts, logger } = {}) {
  return async (req, res) => {
    try {
      if (
        typeof driverDirectory?.listRegisteredDriversPage !== "function" ||
        typeof wallets?.getWallet !== "function" ||
        typeof manualPayouts?.getLock !== "function"
      ) {
        return res.status(503).json({ error: "Manual payout service is unavailable." });
      }
      const limit = safeLimit(req.query?.limit);
      const cursor = decodeCursor(req.query?.cursor);
      const page = await driverDirectory.listRegisteredDriversPage({ limit, cursor });
      const drivers = await Promise.all(
        (page.drivers ?? []).map(async (driver) => {
          const [wallet, accounts, lock, profile] = await Promise.all([
            wallets.getWallet(driver.driverId),
            wallets.listDriverBankAccounts(driver.driverId),
            manualPayouts.getLock(driver.driverId),
            wallets.getDriverPaymentProfile(driver.driverId),
          ]);
          const eligibleAccounts = (accounts ?? []).filter(
            (account) => account.isVerified === true && account.isDeleted !== true
          );
          const reasons = [];
          const availableBalance = Number(wallet?.availableBalance ?? 0);
          const pendingWithdrawalBalance = Number(
            wallet?.pendingWithdrawalBalance ?? 0
          );
          if (!wallet) reasons.push("Wallet not found");
          if (wallet && wallet.currency !== "NGN") reasons.push("Unsupported wallet currency");
          if (!Number.isSafeInteger(availableBalance) || availableBalance <= 0) {
            reasons.push("No valid available balance");
          }
          if (
            !Number.isSafeInteger(pendingWithdrawalBalance) ||
            pendingWithdrawalBalance !== 0
          ) {
            reasons.push("Withdrawal already in progress");
          }
          if (profile?.isActive !== true || profile?.canReceivePayment !== true) {
            reasons.push("Driver payouts disabled");
          }
          if (eligibleAccounts.length === 0) reasons.push("No verified bank account");
          if (lock?.active) reasons.push("Manual payout already active");
          return {
            ...driver,
            wallet: wallet
              ? {
                  currency: "NGN",
                  availableBalance: Number.isSafeInteger(availableBalance)
                    ? availableBalance
                    : 0,
                  pendingWithdrawalBalance: Number.isSafeInteger(
                    pendingWithdrawalBalance
                  )
                    ? pendingWithdrawalBalance
                    : 0,
                }
              : null,
            bankAccounts: eligibleAccounts.map((account) => ({
              bankAccountId: account.bankAccountId,
              bankName: account.bankName ?? null,
              bankCode: account.bankCode ?? null,
              accountName: account.accountName ?? null,
              accountNumberLast4: account.accountNumberLast4 ?? null,
              isDefault: account.isDefault === true,
              isVerified: account.isVerified === true,
            })),
            activeIntentId: lock?.active ? lock.intentId : null,
            eligible: reasons.length === 0,
            ineligibilityReasons: reasons,
          };
        })
      );
      logger?.info?.({
        event: "wallet_admin_manual_payout_candidates_listed",
        adminId: req.auth?.uid ?? null,
        driverCount: drivers.length,
      });
      return res.status(200).json({
        drivers,
        pageInfo: {
          hasMore: page.hasMore === true,
          nextCursor: page.hasMore ? encodeCursor(page.nextCursor) : null,
        },
      });
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return res.status(mapped.status).json({ error: mapped.message });
      logger?.error?.({
        event: "wallet_admin_manual_payout_candidates_failed",
        adminId: req.auth?.uid ?? null,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to load payout candidates." });
    }
  };
}

function startIntent({ wallets, manualPayouts, logger } = {}) {
  return async (req, res) => {
    preventSensitiveCaching(res);
    const body = bodyObject(req.body);
    if (!body || !exactKeys(body, ["driverId", "bankAccountId", "clientRequestId"])) {
      return res.status(400).json({
        error: "Only driverId, bankAccountId, and clientRequestId are accepted.",
      });
    }
    const driverId = requiredString(body.driverId);
    const bankAccountId = requiredString(body.bankAccountId);
    const clientRequestId = requiredString(body.clientRequestId);
    if (!driverId || !bankAccountId || !clientRequestId) {
      return res.status(400).json({ error: "Payout request fields are required." });
    }
    try {
      const destination = await destinationForIntent({
        wallets,
        intent: { driverId, bankAccountId },
      });
      const result = await manualPayouts.startIntent({
        intentId: `mp_${Date.now()}_${crypto.randomBytes(8).toString("hex")}`,
        adminId: req.auth?.uid,
        driverId,
        bankAccountId,
        clientRequestId,
      });
      logger?.info?.({
        event: "wallet_admin_manual_payout_started",
        adminId: req.auth?.uid ?? null,
        intentId: result.intent.intentId,
        driverId,
        amount: result.intent.amount,
        idempotent: result.idempotent,
      });
      return res.status(result.idempotent ? 200 : 201).json({
        intent: publicIntent(result.intent),
        destination,
        idempotent: result.idempotent,
      });
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return res.status(mapped.status).json({ error: mapped.message });
      logger?.error?.({
        event: "wallet_admin_manual_payout_start_failed",
        adminId: req.auth?.uid ?? null,
        driverId,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to start manual payout." });
    }
  };
}

function getIntent({ wallets, manualPayouts, logger } = {}) {
  return async (req, res) => {
    preventSensitiveCaching(res);
    try {
      const intent = await manualPayouts.getIntent(req.params?.id);
      if (!intent) return res.status(404).json({ error: "Manual payout intent not found." });
      const destination = await destinationForIntent({ wallets, intent });
      return res.status(200).json({ intent: publicIntent(intent), destination });
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return res.status(mapped.status).json({ error: mapped.message });
      logger?.error?.({
        event: "wallet_admin_manual_payout_get_failed",
        adminId: req.auth?.uid ?? null,
        intentId: req.params?.id,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to load manual payout." });
    }
  };
}

function confirmIntent({ manualPayouts, logger } = {}) {
  return async (req, res) => {
    const body = bodyObject(req.body);
    if (!body || !exactKeys(body, ["transferReference"])) {
      return res.status(400).json({ error: "Only transferReference is accepted." });
    }
    const transferReference = requiredString(body.transferReference);
    if (!transferReference) {
      return res.status(400).json({ error: "transferReference is required." });
    }
    try {
      const result = await manualPayouts.confirmIntent({
        intentId: req.params?.id,
        adminId: req.auth?.uid,
        transferReference,
      });
      logger?.info?.({
        event: result.reviewRequired
          ? "wallet_admin_manual_payout_review_required"
          : "wallet_admin_manual_payout_confirmed",
        adminId: req.auth?.uid ?? null,
        intentId: result.intent.intentId,
        driverId: result.intent.driverId,
        withdrawalId: result.withdrawal?.withdrawalId ?? null,
        amount: result.intent.amount,
        idempotent: result.idempotent,
      });
      return res.status(200).json({
        intent: publicIntent(result.intent),
        withdrawal: result.withdrawal,
        reviewRequired: result.reviewRequired,
        idempotent: result.idempotent,
        ...(result.reviewRequired
          ? { error: "Payout requires review because the captured balance is unavailable." }
          : {}),
      });
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return res.status(mapped.status).json({ error: mapped.message });
      logger?.error?.({
        event: "wallet_admin_manual_payout_confirm_failed",
        adminId: req.auth?.uid ?? null,
        intentId: req.params?.id,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to confirm manual payout." });
    }
  };
}

function cancelIntent({ manualPayouts, logger } = {}) {
  return async (req, res) => {
    const body = bodyObject(req.body);
    if (!body || !exactKeys(body, ["noTransferMade", "reason"])) {
      return res.status(400).json({ error: "Only noTransferMade and reason are accepted." });
    }
    if (body.noTransferMade !== true) {
      return res.status(400).json({
        error: "Confirm that no transfer was made before cancelling the payout.",
      });
    }
    const reason = requiredString(body.reason);
    if (!reason) return res.status(400).json({ error: "reason is required." });
    try {
      const result = await manualPayouts.cancelIntent({
        intentId: req.params?.id,
        adminId: req.auth?.uid,
        reason,
      });
      logger?.info?.({
        event: "wallet_admin_manual_payout_cancelled",
        adminId: req.auth?.uid ?? null,
        intentId: result.intent.intentId,
        driverId: result.intent.driverId,
        idempotent: result.idempotent,
      });
      return res.status(200).json({
        intent: publicIntent(result.intent),
        idempotent: result.idempotent,
      });
    } catch (error) {
      const mapped = errorResponse(error);
      if (mapped) return res.status(mapped.status).json({ error: mapped.message });
      logger?.error?.({
        event: "wallet_admin_manual_payout_cancel_failed",
        adminId: req.auth?.uid ?? null,
        intentId: req.params?.id,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to cancel manual payout." });
    }
  };
}

module.exports = {
  cancelIntent,
  confirmIntent,
  decodeCursor,
  encodeCursor,
  getIntent,
  listCandidates,
  publicIntent,
  startIntent,
};
