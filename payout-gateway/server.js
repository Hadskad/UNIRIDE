const { assertMoneyRuntime, MAX_WHOLE_NAIRA, normalizeTransferMoney } = require("../server/money");
assertMoneyRuntime();
const crypto = require("crypto");
const http = require("http");

const {
  createFlutterwaveClient,
  getProviderResponseMetadata,
  requestJson,
} = require("../server/flutterwaveClient");
const {
  decodeHmacSecret,
  verifyGatewayRequest,
} = require("../server/payoutGatewayAuth");
const {
  createMemoryGatewayJournal,
  createSqliteGatewayJournal,
} = require("./journal");

const MAX_BODY_BYTES = 16 * 1024;
const MAX_REQUESTS_PER_MINUTE = 120;
const NONCE_TTL_MS = 5 * 60 * 1000;
const MAX_NONCES = 10_000;
const ALLOWED_PATHS = new Set([
  "/internal/v1/readiness",
  "/internal/v1/transfers:create",
  "/internal/v1/transfers:recover",
  "/internal/v1/transfers:replay",
  "/internal/v1/transfers:retrieve",
]);

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseHmacKeys(value) {
  let parsed;
  try {
    parsed = JSON.parse(value ?? "");
  } catch (_) {
    throw new Error("PAYOUT_GATEWAY_HMAC_KEYS_JSON must be a JSON object.");
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("PAYOUT_GATEWAY_HMAC_KEYS_JSON must be a JSON object.");
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0 || entries.length > 2) {
    throw new Error("Configure one current and at most one previous payout gateway HMAC key.");
  }
  const keys = new Map();
  for (const [keyId, encodedSecret] of entries) {
    if (!/^[A-Za-z0-9]{1,32}$/.test(keyId)) throw new Error("Invalid payout gateway key ID.");
    keys.set(keyId, decodeHmacSecret(encodedSecret));
  }
  return keys;
}

function validateHttpsUrl(value, name) {
  const url = new URL(asNonEmptyString(value) ?? "");
  if (url.protocol !== "https:") throw new Error(`${name} must use HTTPS.`);
  if (url.username || url.password) {
    throw new Error(`${name} must not include credentials.`);
  }
  return url.toString();
}

function exactObject(value, allowedKeys) {
  if (value == null || typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === allowedKeys.length && keys.every((key) => allowedKeys.includes(key));
}

function requireString(value, name, pattern) {
  const normalized = asNonEmptyString(value);
  if (normalized == null || !pattern.test(normalized)) throw new GatewayRequestError(`${name} is invalid.`);
  return normalized;
}

function requirePositiveInteger(value, name) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_WHOLE_NAIRA) throw new GatewayRequestError(`${name} is invalid.`);
  return amount;
}

function providerSafeRequestId(value, namespace) {
  if (/^[A-Za-z0-9]{12,255}$/.test(value)) return value;
  const digest = crypto.createHash("sha256").update(`${namespace}\0${value}`).digest("hex");
  return `UNIRIDE${namespace}${digest}`;
}

class GatewayRequestError extends Error {
  constructor(
    message,
    {
      code = "INVALID_REQUEST",
      statusCode = 400,
      dispatchOutcome = "not_sent",
      retryable = false,
    } = {}
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
    this.dispatchOutcome = dispatchOutcome;
    this.retryable = retryable;
  }
}

function normalizeTransfer(value) {
  const data = value && typeof value === "object" ? value : {};
  const amountObject = data.amount && typeof data.amount === "object" ? data.amount : null;
  const instruction =
    data.payment_instruction && typeof data.payment_instruction === "object"
      ? data.payment_instruction
      : {};
  const instructionAmount =
    instruction.amount && typeof instruction.amount === "object" ? instruction.amount : null;
  const amountRaw =
    amountObject?.value ?? instructionAmount?.value ?? data.amount ?? data.value;
  const { amount, normalization } = normalizeTransferMoney(amountRaw);
  return {
    id:
      asNonEmptyString(data.id?.toString?.()) ??
      asNonEmptyString(data.transfer_id?.toString?.()) ??
      asNonEmptyString(data.transferId?.toString?.()),
    reference:
      asNonEmptyString(data.reference?.toString?.()) ??
      asNonEmptyString(data.tx_ref?.toString?.()) ??
      asNonEmptyString(data.txRef?.toString?.()),
    status:
      asNonEmptyString(data.status?.toString?.()) ??
      asNonEmptyString(data.transfer_status?.toString?.()) ??
      "processing",
    amount,
    amountNormalization: normalization,
    currency:
      asNonEmptyString(data.destination_currency?.toString?.()) ??
      asNonEmptyString(data.currency?.toString?.()) ??
      asNonEmptyString(instruction.destination_currency?.toString?.()),
  };
}

function createNonceStore({ ttlMs = NONCE_TTL_MS, maxEntries = MAX_NONCES } = {}) {
  const entries = new Map();
  return {
    claim(key, nowMs) {
      for (const [entry, expiresAt] of entries) {
        if (expiresAt <= nowMs) entries.delete(entry);
      }
      if (entries.has(key)) return false;
      if (entries.size >= maxEntries) entries.delete(entries.keys().next().value);
      entries.set(key, nowMs + ttlMs);
      return true;
    },
  };
}

function createRateLimiter({ max = MAX_REQUESTS_PER_MINUTE } = {}) {
  const windows = new Map();
  return {
    allow(key, nowMs) {
      const windowId = Math.floor(nowMs / 60_000);
      const current = windows.get(key);
      if (!current || current.windowId !== windowId) {
        windows.set(key, { windowId, count: 1 });
        return true;
      }
      current.count += 1;
      return current.count <= max;
    },
  };
}

function readRawBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return;
      size += chunk.length;
      if (size > limit) {
        rejected = true;
        reject(new GatewayRequestError("Request body is too large.", { code: "BODY_TOO_LARGE", statusCode: 413 }));
        return;
      }
      chunks.push(Buffer.from(chunk));
    });
    req.on("end", () => {
      if (!rejected) resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => {
      if (!rejected) reject(error);
    });
  });
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
  });
  res.end(payload);
}

function providerFailure(error, { recovery = false } = {}) {
  const statusCode = Number(error?.statusCode);
  const deterministicClientRejection =
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode < 500 &&
    ![408, 409, 425, 429].includes(statusCode);
  const recoveryProven = recovery === true && error?.idempotencyCacheHit === true;
  const definitelyRejected =
    deterministicClientRejection && (!recovery || recoveryProven);
  return {
    statusCode: definitelyRejected ? 422 : 502,
    code: definitelyRejected ? "PROVIDER_REJECTED" : "PROVIDER_OUTCOME_UNKNOWN",
    message: definitelyRejected
      ? "Flutterwave rejected the transfer operation."
      : "Flutterwave transfer outcome is unknown.",
    dispatchOutcome: definitelyRejected ? "provider_rejected" : "outcome_unknown",
    retryable: !definitelyRejected,
    recoveryProven,
    retryAfterMs:
      Number.isFinite(Number(error?.retryAfterMs)) && Number(error.retryAfterMs) > 0
        ? Math.min(Number(error.retryAfterMs), 5 * 60 * 1000)
        : null,
    providerCode:
      asNonEmptyString(error?.responseBody?.error?.code?.toString?.()) ??
      asNonEmptyString(error?.responseBody?.code?.toString?.()),
  };
}

function validateCreateBody(body) {
  const fields = [
    "bankCode",
    "accountNumber",
    "amountNaira",
    "currency",
    "callbackUrl",
    "narration",
    "reference",
    "providerIdempotencyKey",
    "providerTraceId",
    "withdrawalId",
    "attemptId",
  ];
  if (!exactObject(body, fields)) throw new GatewayRequestError("Create transfer fields are invalid.");
  return {
    bankCode: requireString(body.bankCode, "bankCode", /^[A-Za-z0-9-]{2,20}$/),
    accountNumber: requireString(body.accountNumber, "accountNumber", /^\d{10,20}$/),
    amountNaira: requirePositiveInteger(body.amountNaira, "amountNaira"),
    currency: requireString(body.currency, "currency", /^NGN$/),
    callbackUrl: requireString(body.callbackUrl, "callbackUrl", /^https:\/\/.{6,500}$/),
    narration: requireString(body.narration, "narration", /^[A-Za-z0-9 .,'&()\/-]{1,180}$/),
    reference: requireString(body.reference, "reference", /^[A-Za-z0-9-]{6,42}$/),
    providerIdempotencyKey: requireString(
      body.providerIdempotencyKey,
      "providerIdempotencyKey",
      /^[A-Za-z0-9]{12,255}$/
    ),
    providerTraceId: requireString(body.providerTraceId, "providerTraceId", /^[A-Za-z0-9]{12,255}$/),
    withdrawalId: requireString(body.withdrawalId, "withdrawalId", /^[A-Za-z0-9_-]{8,128}$/),
    attemptId: requireString(body.attemptId, "attemptId", /^[A-Za-z0-9_-]{8,160}$/),
  };
}

function validateRetrieveBody(body) {
  const fields = ["transferId", "providerIdempotencyKey", "providerTraceId"];
  if (!exactObject(body, fields)) throw new GatewayRequestError("Retrieve transfer fields are invalid.");
  return {
    transferId: requireString(body.transferId, "transferId", /^[A-Za-z0-9_-]{3,128}$/),
    providerIdempotencyKey: requireString(
      body.providerIdempotencyKey,
      "providerIdempotencyKey",
      /^[A-Za-z0-9_-]{8,255}$/
    ),
    providerTraceId: requireString(body.providerTraceId, "providerTraceId", /^[A-Za-z0-9_-]{8,255}$/),
  };
}

function createGatewayHandler({
  flutterwave,
  hmacKeys,
  callbackUrl,
  logger = console,
  now = Date.now,
  nonceStore = createNonceStore(),
  journal = createMemoryGatewayJournal(),
  rateLimiter = createRateLimiter(),
  submissionsPaused = false,
  ambiguousRecoveryEnabled = false,
  providerIdempotencyTtlMs = null,
} = {}) {
  if (!flutterwave?.getTransferAccessToken || !flutterwave?.createDirectBankTransfer) {
    throw new Error("Flutterwave transfer client is required.");
  }
  if (!(hmacKeys instanceof Map) || hmacKeys.size === 0) throw new Error("Payout gateway HMAC keys are required.");
  const configuredCallbackUrl = validateHttpsUrl(callbackUrl, "FLW_TRANSFER_CALLBACK_URL");
  const recoveryTtlMs = Number(providerIdempotencyTtlMs);
  if (
    ambiguousRecoveryEnabled &&
    (!Number.isSafeInteger(recoveryTtlMs) || recoveryTtlMs <= 0)
  ) {
    throw new Error(
      "PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS is required when ambiguous recovery is enabled."
    );
  }
  if (ambiguousRecoveryEnabled && !journal?.claimOperationRecovery) {
    throw new Error("The payout journal does not support ambiguous recovery.");
  }
  const recoveryWindowMs = ambiguousRecoveryEnabled
    ? Math.floor(recoveryTtlMs * 0.9)
    : 0;

  return async function gatewayHandler(req, res) {
    const startedAt = now();
    const requestUrl = new URL(req.url, "http://gateway.internal");
    if (req.method === "GET" && requestUrl.pathname === "/healthz") {
      try {
        journal.healthCheck(startedAt);
        return sendJson(res, 200, { status: "ok", service: "digicamp-payout-service" });
      } catch (error) {
        logger.error?.({ event: "payout_gateway_health_failed", message: error?.message ?? String(error) });
        return sendJson(res, 503, { status: "unavailable", service: "digicamp-payout-service" });
      }
    }
    if (req.method !== "POST" || !ALLOWED_PATHS.has(requestUrl.pathname) || requestUrl.search) {
      return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "Not found." } });
    }
    const contentType = asNonEmptyString(req.headers["content-type"])?.split(";", 1)[0].toLowerCase();
    if (contentType !== "application/json") {
      return sendJson(res, 415, {
        error: { code: "UNSUPPORTED_MEDIA_TYPE", message: "application/json is required.", dispatchOutcome: "not_sent", retryable: false },
      });
    }

    let rawBody;
    try {
      rawBody = await readRawBody(req);
    } catch (error) {
      if (!res.headersSent && !res.destroyed) {
        sendJson(res, error.statusCode ?? 400, {
          error: { code: error.code ?? "INVALID_REQUEST", message: error.message, dispatchOutcome: "not_sent", retryable: false },
        });
      }
      return;
    }
    const verification = verifyGatewayRequest({
      headers: req.headers,
      method: req.method,
      path: requestUrl.pathname,
      rawBody,
      keys: hmacKeys,
      nowMs: startedAt,
    });
    if (!verification.ok) {
      logger.warn?.({ event: "payout_gateway_auth_rejected", reason: verification.reason, path: requestUrl.pathname });
      return sendJson(res, 401, {
        error: { code: "INVALID_SIGNATURE", message: "Request authentication failed.", dispatchOutcome: "not_sent", retryable: false },
      });
    }
    if (!rateLimiter.allow(verification.keyId, startedAt)) {
      return sendJson(res, 429, {
        error: { code: "RATE_LIMITED", message: "Request rate limit exceeded.", dispatchOutcome: "not_sent", retryable: true },
      });
    }
    const nonceClaimed = journal?.claimNonce
      ? journal.claimNonce(`${verification.keyId}:${verification.nonce}`, startedAt, NONCE_TTL_MS)
      : nonceStore.claim(`${verification.keyId}:${verification.nonce}`, startedAt);
    if (!nonceClaimed) {
      logger.warn?.({ event: "payout_gateway_replay_rejected", keyId: verification.keyId, path: requestUrl.pathname });
      return sendJson(res, 409, {
        error: { code: "REPLAYED_REQUEST", message: "Request nonce has already been used.", dispatchOutcome: "not_sent", retryable: false },
      });
    }

    const gatewayRequestId = `GW${verification.nonce}`;
    let body;
    let journalOperation = null;
    try {
      body = JSON.parse(rawBody.toString("utf8"));
    } catch (_) {
      return sendJson(res, 400, {
        gatewayRequestId,
        error: { code: "INVALID_JSON", message: "Request body must be valid JSON.", dispatchOutcome: "not_sent", retryable: false },
      });
    }

    try {
      let transfer;
      let statusCode = 200;
      let operation = "readiness";
      if (requestUrl.pathname === "/internal/v1/readiness") {
        if (!exactObject(body, [])) throw new GatewayRequestError("Readiness body must be empty.");
        journal.healthCheck(startedAt);
        await flutterwave.getTransferAccessToken();
        return sendJson(res, 200, {
          status: "ready",
          gatewayRequestId,
          capabilities: ambiguousRecoveryEnabled
            ? ["ambiguous_recovery_v1"]
            : [],
        });
      }
      const replayOnly = requestUrl.pathname === "/internal/v1/transfers:replay";
      const recoveryOnly = requestUrl.pathname === "/internal/v1/transfers:recover";
      if (
        replayOnly ||
        recoveryOnly ||
        requestUrl.pathname === "/internal/v1/transfers:create"
      ) {
        operation = replayOnly ? "replay" : recoveryOnly ? "recover" : "create";
        statusCode = 201;
        const input = validateCreateBody(body);
        if (input.callbackUrl !== configuredCallbackUrl) {
          throw new GatewayRequestError("Create transfer callback URL does not match gateway configuration.");
        }
        const payloadDigest = journal.payloadDigest(input);
        if (!replayOnly && !recoveryOnly && submissionsPaused) {
          return sendJson(res, 503, {
            gatewayRequestId,
            error: { code: "PAYOUT_SUBMISSIONS_PAUSED", message: "Payout submissions are paused.",
              // This guard runs before a journal entry is created and before
              // any provider call, so retrying the same locked attempt is safe.
              dispatchOutcome: "not_sent", retryable: true },
          });
        }
        if (recoveryOnly && !ambiguousRecoveryEnabled) {
          return sendJson(res, 503, {
            gatewayRequestId,
            error: {
              code: "AMBIGUOUS_RECOVERY_DISABLED",
              message: "Automatic ambiguous transfer recovery is disabled.",
              dispatchOutcome: "outcome_unknown",
              retryable: false,
            },
          });
        }
        const saved = replayOnly ? journal.getOperation(input.providerIdempotencyKey) : null;
        if (replayOnly && !["completed", "rejected"].includes(saved?.state)) {
          return sendJson(res, 409, {
            gatewayRequestId,
            error: { code: "DISPATCH_REPLAY_UNRESOLVED",
              message: "Verify the original transfer reference with Flutterwave.",
              dispatchOutcome: "outcome_unknown", retryable: false },
          });
        }
        const recoveryClaimToken = recoveryOnly
          ? crypto.randomBytes(24).toString("hex")
          : null;
        const journalResult = replayOnly
          ? (saved == null
            ? { action: "missing" }
            : saved.payloadDigest === payloadDigest
            ? { action: saved.state, response: saved.response, error: saved.error }
            : { action: "conflict" })
          : recoveryOnly
            ? journal.claimOperationRecovery({
                idempotencyKey: input.providerIdempotencyKey,
                payloadDigest,
                metadata: {
                  withdrawalId: input.withdrawalId,
                  attemptId: input.attemptId,
                  providerReference: input.reference,
                },
                claimToken: recoveryClaimToken,
                nowMs: startedAt,
              })
          : journal.beginOperation({
          idempotencyKey: input.providerIdempotencyKey,
          payloadDigest,
          metadata: {
            withdrawalId: input.withdrawalId,
            attemptId: input.attemptId,
            providerReference: input.reference,
          },
          nowMs: startedAt,
        });
        if (journalResult.action === "conflict") {
          throw new GatewayRequestError("Idempotency key was already used with a different payload.", {
            code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
            statusCode: 409,
          });
        }
        if (journalResult.action === "missing") {
          return sendJson(res, 409, {
            gatewayRequestId,
            error: {
              code: "RECOVERY_JOURNAL_ENTRY_MISSING",
              message: "The original payout journal entry is unavailable.",
              dispatchOutcome: "outcome_unknown",
              retryable: false,
            },
          });
        }
        if (journalResult.action === "completed") {
          return sendJson(res, 200, {
            gatewayRequestId,
            replayed: true,
            transfer: journalResult.response,
          });
        }
        if (journalResult.action === "rejected") {
          const stored = journalResult.error ?? {};
          return sendJson(res, stored.statusCode ?? 422, {
            gatewayRequestId,
            replayed: true,
            error: {
              code: stored.code ?? "PROVIDER_REJECTED",
              message: stored.message ?? "Flutterwave rejected the transfer operation.",
              dispatchOutcome: stored.dispatchOutcome ?? "provider_rejected",
              retryable: false,
              providerCode: stored.providerCode ?? null,
            },
          });
        }
        if (journalResult.action === "pending") {
          return sendJson(res, 409, {
            gatewayRequestId,
            error: {
              code: "IDEMPOTENT_OPERATION_IN_PROGRESS",
              message: "The same payout operation is already in progress.",
              dispatchOutcome: "outcome_unknown",
              retryable: true,
            },
          });
        }
        if (journalResult.action === "not_due") {
          return sendJson(res, 409, {
            gatewayRequestId,
            error: {
              code: "RECOVERY_NOT_DUE",
              message: "The payout recovery attempt is not due yet.",
              dispatchOutcome: "outcome_unknown",
              retryable: true,
            },
          });
        }
        if (journalResult.action === "unresolved") {
          return sendJson(res, 409, {
            gatewayRequestId,
            error: {
              code: "DISPATCH_REPLAY_UNRESOLVED",
              message: "Verify the original transfer reference with Flutterwave.",
              dispatchOutcome: "outcome_unknown",
              retryable: false,
            },
          });
        }
        if (
          recoveryOnly &&
          startedAt - Number(journalResult.operation?.createdAt) >= recoveryWindowMs
        ) {
          journal.failOperation({
            idempotencyKey: input.providerIdempotencyKey,
            error: {
              code: "RECOVERY_WINDOW_EXPIRED",
              message: "The provider idempotency recovery window has expired.",
              dispatchOutcome: "outcome_unknown",
              retryable: false,
            },
            rejected: false,
            nowMs: now(),
            recoveryClaimToken,
            lastErrorClass: "RECOVERY_WINDOW_EXPIRED",
          });
          return sendJson(res, 409, {
            gatewayRequestId,
            error: {
              code: "RECOVERY_WINDOW_EXPIRED",
              message: "The provider idempotency recovery window has expired.",
              dispatchOutcome: "outcome_unknown",
              retryable: false,
            },
          });
        }
        journalOperation = {
          idempotencyKey: input.providerIdempotencyKey,
          recoveryClaimToken,
          recovery: recoveryOnly,
          input,
        };
        transfer = await flutterwave.createDirectBankTransfer({
          accountBank: input.bankCode,
          accountNumber: input.accountNumber,
          amountNaira: input.amountNaira,
          currency: input.currency,
          callbackUrl: input.callbackUrl,
          narration: input.narration,
          reference: input.reference,
          idempotencyKey: input.providerIdempotencyKey,
          traceId: input.providerTraceId,
          meta: { withdrawalId: input.withdrawalId, attemptId: input.attemptId },
        });
      } else if (requestUrl.pathname === "/internal/v1/transfers:retrieve") {
        operation = "retrieve";
        const input = validateRetrieveBody(body);
        transfer = await flutterwave.retrieveTransfer(input.transferId, {
          traceId: providerSafeRequestId(input.providerTraceId, "RETRIEVETRACE"),
        });
      }
      const providerResponseMetadata = getProviderResponseMetadata(transfer);
      const normalized = normalizeTransfer(transfer);
      if (!normalized.id || !normalized.reference) {
        throw new Error("Flutterwave response did not include transfer identity.");
      }
      if (
        journalOperation?.recovery &&
        (normalized.reference !== journalOperation.input.reference ||
          normalized.amount !== journalOperation.input.amountNaira ||
          normalized.currency !== journalOperation.input.currency)
      ) {
        throw new GatewayRequestError(
          "Recovered Flutterwave transfer identity does not match the locked payout.",
          {
            code: "PROVIDER_IDENTITY_MISMATCH",
            statusCode: 409,
            dispatchOutcome: "outcome_unknown",
            retryable: false,
          }
        );
      }
      if (journalOperation) {
        journal.completeOperation({
          idempotencyKey: journalOperation.idempotencyKey,
          response: normalized,
          nowMs: now(),
          recoveryClaimToken: journalOperation.recoveryClaimToken,
        });
      }
      logger.info?.({
        event: "payout_gateway_operation_completed",
        gatewayRequestId,
        operation,
        providerTransferId: normalized.id,
        providerStatus: normalized.status,
        providerIdempotencyCacheHit:
          providerResponseMetadata?.idempotencyCacheHit === true,
        durationMs: now() - startedAt,
      });
      return sendJson(res, statusCode, {
        gatewayRequestId,
        transfer: normalized,
        ...(journalOperation?.recovery
          ? {
              recovered: true,
              providerIdempotencyCacheHit:
                providerResponseMetadata?.idempotencyCacheHit === true,
            }
          : {}),
      });
    } catch (error) {
      const failure = error instanceof GatewayRequestError
        ? {
            statusCode: error.statusCode,
            code: error.code,
            message: error.message,
            dispatchOutcome: error.dispatchOutcome,
            retryable: error.retryable,
            recoveryProven: false,
          }
        : providerFailure(error, { recovery: journalOperation?.recovery === true });
      if (journalOperation) {
        try {
          journal.failOperation({
            idempotencyKey: journalOperation.idempotencyKey,
            error: failure,
            rejected:
              failure.retryable === false &&
              ["not_sent", "provider_rejected"].includes(failure.dispatchOutcome),
            nowMs: now(),
            recoveryClaimToken: journalOperation.recoveryClaimToken,
            lastErrorClass: failure.code,
            lastProviderHttpStatus: Number.isInteger(Number(error?.statusCode))
              ? Number(error.statusCode)
              : null,
          });
        } catch (journalError) {
          logger.error?.({
            event: "payout_gateway_journal_failure",
            gatewayRequestId,
            message: journalError?.message ?? String(journalError),
          });
          failure.statusCode = 503;
          failure.code = "JOURNAL_WRITE_FAILED";
          failure.message = "Payout operation status could not be durably recorded.";
          failure.dispatchOutcome = "outcome_unknown";
          failure.retryable = true;
        }
      }
      logger.error?.({
        event: "payout_gateway_operation_failed",
        gatewayRequestId,
        path: requestUrl.pathname,
        code: failure.code,
        dispatchOutcome: failure.dispatchOutcome,
        providerCode: failure.providerCode ?? null,
        durationMs: now() - startedAt,
      });
      return sendJson(res, failure.statusCode, {
        gatewayRequestId,
        error: {
          code: failure.code,
          message: failure.message,
          dispatchOutcome: failure.dispatchOutcome,
          retryable: failure.retryable,
          providerCode: failure.providerCode ?? null,
          recoveryProven: failure.recoveryProven === true,
          retryAfterMs: failure.retryAfterMs ?? null,
        },
      });
    }
  };
}

function createStructuredLogger() {
  const write = (level, fields) => process.stdout.write(`${JSON.stringify({ level, time: Date.now(), ...fields })}\n`);
  return {
    info: (fields) => write("info", fields),
    warn: (fields) => write("warn", fields),
    error: (fields) => write("error", fields),
  };
}

function buildProductionServer(env = process.env) {
  const logger = createStructuredLogger();
  const hmacKeys = parseHmacKeys(env.PAYOUT_GATEWAY_HMAC_KEYS_JSON);
  const transferBaseUrl = validateHttpsUrl(
    env.FLW_TRANSFER_API_BASE_URL ?? "https://f4bexperience.flutterwave.com",
    "FLW_TRANSFER_API_BASE_URL"
  );
  const idpBaseUrl = validateHttpsUrl(
    env.FLW_IDP_BASE_URL ?? "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect",
    "FLW_IDP_BASE_URL"
  ).replace(/\/$/, "");
  const flutterwave = createFlutterwaveClient({
    clientId: env.FLW_CLIENT_ID,
    clientSecret: env.FLW_CLIENT_SECRET,
    transferApiBaseUrl: transferBaseUrl.replace(/\/$/, ""),
    idpBaseUrl,
    request: (input) => requestJson({ ...input, family: 4 }),
    logger,
  });
  const journal = createSqliteGatewayJournal({
    path: env.PAYOUT_JOURNAL_PATH ?? "/data/payout-gateway.sqlite",
    hmacSecret: env.PAYOUT_JOURNAL_HMAC_SECRET,
  });
  const ambiguousRecoveryEnabled = env.PAYOUT_AMBIGUOUS_RECOVERY_ENABLED === "true";
  const providerIdempotencyTtlSeconds = Number(
    env.PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS
  );
  if (
    ambiguousRecoveryEnabled &&
    (!Number.isSafeInteger(providerIdempotencyTtlSeconds) ||
      providerIdempotencyTtlSeconds <= 0)
  ) {
    journal.close();
    throw new Error(
      "PAYOUT_PROVIDER_IDEMPOTENCY_TTL_SECONDS must be a positive integer when ambiguous recovery is enabled."
    );
  }
  const handler = createGatewayHandler({
    flutterwave,
    hmacKeys,
    callbackUrl: env.FLW_TRANSFER_CALLBACK_URL,
    logger,
    journal,
    submissionsPaused: env.PAYOUT_SUBMISSIONS_PAUSED === "true",
    ambiguousRecoveryEnabled,
    providerIdempotencyTtlMs: ambiguousRecoveryEnabled
      ? providerIdempotencyTtlSeconds * 1000
      : null,
  });
  const server = http.createServer(handler);
  server.requestTimeout = 40_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;
  server.on("close", () => journal.close());
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT ?? 8080);
  const server = buildProductionServer();
  let shuttingDown = false;
  server.listen(port, "0.0.0.0", () => {
    process.stdout.write(`${JSON.stringify({ level: "info", event: "payout_gateway_started", port })}\n`);
  });
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stdout.write(
      `${JSON.stringify({ level: "info", event: "payout_gateway_stopping", signal })}\n`
    );
    const forceExit = setTimeout(() => process.exit(1), 25_000);
    forceExit.unref?.();
    server.close((error) => {
      clearTimeout(forceExit);
      if (error) {
        process.stderr.write(
          `${JSON.stringify({ level: "error", event: "payout_gateway_stop_failed", message: error.message })}\n`
        );
        process.exitCode = 1;
      }
    });
  };
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
}

module.exports = {
  buildProductionServer,
  createGatewayHandler,
  createNonceStore,
  createRateLimiter,
  createMemoryGatewayJournal,
  normalizeTransfer,
  parseHmacKeys,
  providerSafeRequestId,
  providerFailure,
};
