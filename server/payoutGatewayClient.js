const { normalizeTransferMoney } = require("./money");
const crypto = require("crypto");
const https = require("https");
const { URL } = require("url");

const { decodeHmacSecret, signGatewayRequest } = require("./payoutGatewayAuth");

const GATEWAY_TRANSPORT = "fly_gateway_v1";
const GATEWAY_KEY_VERSION = "sha256_v1";
// The gateway may refresh its OAuth token before the provider request. Keep the
// caller timeout above both downstream 15 second request budgets.
const DEFAULT_TIMEOUT_MS = 35_000;
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_WINDOW_MS = 60_000;
const CIRCUIT_OPEN_MS = 60_000;

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

class PayoutGatewayError extends Error {
  constructor(
    message,
    {
      code,
      statusCode,
      dispatchOutcome,
      retryable,
      responseBody,
      recoveryProven,
      retryAfterMs,
    } = {}
  ) {
    super(message);
    this.name = "PayoutGatewayError";
    this.code = code ?? "PAYOUT_GATEWAY_ERROR";
    this.statusCode = statusCode ?? null;
    this.dispatchOutcome = dispatchOutcome ?? "outcome_unknown";
    this.retryable = retryable !== false;
    this.responseBody = responseBody ?? null;
    this.recoveryProven = recoveryProven === true;
    this.retryAfterMs =
      Number.isFinite(Number(retryAfterMs)) && Number(retryAfterMs) > 0
        ? Number(retryAfterMs)
        : null;
  }
}

function createProviderIdempotencyKey({ withdrawalId, operation, attemptIdentity = "1" } = {}) {
  const withdrawal = asNonEmptyString(withdrawalId);
  const safeOperation = asNonEmptyString(operation);
  const identity = asNonEmptyString(attemptIdentity?.toString());
  if (withdrawal == null || safeOperation == null || identity == null) {
    throw new Error("Withdrawal provider idempotency identity is incomplete.");
  }
  const digest = crypto
    .createHash("sha256")
    .update(`digicamp-withdrawal-v1\0${withdrawal}\0${safeOperation}\0${identity}`)
    .digest("hex");
  return `UNIRIDEWD${digest}`;
}

function defaultRequest({ url, method, headers, rawBody, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const request = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(rawBody),
          ...headers,
        },
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          const responseText = Buffer.concat(chunks).toString("utf8");
          let body = null;
          if (responseText.trim().length > 0) {
            try {
              body = JSON.parse(responseText);
            } catch (_) {
              return reject(
                new PayoutGatewayError("Payout gateway returned invalid JSON.", {
                  code: "GATEWAY_INVALID_RESPONSE",
                  statusCode: response.statusCode,
                  dispatchOutcome: "outcome_unknown",
                })
              );
            }
          }
          resolve({ statusCode: response.statusCode ?? 502, body });
        });
      }
    );
    request.on("error", reject);
    request.setTimeout(timeoutMs, () => request.destroy(new Error("Payout gateway request timed out.")));
    request.end(rawBody);
  });
}

function transferToProviderShape(transfer, gatewayRequestId) {
  const amountRaw = transfer?.amount;
  const { amount, normalization } = normalizeTransferMoney(amountRaw, transfer?.amountNormalization);
  return {
    id: asNonEmptyString(transfer?.id),
    reference: asNonEmptyString(transfer?.reference),
    status: asNonEmptyString(transfer?.status) ?? "processing",
    amount: amount == null ? null : { value: amount, applies_to: "destination_currency" },
    amountNormalization: normalization,
    destination_currency: asNonEmptyString(transfer?.currency),
    gatewayRequestId: asNonEmptyString(gatewayRequestId),
  };
}

function createPayoutGatewayClient({
  baseUrl,
  keyId,
  hmacSecret,
  logger,
  request = defaultRequest,
  now = Date.now,
  randomNonce = () => crypto.randomBytes(16).toString("hex"),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  ambiguousRecoveryEnabled = false,
} = {}) {
  const base = new URL(asNonEmptyString(baseUrl) ?? "");
  if (base.protocol !== "https:") throw new Error("Payout gateway URL must use HTTPS.");
  if (base.username || base.password) {
    throw new Error("Payout gateway URL must not include credentials.");
  }
  if (base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Payout gateway URL must not include a path, query, or fragment.");
  }
  const normalizedKeyId = asNonEmptyString(keyId);
  if (normalizedKeyId == null) throw new Error("Missing payout gateway HMAC key ID.");
  const secret = decodeHmacSecret(hmacSecret);
  let failureWindowStartedAt = 0;
  let consecutiveFailures = 0;
  let circuitOpenUntil = 0;

  function canDispatchTransfer() {
    return now() >= circuitOpenUntil;
  }

  function recordSuccess() {
    failureWindowStartedAt = 0;
    consecutiveFailures = 0;
    circuitOpenUntil = 0;
  }

  function recordFailure() {
    const current = now();
    if (failureWindowStartedAt === 0 || current - failureWindowStartedAt > CIRCUIT_WINDOW_MS) {
      failureWindowStartedAt = current;
      consecutiveFailures = 0;
    }
    consecutiveFailures += 1;
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) circuitOpenUntil = current + CIRCUIT_OPEN_MS;
  }

  async function call(path, payload, { moneyMoving = false } = {}) {
    if (moneyMoving && !canDispatchTransfer()) {
      throw new PayoutGatewayError("Payout gateway circuit is temporarily open.", {
        code: "GATEWAY_CIRCUIT_OPEN",
        dispatchOutcome: "not_sent",
        retryable: true,
      });
    }
    const rawBody = JSON.stringify(payload);
    const timestamp = now().toString();
    const nonce = randomNonce();
    const headers = signGatewayRequest({
      keyId: normalizedKeyId,
      secret,
      timestamp,
      nonce,
      method: "POST",
      path,
      rawBody,
    });
    let response;
    try {
      response = await request({
        url: new URL(path, base).toString(),
        method: "POST",
        headers,
        rawBody,
        timeoutMs,
      });
    } catch (error) {
      if (moneyMoving) recordFailure();
      if (error instanceof PayoutGatewayError) throw error;
      throw new PayoutGatewayError("Payout gateway outcome is unknown.", {
        code: "GATEWAY_NETWORK_ERROR",
        dispatchOutcome: moneyMoving ? "outcome_unknown" : "not_sent",
        retryable: true,
      });
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      const gatewayError = response.body?.error ?? {};
      const dispatchOutcome = asNonEmptyString(gatewayError.dispatchOutcome) ?? "outcome_unknown";
      if (moneyMoving && dispatchOutcome === "outcome_unknown") recordFailure();
      throw new PayoutGatewayError(
        asNonEmptyString(gatewayError.message) ?? "Payout gateway request failed.",
        {
          code: asNonEmptyString(gatewayError.code) ?? "GATEWAY_REQUEST_FAILED",
          statusCode: response.statusCode,
          dispatchOutcome,
          retryable: gatewayError.retryable !== false,
          responseBody: response.body,
          recoveryProven: gatewayError.recoveryProven === true,
          retryAfterMs: gatewayError.retryAfterMs,
        }
      );
    }
    if (!response.body?.transfer && path !== "/internal/v1/readiness") {
      if (moneyMoving) recordFailure();
      throw new PayoutGatewayError("Payout gateway response did not include a transfer.", {
        code: "GATEWAY_INVALID_RESPONSE",
        statusCode: response.statusCode,
        dispatchOutcome: moneyMoving ? "outcome_unknown" : "not_sent",
      });
    }
    if (moneyMoving) recordSuccess();
    return response.body;
  }

  async function submitTransfer(input, mode) {
    const replayOnly = mode === "replay";
    const recovery = mode === "recover";
    const path = replayOnly
      ? "/internal/v1/transfers:replay"
      : recovery
        ? "/internal/v1/transfers:recover"
        : "/internal/v1/transfers:create";
    const result = await call(
      path,
      {
        bankCode: input.accountBank,
        accountNumber: input.accountNumber,
        amountNaira: input.amountNaira,
        currency: input.currency,
        callbackUrl: input.callbackUrl,
        narration: input.narration,
        reference: input.reference,
        providerIdempotencyKey: input.idempotencyKey,
        providerTraceId: input.traceId,
        withdrawalId: input.meta?.withdrawalId,
        attemptId: input.meta?.attemptId,
      },
      { moneyMoving: !replayOnly }
    );
    return transferToProviderShape(result.transfer, result.gatewayRequestId);
  }

  async function retrieveTransfer(transferId, { idempotencyKey, traceId } = {}) {
    const result = await call("/internal/v1/transfers:retrieve", {
      transferId,
      providerIdempotencyKey: idempotencyKey,
      providerTraceId: traceId,
    });
    return transferToProviderShape(result.transfer, result.gatewayRequestId);
  }

  async function checkReadiness() {
    const result = await call("/internal/v1/readiness", {});
    if (
      ambiguousRecoveryEnabled &&
      !Array.isArray(result.capabilities)
    ) {
      throw new PayoutGatewayError(
        "Payout gateway readiness did not include recovery capabilities.",
        {
          code: "GATEWAY_CAPABILITY_MISSING",
          dispatchOutcome: "not_sent",
          retryable: true,
          responseBody: result,
        }
      );
    }
    if (
      ambiguousRecoveryEnabled &&
      !result.capabilities.includes("ambiguous_recovery_v1")
    ) {
      throw new PayoutGatewayError(
        "Payout gateway does not advertise ambiguous recovery support.",
        {
          code: "GATEWAY_CAPABILITY_MISSING",
          dispatchOutcome: "not_sent",
          retryable: true,
          responseBody: result,
        }
      );
    }
    return true;
  }

  logger?.info?.({ event: "payout_gateway_client_ready", transport: GATEWAY_TRANSPORT, host: base.host });
  return {
    providerTransport: GATEWAY_TRANSPORT,
    providerKeyVersion: GATEWAY_KEY_VERSION,
    canDispatchTransfer,
    checkReadiness,
    createDirectBankTransfer: (input) => submitTransfer(input, "create"),
    replayDirectBankTransfer: (input) => submitTransfer(input, "replay"),
    recoverDirectBankTransfer: ambiguousRecoveryEnabled
      ? (input) => submitTransfer(input, "recover")
      : undefined,
    retrieveTransfer,
  };
}

module.exports = {
  GATEWAY_KEY_VERSION,
  GATEWAY_TRANSPORT,
  PayoutGatewayError,
  createPayoutGatewayClient,
  createProviderIdempotencyKey,
  transferToProviderShape,
};
