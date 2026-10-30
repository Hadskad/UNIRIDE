const crypto = require("node:crypto");

const { publicIntent } = require("./fundingStore");
const { toErrorLogFields } = require("./errorUtils");

const DEFAULT_MIN_DEPOSIT_NGN = 110;
const DEFAULT_MAX_DEPOSIT_NGN = 20_000;
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const INTERNAL_ALIAS_PATTERN = /^driver-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function asString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function readInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function fundingEnabled(env = process.env) {
  return `${env.DIRECT_BANK_TRANSFER_ENABLED ?? "false"}`.trim().toLowerCase() === "true";
}

function parseInitiationBody(body, env = process.env) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!payload) return { ok: false, error: "Request body must be a JSON object." };
  const allowed = ["amount", "currency", "method", "clientRequestId"];
  const keys = Object.keys(payload);
  if (keys.length !== allowed.length || keys.some((key) => !allowed.includes(key))) {
    return {
      ok: false,
      error: "Only amount, currency, method, and clientRequestId are accepted.",
    };
  }
  const amount = Number(payload.amount);
  const currency = asString(payload.currency)?.toUpperCase();
  const method = asString(payload.method)?.toLowerCase();
  const clientRequestId = asString(payload.clientRequestId);
  const min = readInteger(env.MIN_DEPOSIT_NGN, DEFAULT_MIN_DEPOSIT_NGN);
  const max = Math.max(readInteger(env.MAX_DEPOSIT_NGN, DEFAULT_MAX_DEPOSIT_NGN), min);
  if (!Number.isInteger(amount)) return { ok: false, error: "Amount must be whole NGN." };
  if (amount < min || amount > max) {
    return { ok: false, error: `Amount must be between ${min} and ${max} NGN.` };
  }
  if (currency !== "NGN") return { ok: false, error: "Only NGN funding is supported." };
  if (method !== "bank_transfer") {
    return { ok: false, error: "Only bank_transfer funding is supported." };
  }
  if (!CLIENT_REQUEST_ID_PATTERN.test(clientRequestId ?? "")) {
    return {
      ok: false,
      error:
        "clientRequestId must be 8 to 128 letters, numbers, underscores, or hyphens.",
    };
  }
  return { ok: true, amount, currency, method, clientRequestId };
}

function createFundingReference({ now = Date.now, randomBytes = crypto.randomBytes } = {}) {
  const suffix = randomBytes(12).toString("hex");
  const stamp = Math.max(0, Number(now())).toString(36);
  return {
    txRef: `DGF-${stamp}-${suffix}`,
    depositId: `deposit_${stamp}_${suffix}`,
  };
}

function parseProviderExpiry(value, { ambiguousOffsetMinutes } = {}) {
  const raw = asString(value);
  if (!raw) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const match = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/
  );
  const offset = Number(ambiguousOffsetMinutes);
  if (!match || !Number.isInteger(offset) || offset < -840 || offset > 840) return null;
  const [, year, month, day, hour, minute, second] = match;
  const utcMs =
    Date.UTC(+year, +month - 1, +day, +hour, +minute, +second) - offset * 60_000;
  const parsed = new Date(utcMs);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function normalizeBankTransferCharge(
  response,
  env = process.env,
  { now = Date.now } = {}
) {
  if (asString(response?.status)?.toLowerCase() !== "success") {
    return { ok: false, reason: asString(response?.message) ?? "Charge was not initiated." };
  }
  const authorization = response?.meta?.authorization;
  const bankName = asString(authorization?.transfer_bank);
  const accountNumber = asString(authorization?.transfer_account);
  const payableAmount = Number(authorization?.transfer_amount);
  const expiresAt = parseProviderExpiry(authorization?.account_expiration, {
    ambiguousOffsetMinutes: env.FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES,
  });
  const currentNow = typeof now === "function" ? now() : Date.now();
  const instructionProblems = [];
  if (!bankName) instructionProblems.push("transfer_bank is missing");
  if (!/^\d{10,20}$/.test(accountNumber ?? "")) {
    instructionProblems.push("transfer_account is missing or invalid");
  }
  if (!Number.isInteger(payableAmount) || payableAmount <= 0) {
    instructionProblems.push(
      "transfer_amount is missing or is not a positive whole NGN amount"
    );
  }
  if (!expiresAt) {
    instructionProblems.push(
      "account_expiration is missing, invalid, or has no configured timezone offset"
    );
  } else if (expiresAt.getTime() <= currentNow) {
    instructionProblems.push("account_expiration has already passed");
  }
  if (instructionProblems.length > 0) {
    return {
      ok: false,
      reason: `Flutterwave transfer instructions cannot be used: ${instructionProblems.join(
        "; "
      )}.`,
    };
  }
  return {
    ok: true,
    payableAmount,
    expiresAt,
    paymentInstructions: {
      bankName,
      accountNumber,
      note: asString(authorization?.transfer_note),
    },
  };
}

function responseForIntent(res, intent, statusCode = 200) {
  return res.status(statusCode).json({
    intent: publicIntent(intent),
    serverTime: new Date().toISOString(),
  });
}

function initiateFunding({ funding, wallets, flutterwave, logger, env = process.env } = {}) {
  return async (req, res) => {
    if (!fundingEnabled(env)) {
      return res.status(503).json({
        error: "Bank-transfer funding is temporarily unavailable.",
        code: "FUNDING_METHOD_UNAVAILABLE",
      });
    }
    if (!funding || !wallets || !flutterwave?.createBankTransferCharge) {
      return res.status(503).json({
        error: "Bank-transfer funding is not configured.",
        code: "FUNDING_SERVICE_UNAVAILABLE",
      });
    }
    const parsed = parseInitiationBody(req.body, env);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const userId = req.auth?.uid;
    if (!userId) return res.status(401).json({ error: "Authentication required." });
    const email = asString(req.user?.email);
    if (!email || !EMAIL_PATTERN.test(email) || INTERNAL_ALIAS_PATTERN.test(email)) {
      return res.status(409).json({
        error: "A real Firebase account email is required for bank-transfer funding.",
        code: "FUNDING_EMAIL_REQUIRED",
      });
    }

    const reference = createFundingReference();
    const leaseOwner = `api_${crypto.randomUUID()}`;
    let reservation;
    try {
      reservation = await funding.createOrLoadIntent({
        userId,
        role: "student",
        ...parsed,
        ...reference,
        leaseOwner,
      });
    } catch (error) {
      if (error?.code === "funding/idempotency-conflict") {
        return res.status(409).json({ error: error.message, code: "IDEMPOTENCY_CONFLICT" });
      }
      if (error?.code === "wallet/account-deletion-pending") {
        return res.status(409).json({
          error: error.message,
          code: "ACCOUNT_DELETION_PENDING",
        });
      }
      logger?.error?.({
        event: "funding_intent_reservation_failed",
        userId,
        clientRequestId: parsed.clientRequestId,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to reserve funding request." });
    }

    if (!reservation.ownsCreationLease) {
      return responseForIntent(
        res,
        reservation.intent,
        reservation.intent.status === "INITIATING" ? 202 : 200
      );
    }

    try {
      const profile = await wallets.getUserProfile?.(userId);
      const providerResponse = await flutterwave.createBankTransferCharge({
        txRef: reservation.intent.txRef,
        amountNaira: parsed.amount,
        customerEmail: email,
        customerName: profile?.name ?? req.user?.name ?? null,
        customerPhone: profile?.phone ?? req.user?.phone_number ?? null,
        meta: {
          purpose: "wallet_funding",
          fundingIntentId: reservation.intent.intentId,
          walletTransactionId: reservation.intent.depositId,
        },
      });
      const normalized = normalizeBankTransferCharge(providerResponse, env);
      if (!normalized.ok) {
        await funding.updateIntentState({
          intentId: reservation.intent.intentId,
          status: "REVIEW_REQUIRED",
          initiationState: "PROVIDER_RESPONSE_INVALID",
          reviewReason: normalized.reason,
        });
        const current = await funding.getIntentForUser({
          intentId: reservation.intent.intentId,
          userId,
        });
        return responseForIntent(res, current, 202);
      }
      await funding.completeInstructions({
        intentId: reservation.intent.intentId,
        ...normalized,
      });
      const current = await funding.getIntentForUser({
        intentId: reservation.intent.intentId,
        userId,
      });
      logger?.info?.({
        event: "funding_bank_transfer_instructions_created",
        userId,
        intentId: current.intentId,
        depositId: current.depositId,
        txRef: current.txRef,
        requestedAmount: current.requestedAmount,
        payableAmount: current.payableAmount,
      });
      return responseForIntent(res, current, 201);
    } catch (error) {
      const providerRejected = Number(error?.statusCode) >= 400 && Number(error?.statusCode) < 500;
      if (providerRejected) {
        await funding.updateIntentState({
          intentId: reservation.intent.intentId,
          status: "FAILED",
          initiationState: "PROVIDER_REJECTED",
          failureReason: "Flutterwave rejected the bank-transfer request.",
        });
      } else {
        await funding.markInitiationUnknown({
          intentId: reservation.intent.intentId,
          reason: "The provider initiation result could not be confirmed.",
        });
      }
      logger?.error?.({
        event: "funding_bank_transfer_initiation_failed",
        userId,
        intentId: reservation.intent.intentId,
        txRef: reservation.intent.txRef,
        outcome: providerRejected ? "rejected" : "unknown",
        ...toErrorLogFields(error),
      });
      const current = await funding.getIntentForUser({
        intentId: reservation.intent.intentId,
        userId,
      });
      return responseForIntent(res, current, providerRejected ? 422 : 202);
    }
  };
}

function getFundingIntent({ funding, logger } = {}) {
  return async (req, res) => {
    try {
      const intent = await funding.getIntentForUser({
        intentId: req.params?.intentId,
        userId: req.auth?.uid,
      });
      if (!intent) return res.status(404).json({ error: "Funding intent not found." });
      return responseForIntent(res, intent);
    } catch (error) {
      logger?.error?.({ event: "funding_intent_get_failed", ...toErrorLogFields(error) });
      return res.status(500).json({ error: "Unable to load funding status." });
    }
  };
}

function listFundingIntents({ funding, logger } = {}) {
  return async (req, res) => {
    if (req.query?.scope !== "unresolved") {
      return res.status(400).json({ error: "Only scope=unresolved is supported." });
    }
    try {
      const intents = await funding.listUnresolvedIntentsForUser({
        userId: req.auth?.uid,
        limit: Number(req.query?.limit ?? 10),
      });
      return res.status(200).json({
        intents: intents.map(publicIntent),
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      logger?.error?.({ event: "funding_intents_list_failed", ...toErrorLogFields(error) });
      return res.status(500).json({ error: "Unable to load funding requests." });
    }
  };
}

function checkFundingIntent({ funding, logger } = {}) {
  return async (req, res) => {
    try {
      const result = await funding.requestVerification({
        intentId: req.params?.intentId,
        userId: req.auth?.uid,
      });
      if (!result) return res.status(404).json({ error: "Funding intent not found." });
      return res.status(result.scheduled ? 202 : 200).json({
        intent: publicIntent(result.intent),
        verificationScheduled: result.scheduled,
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      logger?.error?.({ event: "funding_intent_check_failed", ...toErrorLogFields(error) });
      return res.status(500).json({ error: "Unable to schedule a funding status check." });
    }
  };
}

module.exports = {
  checkFundingIntent,
  createFundingReference,
  fundingEnabled,
  getFundingIntent,
  initiateFunding,
  listFundingIntents,
  normalizeBankTransferCharge,
  parseInitiationBody,
  parseProviderExpiry,
};
