const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");

const {
  publicIntent,
  FAILURE_CODES,
} = require("./fundingStore");
const { confirmDeposit: confirmWalletDeposit } = require("./walletDepositConfirmation");
const { applyFundingVerificationResult } = require("./services/fundingReconciler");
const {
  isProviderTransactionNotFoundError,
} = require("./services/walletDepositReconciler");
const { toErrorLogFields } = require("./errorUtils");

const DEFAULT_MIN_DEPOSIT_NGN = 110;
const DEFAULT_MAX_DEPOSIT_NGN = 20_000;
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const INTERNAL_ALIAS_PATTERN = /^(?:driver|student)-v\d+-[a-z0-9_-]+@.+\.firebaseapp\.com$/i;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MANUAL_VERIFICATION_TIMEOUT_MS = 8_000;
const MANUAL_VERIFICATION_THROTTLE_MS = 5_000;
const MANUAL_VERIFICATION_RETRY_MS = 5_000;
// Flutterwave documents `bank_transfer_options.expires` in seconds and uses
// 3600 in its NGN bank-transfer example. This is deliberately server-owned so
// clients cannot request longer-lived payment instructions.
const BANK_TRANSFER_EXPIRY_SECONDS = 3_600;

function asString(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length === 0 ? null : normalized;
}

function boundedDiagnostic(value, fallback, maxLength = 500) {
  return (asString(value) ?? fallback).slice(0, maxLength);
}

function readInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function readMonotonicMilliseconds(clock) {
  try {
    const value = Number(clock());
    return Number.isFinite(value) ? value : null;
  } catch (_) {
    // Observability must never change a financial operation's outcome.
    return null;
  }
}

function elapsedMilliseconds(startedAt, endedAt) {
  if (!Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return null;
  return Math.max(0, Number((endedAt - startedAt).toFixed(3)));
}

function fundingEnabled(env = process.env) {
  return `${env.DIRECT_BANK_TRANSFER_ENABLED ?? "false"}`.trim().toLowerCase() === "true";
}

function parseInitiationBody(body, env = process.env) {
  const payload = body && typeof body === "object" && !Array.isArray(body) ? body : null;
  if (!payload) return { ok: false, error: "Request body must be a JSON object." };
  const required = ["amount", "currency", "method", "clientRequestId"];
  const allowed = [...required, "contactEmail"];
  const keys = Object.keys(payload);
  if (
    required.some((key) => !keys.includes(key)) ||
    keys.some((key) => !allowed.includes(key))
  ) {
    return {
      ok: false,
      error:
        "Only amount, currency, method, clientRequestId, and optional contactEmail are accepted.",
    };
  }
  const amount = Number(payload.amount);
  const currency = asString(payload.currency)?.toUpperCase();
  const method = asString(payload.method)?.toLowerCase();
  const clientRequestId = asString(payload.clientRequestId);
  const contactEmailSupplied = Object.hasOwn(payload, "contactEmail");
  const contactEmail = asString(payload.contactEmail);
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
  if (
    contactEmailSupplied &&
    (contactEmail == null ||
      contactEmail.length > 254 ||
      !EMAIL_PATTERN.test(contactEmail))
  ) {
    return { ok: false, error: "Enter a valid contact email address." };
  }
  return { ok: true, amount, currency, method, clientRequestId, contactEmail };
}

function createFundingReference({ now = Date.now, randomBytes = crypto.randomBytes } = {}) {
  const suffix = randomBytes(12).toString("hex");
  const stamp = Math.max(0, Number(now())).toString(36);
  return {
    txRef: `DGF-${stamp}-${suffix}`,
    depositId: `deposit_${stamp}_${suffix}`,
  };
}

function parseProviderWallClock({
  year,
  month,
  day,
  hour,
  minute,
  second,
  offsetMinutes,
}) {
  const parts = [year, month, day, hour, minute, second, offsetMinutes].map(Number);
  const [numericYear, numericMonth, numericDay, numericHour, numericMinute,
    numericSecond, numericOffset] = parts;
  if (
    parts.some((part) => !Number.isInteger(part)) ||
    numericYear < 1000 ||
    numericYear > 9999 ||
    numericMonth < 1 ||
    numericMonth > 12 ||
    numericDay < 1 ||
    numericDay > 31 ||
    numericHour < 0 ||
    numericHour > 23 ||
    numericMinute < 0 ||
    numericMinute > 59 ||
    numericSecond < 0 ||
    numericSecond > 59 ||
    numericOffset < -840 ||
    numericOffset > 840
  ) {
    return null;
  }

  const wallClockMs = Date.UTC(
    numericYear,
    numericMonth - 1,
    numericDay,
    numericHour,
    numericMinute,
    numericSecond
  );
  const wallClock = new Date(wallClockMs);
  if (
    wallClock.getUTCFullYear() !== numericYear ||
    wallClock.getUTCMonth() !== numericMonth - 1 ||
    wallClock.getUTCDate() !== numericDay ||
    wallClock.getUTCHours() !== numericHour ||
    wallClock.getUTCMinutes() !== numericMinute ||
    wallClock.getUTCSeconds() !== numericSecond
  ) {
    return null;
  }

  const parsed = new Date(wallClockMs - numericOffset * 60_000);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseProviderExpiry(value, { ambiguousOffsetMinutes } = {}) {
  const raw = asString(value);
  if (!raw) return null;
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(raw)) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const offset = Number(ambiguousOffsetMinutes);
  if (!Number.isInteger(offset) || offset < -840 || offset > 840) return null;

  const twentyFourHourMatch = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/
  );
  if (twentyFourHourMatch) {
    const [, year, month, day, hour, minute, second] = twentyFourHourMatch;
    return parseProviderWallClock({
      year,
      month,
      day,
      hour,
      minute,
      second,
      offsetMinutes: offset,
    });
  }

  const twelveHourMatch = raw.match(
    /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2}):(\d{2})\s+(AM|PM)$/i
  );
  if (!twelveHourMatch) return null;
  const [, year, month, day, hour, minute, second, meridiem] = twelveHourMatch;
  const twelveHour = Number(hour);
  if (!Number.isInteger(twelveHour) || twelveHour < 1 || twelveHour > 12) return null;
  const twentyFourHour =
    (twelveHour % 12) + (meridiem.toUpperCase() === "PM" ? 12 : 0);
  return parseProviderWallClock({
    year,
    month,
    day,
    hour: twentyFourHour,
    minute,
    second,
    offsetMinutes: offset,
  });
}

function diagnosticValueType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function classifyProviderExpiration(value) {
  if (value == null) return "missing";
  if (typeof value !== "string") return "non_string";
  const normalized = value.trim();
  if (!normalized) return "empty";
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(normalized)) {
    return Number.isNaN(new Date(normalized).getTime())
      ? "explicit_timezone_invalid"
      : "explicit_timezone";
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(normalized)) {
    return "whole_seconds_without_timezone";
  }
  if (
    /^\d{4}-\d{2}-\d{2}[ T]\d{1,2}:\d{2}:\d{2}\s+(AM|PM)$/i.test(
      normalized
    )
  ) {
    return "twelve_hour_without_timezone";
  }
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}\.\d+$/.test(normalized)) {
    return "fractional_seconds_without_timezone";
  }
  return "unrecognized";
}

function redactedFormatPattern(value, maxLength = 64) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().slice(0, Math.max(1, maxLength));
  return [...normalized]
    .map((character) => {
      if (/\d/.test(character)) return "#";
      if (/[A-Za-z]/.test(character)) return "A";
      if (/\s/.test(character)) return " ";
      if (/[-/:.,+]/.test(character)) return character;
      return "?";
    })
    .join("");
}

function describeBankTransferInstructionShape(response, env = process.env) {
  const authorization = response?.meta?.authorization;
  const accountNumber =
    typeof authorization?.transfer_account === "string"
      ? authorization.transfer_account.trim()
      : null;
  const transferAmount = Number(authorization?.transfer_amount);
  const expirationValue = authorization?.account_expiration;
  const configuredOffsetRaw = env.FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES;
  const configuredOffsetText =
    configuredOffsetRaw == null ? "" : String(configuredOffsetRaw).trim();
  const configuredOffset = Number(configuredOffsetText);
  const configuredOffsetValid =
    configuredOffsetText.length > 0 &&
    Number.isInteger(configuredOffset) &&
    configuredOffset >= -840 &&
    configuredOffset <= 840;
  const parsedExpiration = parseProviderExpiry(expirationValue, {
    ambiguousOffsetMinutes: configuredOffsetRaw,
  });

  return {
    responseStatusType: diagnosticValueType(response?.status),
    responseStatusRecognized:
      asString(response?.status)?.toLowerCase() === "success",
    authorizationPresent:
      authorization != null &&
      typeof authorization === "object" &&
      !Array.isArray(authorization),
    bankNameType: diagnosticValueType(authorization?.transfer_bank),
    bankNamePresent: asString(authorization?.transfer_bank) != null,
    accountNumberType: diagnosticValueType(authorization?.transfer_account),
    accountNumberDigitCount: accountNumber?.match(/\d/g)?.length ?? 0,
    accountNumberFormatValid: /^\d{10,20}$/.test(accountNumber ?? ""),
    transferAmountType: diagnosticValueType(authorization?.transfer_amount),
    transferAmountFinite: Number.isFinite(transferAmount),
    transferAmountWhole: Number.isInteger(transferAmount),
    transferAmountPositive: Number.isFinite(transferAmount) && transferAmount > 0,
    expirationType: diagnosticValueType(expirationValue),
    expirationPresent:
      typeof expirationValue === "string" && expirationValue.trim().length > 0,
    expirationLength:
      typeof expirationValue === "string" ? expirationValue.trim().length : 0,
    expirationFormat: classifyProviderExpiration(expirationValue),
    expirationPattern: redactedFormatPattern(expirationValue),
    expirationParseable: parsedExpiration != null,
    configuredOffsetPresent: configuredOffsetText.length > 0,
    configuredOffsetValid,
    configuredOffsetMinutes: configuredOffsetValid ? configuredOffset : null,
  };
}

function normalizeBankTransferCharge(
  response,
  env = process.env,
  { now = Date.now, requestedExpiresAt = null } = {}
) {
  const responseStatus = asString(response?.status)?.toLowerCase();
  if (responseStatus !== "success") {
    return {
      ok: false,
      kind: ["error", "failed", "failure"].includes(responseStatus)
        ? "rejected"
        : "invalid",
      reason: boundedDiagnostic(
        response?.message,
        "Charge was not initiated."
      ),
    };
  }
  const authorization = response?.meta?.authorization;
  const bankName = asString(authorization?.transfer_bank);
  const accountNumber = asString(authorization?.transfer_account);
  const payableAmount = Number(authorization?.transfer_amount);
  const providerExpirationValue = authorization?.account_expiration;
  const providerExpirationFormat = classifyProviderExpiration(
    providerExpirationValue
  );
  const providerExpiresAt = parseProviderExpiry(providerExpirationValue, {
    ambiguousOffsetMinutes: env.FLW_ACCOUNT_EXPIRATION_OFFSET_MINUTES,
  });
  const currentNow = typeof now === "function" ? now() : Date.now();
  const requestedExpiry =
    requestedExpiresAt instanceof Date &&
    Number.isFinite(requestedExpiresAt.getTime()) &&
    requestedExpiresAt.getTime() > currentNow
      ? requestedExpiresAt
      : null;
  const providerExpiryHasExplicitTimezone =
    providerExpirationFormat === "explicit_timezone";
  let expiresAt = providerExpiresAt;
  let expirationSource = "provider";
  let expirationWarning = null;

  if (requestedExpiry) {
    // Flutterwave currently returns timezone-less account_expiration values in
    // some environments. Because the charge explicitly requested a lifetime,
    // the request-start deadline is the reliable, conservative boundary. An
    // unambiguous earlier provider deadline still wins to avoid displaying
    // instructions beyond a provider-declared expiry.
    if (providerExpiryHasExplicitTimezone && providerExpiresAt) {
      expiresAt =
        providerExpiresAt.getTime() < requestedExpiry.getTime()
          ? providerExpiresAt
          : requestedExpiry;
      expirationSource =
        expiresAt === providerExpiresAt
          ? "provider_explicit_earlier"
          : "requested_lifetime";
    } else {
      expiresAt = requestedExpiry;
      expirationSource = "requested_lifetime";
      if (!providerExpiresAt) {
        expirationWarning = "PROVIDER_EXPIRATION_UNUSABLE";
      } else if (providerExpiresAt.getTime() <= currentNow) {
        expirationWarning = "PROVIDER_EXPIRATION_AMBIGUOUS_PAST";
      }
    }
  }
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
      kind: "invalid",
      reason: `Flutterwave transfer instructions cannot be used: ${instructionProblems.join(
        "; "
      )}.`,
    };
  }
  return {
    ok: true,
    payableAmount,
    expiresAt,
    expirationSource,
    expirationWarning,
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

async function getRepairedIntent({ funding, intentId, userId }) {
  if (typeof funding?.repairCreditedIntent === "function") {
    return funding.repairCreditedIntent({ intentId, userId });
  }
  return funding.getIntentForUser({ intentId, userId });
}

function initiateFunding({
  funding,
  wallets,
  flutterwave,
  logger,
  env = process.env,
  now = Date.now,
  monotonicNow = () => performance.now(),
} = {}) {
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
    const authenticationEmail = asString(req.user?.email);
    const authenticationEmailIsValid =
      authenticationEmail != null &&
      authenticationEmail.length <= 254 &&
      EMAIL_PATTERN.test(authenticationEmail);
    const authenticationEmailIsAlias =
      authenticationEmailIsValid && INTERNAL_ALIAS_PATTERN.test(authenticationEmail);
    const customerEmail = authenticationEmailIsValid
      ? (authenticationEmailIsAlias
          ? parsed.contactEmail ?? authenticationEmail
          : authenticationEmail)
      : parsed.contactEmail;
    if (!customerEmail) {
      return res.status(409).json({
        error: "A valid customer email is required for bank-transfer funding.",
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
        amount: parsed.amount,
        currency: parsed.currency,
        method: parsed.method,
        clientRequestId: parsed.clientRequestId,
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

    let flutterwaveChargeDurationMs = null;
    try {
      const profile = await wallets.getUserProfile?.(userId);
      // Start the countdown before the provider call. This makes our deadline
      // conservative even when the provider or network adds latency.
      const providerRequestStartedAt = Number(now());
      const requestedExpiresAt = new Date(
        providerRequestStartedAt + BANK_TRANSFER_EXPIRY_SECONDS * 1_000
      );
      const providerTimingStartedAt = readMonotonicMilliseconds(monotonicNow);
      let providerResponse;
      try {
        providerResponse = await flutterwave.createBankTransferCharge({
          txRef: reservation.intent.txRef,
          amountNaira: parsed.amount,
          expiresSeconds: BANK_TRANSFER_EXPIRY_SECONDS,
          customerEmail,
          customerName: profile?.name ?? req.user?.name ?? null,
          customerPhone: profile?.phone ?? req.user?.phone_number ?? null,
          meta: {
            purpose: "wallet_funding",
            fundingIntentId: reservation.intent.intentId,
            walletTransactionId: reservation.intent.depositId,
          },
        });
      } finally {
        flutterwaveChargeDurationMs = elapsedMilliseconds(
          providerTimingStartedAt,
          readMonotonicMilliseconds(monotonicNow)
        );
      }
      logger?.info?.({
        event: "funding_flutterwave_charge_request_completed",
        requestId: req.requestId ?? null,
        userId,
        intentId: reservation.intent.intentId,
        txRef: reservation.intent.txRef,
        providerStatus: asString(providerResponse?.status)?.toLowerCase() ?? "unknown",
        durationMs: flutterwaveChargeDurationMs,
      });
      const normalized = normalizeBankTransferCharge(providerResponse, env, {
        now,
        requestedExpiresAt,
      });
      if (!normalized.ok) {
        if (normalized.kind === "rejected") {
          await funding.updateIntentState({
            intentId: reservation.intent.intentId,
            status: "FAILED",
            initiationState: "PROVIDER_REJECTED",
            failureReason: normalized.reason,
          });
          const current = await funding.getIntentForUser({
            intentId: reservation.intent.intentId,
            userId,
          });
          return responseForIntent(res, current, 422);
        }
        await funding.updateIntentState({
          intentId: reservation.intent.intentId,
          status: "FAILED",
          initiationState: "PROVIDER_RESPONSE_INVALID",
          failureCode: FAILURE_CODES.PROVIDER_INSTRUCTIONS_INVALID,
          failureReason: normalized.reason,
          nextVerificationAt: null,
        });
        logger?.error?.({
          event: "funding_provider_instructions_invalid",
          userId,
          intentId: reservation.intent.intentId,
          txRef: reservation.intent.txRef,
          failureCode: FAILURE_CODES.PROVIDER_INSTRUCTIONS_INVALID,
          diagnostic: normalized.reason,
          providerResponseShape: describeBankTransferInstructionShape(
            providerResponse,
            env
          ),
        });
        const current = await funding.getIntentForUser({
          intentId: reservation.intent.intentId,
          userId,
        });
        return responseForIntent(res, current, 502);
      }
      if (normalized.expirationWarning) {
        logger?.warn?.({
          event: "funding_provider_expiration_inconsistent",
          userId,
          intentId: reservation.intent.intentId,
          txRef: reservation.intent.txRef,
          warningCode: normalized.expirationWarning,
          expirationSource: normalized.expirationSource,
          requestedExpirySeconds: BANK_TRANSFER_EXPIRY_SECONDS,
          providerResponseShape: describeBankTransferInstructionShape(
            providerResponse,
            env
          ),
        });
      }
      await funding.completeInstructions({
        intentId: reservation.intent.intentId,
        payableAmount: normalized.payableAmount,
        paymentInstructions: normalized.paymentInstructions,
        expiresAt: normalized.expiresAt,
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
        expirationSource: normalized.expirationSource,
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
        requestId: req.requestId ?? null,
        userId,
        intentId: reservation.intent.intentId,
        txRef: reservation.intent.txRef,
        outcome: providerRejected ? "rejected" : "unknown",
        flutterwaveChargeDurationMs,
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
      const intent = await getRepairedIntent({
        funding,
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

function getFundingRecovery({ funding, logger } = {}) {
  return async (req, res) => {
    try {
      const recovery = await funding.getRecoveryForUser({
        userId: req.auth?.uid,
      });
      return res.status(200).json({
        activeIntent: publicIntent(recovery.activeIntent),
        attentionIntent: publicIntent(recovery.attentionIntent),
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      logger?.error?.({ event: "funding_recovery_get_failed", ...toErrorLogFields(error) });
      return res.status(500).json({ error: "Unable to recover funding requests." });
    }
  };
}

function acknowledgeFundingIntent({ funding, logger } = {}) {
  return async (req, res) => {
    const keys = Object.keys(req.body ?? {});
    if (keys.length !== 1 || keys[0] !== "action") {
      return res.status(400).json({ error: "Only action is accepted." });
    }
    if (!["START_ANOTHER", "OTHER_PAYMENT_METHOD"].includes(req.body?.action)) {
      return res.status(400).json({
        error: "Unsupported funding acknowledgement action.",
        code: "INVALID_ACTION",
      });
    }
    try {
      const intent = await funding.acknowledgeIntent({
        intentId: req.params?.intentId,
        userId: req.auth?.uid,
        action: req.body?.action,
      });
      if (!intent) return res.status(404).json({ error: "Funding intent not found." });
      return responseForIntent(res, intent);
    } catch (error) {
      if (error?.code === "funding/invalid-acknowledgement-action") {
        return res.status(400).json({ error: error.message, code: "INVALID_ACTION" });
      }
      if (error?.code === "funding/not-acknowledgeable") {
        return res.status(409).json({
          error: error.message,
          code: "FUNDING_NOT_ACKNOWLEDGEABLE",
        });
      }
      logger?.error?.({
        event: "funding_acknowledgement_failed",
        intentId: req.params?.intentId,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to save funding choice." });
    }
  };
}

function resolveFundingReviewNoPayment({
  funding,
  wallets,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
} = {}) {
  return async (req, res) => {
    if (!flutterwave?.verifyTransactionByReference) {
      return res.status(503).json({
        error: "Funding review verification is not configured.",
        code: "FUNDING_REVIEW_SERVICE_UNAVAILABLE",
      });
    }
    const body = req.body ?? {};
    const keys = Object.keys(body).sort();
    if (keys.join(",") !== "reason,requestId,resolution") {
      return res.status(400).json({
        error: "resolution, reason, and requestId are required.",
      });
    }
    if (body.resolution !== "NO_PAYMENT_FOUND") {
      return res.status(400).json({ error: "Unsupported review resolution." });
    }
    const reason = asString(body.reason);
    if (reason == null || reason.length < 10 || reason.length > 500) {
      return res.status(400).json({
        error: "reason must be between 10 and 500 characters.",
        code: "INVALID_REASON",
      });
    }
    const requestId = asString(body.requestId);
    if (!CLIENT_REQUEST_ID_PATTERN.test(requestId ?? "")) {
      return res.status(400).json({
        error: "requestId must be 8 to 128 letters, numbers, underscores, or hyphens.",
        code: "INVALID_REQUEST_ID",
      });
    }
    const txId = req.params?.id;
    try {
      const deposit = await wallets.getDepositForAdmin?.(txId);
      if (!deposit) return res.status(404).json({ error: "Deposit not found." });
      if (!deposit.fundingIntentId) {
        return res.status(409).json({
          error: "Deposit is not linked to a native funding intent.",
          code: "FUNDING_INTENT_REQUIRED",
        });
      }
      const intent = await funding.getIntentForUser({
        intentId: deposit.fundingIntentId,
        userId: deposit.userId,
      });
      if (!intent) return res.status(404).json({ error: "Funding intent not found." });

      let providerTransaction;
      try {
        providerTransaction = await flutterwave.verifyTransactionByReference(
          deposit.txRef
        );
      } catch (error) {
        if (!isProviderTransactionNotFoundError(error)) throw error;
        providerTransaction = null;
      }
      if (providerTransaction) {
        const verification = await confirmDeposit({
          wallets,
          flutterwave,
          txRef: deposit.txRef,
          transactionId:
            providerTransaction.id == null ? null : String(providerTransaction.id),
          logger,
        });
        await applyFundingVerificationResult({
          funding,
          intent,
          result: verification,
          currentNow: Date.now(),
        });
        const current = await funding.getIntentForUser({
          intentId: intent.intentId,
          userId: intent.userId,
        });
        if (["CREDITED", "FAILED"].includes(current?.status)) {
          return res.status(200).json({ intent: publicIntent(current) });
        }
        return res.status(409).json({
          error: "Provider state is still not safe to close.",
          code: "FUNDING_PROVIDER_STATE_UNRESOLVED",
          intent: publicIntent(current),
        });
      }

      const resolved = await funding.resolveReviewNoPayment({
        intentId: intent.intentId,
        adminId: req.auth?.uid,
        reason,
        requestId,
        providerOutcome: "not_found",
      });
      return res.status(200).json({ intent: publicIntent(resolved) });
    } catch (error) {
      const conflictCodes = new Map([
        ["funding/review-not-open", "FUNDING_REVIEW_NOT_OPEN"],
        ["funding/review-cooling-period", "FUNDING_REVIEW_COOLING_PERIOD"],
        ["funding/review-has-financial-evidence", "FUNDING_REVIEW_HAS_EVIDENCE"],
        ["funding/provider-outcome-unsafe", "FUNDING_PROVIDER_STATE_UNRESOLVED"],
      ]);
      if (error?.code === "funding/invalid-resolution-reason") {
        return res.status(400).json({ error: error.message, code: "INVALID_REASON" });
      }
      if (conflictCodes.has(error?.code)) {
        return res.status(409).json({
          error: error.message,
          code: conflictCodes.get(error.code),
        });
      }
      logger?.error?.({
        event: "funding_review_resolution_failed",
        txId,
        adminId: req.auth?.uid,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to resolve funding review." });
    }
  };
}

function checkFundingIntent({
  funding,
  wallets,
  flutterwave,
  logger,
  confirmDeposit = confirmWalletDeposit,
  verificationTimeoutMs = MANUAL_VERIFICATION_TIMEOUT_MS,
} = {}) {
  return async (req, res) => {
    const intentId = req.params?.intentId;
    const userId = req.auth?.uid;
    try {
      const result = await funding.requestVerification({
        intentId,
        userId,
        throttleMs: MANUAL_VERIFICATION_THROTTLE_MS,
      });
      if (!result) return res.status(404).json({ error: "Funding intent not found." });

      let current = await getRepairedIntent({ funding, intentId, userId });
      if (!current) return res.status(404).json({ error: "Funding intent not found." });
      if (["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(current.status)) {
        return res.status(200).json({
          intent: publicIntent(current),
          verificationScheduled: false,
          verificationPending: false,
          serverTime: new Date().toISOString(),
        });
      }
      if (!result.scheduled) {
        return res.status(200).json({
          intent: publicIntent(current),
          verificationScheduled: false,
          verificationPending: true,
          retryAfterMs: MANUAL_VERIFICATION_THROTTLE_MS,
          serverTime: new Date().toISOString(),
        });
      }
      if (!wallets || !flutterwave?.verifyTransactionByReference) {
        return res.status(202).json({
          intent: publicIntent(current),
          verificationScheduled: true,
          verificationPending: true,
          retryAfterMs: MANUAL_VERIFICATION_RETRY_MS,
          serverTime: new Date().toISOString(),
        });
      }

      const verificationWork = (async () => {
        let verification;
        try {
          verification = await confirmDeposit({
            wallets,
            flutterwave,
            txRef: current.txRef,
            logger,
          });
        } catch (error) {
          if (!isProviderTransactionNotFoundError(error)) throw error;
          verification = { status: "pending" };
        }
        await applyFundingVerificationResult({
          funding,
          intent: current,
          result: verification,
          currentNow: Date.now(),
          pendingRetryMs: MANUAL_VERIFICATION_RETRY_MS,
        });
        return getRepairedIntent({ funding, intentId, userId });
      })().then(
        (intent) => ({ kind: "completed", intent }),
        (error) => ({ kind: "failed", error })
      );

      let timeoutHandle;
      const timeout = new Promise((resolve) => {
        timeoutHandle = setTimeout(
          () => resolve({ kind: "timeout" }),
          Math.max(1, Number(verificationTimeoutMs) || MANUAL_VERIFICATION_TIMEOUT_MS)
        );
      });
      const outcome = await Promise.race([verificationWork, timeout]);
      if (outcome.kind !== "timeout") clearTimeout(timeoutHandle);

      if (outcome.kind === "completed") {
        current = outcome.intent ?? current;
        const terminal = ["CREDITED", "FAILED", "REVIEW_REQUIRED"].includes(
          current.status
        );
        return res.status(terminal ? 200 : 202).json({
          intent: publicIntent(current),
          verificationScheduled: !terminal,
          verificationPending: !terminal,
          ...(terminal ? {} : { retryAfterMs: MANUAL_VERIFICATION_RETRY_MS }),
          serverTime: new Date().toISOString(),
        });
      }

      if (outcome.kind === "failed") {
        logger?.warn?.({
          event: "funding_inline_verification_deferred",
          intentId,
          userId,
          ...toErrorLogFields(outcome.error),
        });
      } else {
        logger?.warn?.({
          event: "funding_inline_verification_timed_out",
          intentId,
          userId,
          timeoutMs: verificationTimeoutMs,
        });
      }
      current =
        (await getRepairedIntent({ funding, intentId, userId })) ?? current;
      return res.status(current.status === "CREDITED" ? 200 : 202).json({
        intent: publicIntent(current),
        verificationScheduled: current.status !== "CREDITED",
        verificationPending: current.status !== "CREDITED",
        ...(current.status === "CREDITED"
          ? {}
          : { retryAfterMs: MANUAL_VERIFICATION_RETRY_MS }),
        serverTime: new Date().toISOString(),
      });
    } catch (error) {
      logger?.error?.({
        event: "funding_intent_check_failed",
        intentId,
        userId,
        ...toErrorLogFields(error),
      });
      return res.status(500).json({ error: "Unable to check funding status." });
    }
  };
}

module.exports = {
  checkFundingIntent,
  classifyProviderExpiration,
  createFundingReference,
  describeBankTransferInstructionShape,
  fundingEnabled,
  getFundingIntent,
  initiateFunding,
  listFundingIntents,
  getFundingRecovery,
  acknowledgeFundingIntent,
  resolveFundingReviewNoPayment,
  normalizeBankTransferCharge,
  parseInitiationBody,
  parseProviderExpiry,
  redactedFormatPattern,
  MANUAL_VERIFICATION_RETRY_MS,
  MANUAL_VERIFICATION_THROTTLE_MS,
  MANUAL_VERIFICATION_TIMEOUT_MS,
};
