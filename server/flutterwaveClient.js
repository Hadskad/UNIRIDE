const { assertMoneyRuntime, parseProviderJson, MAX_WHOLE_NAIRA } = require("./money");
const https = require("https");
const { URL } = require("url");

const PROVIDER_RESPONSE_METADATA = Symbol("providerResponseMetadata");

function asNonEmptyString(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function attachProviderResponseMetadata(value, metadata) {
  if (value == null || typeof value !== "object") return value;
  Object.defineProperty(value, PROVIDER_RESPONSE_METADATA, {
    value: Object.freeze({ ...(metadata ?? {}) }),
    configurable: false,
    enumerable: false,
    writable: false,
  });
  return value;
}

function getProviderResponseMetadata(value) {
  return value != null && typeof value === "object"
    ? value[PROVIDER_RESPONSE_METADATA] ?? null
    : null;
}

function asDiagnosticString(value, maxLength = 500) {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    return null;
  }
  const normalized = String(value).replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return null;
  return normalized.slice(0, maxLength);
}

function isRecord(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function summarizeDiagnosticDetails(value, depth = 0) {
  if (depth > 2) return null;
  const scalar = asDiagnosticString(value);
  if (scalar != null) return scalar;

  if (Array.isArray(value)) {
    const items = value
      .slice(0, 5)
      .map((item) => summarizeDiagnosticDetails(item, depth + 1))
      .filter(Boolean);
    return items.length > 0 ? items.join(" | ").slice(0, 800) : null;
  }

  if (!isRecord(value)) return null;
  const diagnosticKeys = [
    "field",
    "field_name",
    "message",
    "reason",
    "description",
    "detail",
    "details",
    "issue",
  ];
  const parts = [];
  for (const key of diagnosticKeys) {
    if (!(key in value)) continue;
    const detail = summarizeDiagnosticDetails(value[key], depth + 1);
    if (detail != null) parts.push(`${key}=${detail}`);
  }
  return parts.length > 0 ? parts.join(", ").slice(0, 800) : null;
}

function createFlutterwaveHttpError({ method, url, statusCode, responseBody, responseHeaders }) {
  const parsedUrl = url instanceof URL ? url : new URL(url);
  const providerError = isRecord(responseBody?.error)
    ? responseBody.error
    : null;
  const stringError = providerError == null ? responseBody?.error : null;
  const message =
    asDiagnosticString(providerError?.message) ??
    asDiagnosticString(providerError?.description) ??
    asDiagnosticString(responseBody?.message) ??
    asDiagnosticString(stringError) ??
    `Flutterwave request failed with HTTP ${statusCode}.`;
  const providerCode =
    asDiagnosticString(providerError?.code, 100) ??
    asDiagnosticString(responseBody?.code, 100);
  const providerType =
    asDiagnosticString(providerError?.type, 100) ??
    asDiagnosticString(responseBody?.type, 100);
  const providerStatus = asDiagnosticString(responseBody?.status, 100);
  const providerHint =
    asDiagnosticString(providerError?.hint) ??
    asDiagnosticString(responseBody?.hint);
  const providerDetails =
    summarizeDiagnosticDetails(providerError?.details) ??
    summarizeDiagnosticDetails(responseBody?.details) ??
    summarizeDiagnosticDetails(responseBody?.validation_errors);
  const operation = `${String(method).toUpperCase()} ${parsedUrl.hostname}${parsedUrl.pathname}`;
  const detailParts = [
    `operation=${operation}`,
    providerType == null ? null : `providerType=${providerType}`,
    providerStatus == null ? null : `providerStatus=${providerStatus}`,
    providerDetails == null ? null : `providerDetails=${providerDetails}`,
  ].filter(Boolean);

  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = providerCode ?? `HTTP_${statusCode}`;
  error.details = detailParts.join("; ");
  error.hint = providerHint;
  error.provider = "flutterwave";
  error.providerErrorType = providerType;
  error.providerOperation = operation;
  const retryAfterValue = responseHeaders?.["retry-after"];
  const retryAfterSeconds = Number(retryAfterValue);
  const retryAfterDateMs = Date.parse(`${retryAfterValue ?? ""}`);
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    error.retryAfterMs = Math.ceil(retryAfterSeconds * 1000);
  } else if (Number.isFinite(retryAfterDateMs) && retryAfterDateMs > Date.now()) {
    error.retryAfterMs = retryAfterDateMs - Date.now();
  }
  // Retained for internal retry/classification logic. Callers must not log the
  // full response because it may contain customer or transaction information.
  error.responseBody = responseBody;
  error.idempotencyCacheHit =
    responseHeaders?.["x-idempotency-cache-hit"]?.toString().toLowerCase() === "true";
  return error;
}

function requestJson({ method, url, headers, body, form, family, timeoutMs = 15000 }) {
  assertMoneyRuntime();
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const payload =
      form == null
        ? body == null
          ? null
          : JSON.stringify(body)
        : new URLSearchParams(form).toString();

    const request = https.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || undefined,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        family: family === 4 || family === 6 ? family : undefined,
        headers: {
          Accept: "application/json",
          ...(payload == null
            ? {}
            : {
                "Content-Type":
                  form == null
                    ? "application/json"
                    : "application/x-www-form-urlencoded",
                "Content-Length": Buffer.byteLength(payload),
              }),
          ...(headers ?? {}),
        },
      },
      (response) => {
        const responseHeaders = Object.fromEntries(
          Object.entries(response.headers ?? {}).map(([key, value]) => [
            key.toLowerCase(),
            Array.isArray(value) ? value.join(",") : value,
          ])
        );
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsedBody = null;
          if (text.trim().length > 0) {
            try {
              parsedBody = parseProviderJson(text);
            } catch (_) {
              parsedBody = null;
            }
          }

          if ((response.statusCode ?? 500) >= 400) {
            return reject(
              createFlutterwaveHttpError({
                method,
                url: parsed,
                statusCode: response.statusCode ?? 500,
                responseBody: parsedBody,
                responseHeaders,
              })
            );
          }

          return resolve({
            statusCode: response.statusCode ?? 200,
            body: parsedBody,
            headers: responseHeaders,
          });
        });
      }
    );

    request.on("error", (cause) => {
      const error = cause instanceof Error ? cause : new Error("Flutterwave transport failed.");
      error.provider = "flutterwave";
      error.providerTransportError = true;
      error.statusCode ??= 0;
      error.code ??= "FLW_TRANSPORT_ERROR";
      error.providerOperation = `${String(method).toUpperCase()} ${parsed.hostname}${parsed.pathname}`;
      reject(error);
    });
    request.setTimeout(timeoutMs, () => {
      const error = new Error("Flutterwave request timed out.");
      error.code = "FLW_REQUEST_TIMEOUT";
      error.provider = "flutterwave";
      error.providerTransportError = true;
      error.statusCode = 408;
      error.providerOperation = `${String(method).toUpperCase()} ${parsed.hostname}${parsed.pathname}`;
      request.destroy(error);
    });
    if (payload != null) request.write(payload);
    request.end();
  });
}

function createFlutterwaveClient({
  secretKey,
  clientId,
  clientSecret,
  logger,
  apiBaseUrl = "https://api.flutterwave.com/v3",
  idpBaseUrl = "https://idp.flutterwave.com/realms/flutterwave/protocol/openid-connect",
  transferApiBaseUrl = "https://f4bexperience.flutterwave.com",
  request = requestJson,
} = {}) {
  const key = asNonEmptyString(secretKey);
  const oauthClientId = asNonEmptyString(clientId);
  const oauthClientSecret = asNonEmptyString(clientSecret);
  if (key == null && (oauthClientId == null || oauthClientSecret == null)) {
    throw new Error("Missing Flutterwave credentials.");
  }

  let transferTokenCache = null;
  let transferTokenPromise = null;

  function requireSecretKey() {
    if (key == null) throw new Error("Missing Flutterwave secret key.");
    return key;
  }

  function requireTransferCredentials() {
    if (oauthClientId == null || oauthClientSecret == null) {
      throw new Error("Missing Flutterwave transfer client credentials.");
    }
    return { oauthClientId, oauthClientSecret };
  }

  async function getTransferAccessToken({ now = Date.now, timeoutMs } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    if (
      transferTokenCache?.token &&
      Number.isFinite(transferTokenCache.expiresAt) &&
      transferTokenCache.expiresAt - currentNow > 60_000
    ) {
      return transferTokenCache.token;
    }

    if (transferTokenPromise != null) return transferTokenPromise;

    const { oauthClientId: id, oauthClientSecret: secret } =
      requireTransferCredentials();
    transferTokenPromise = (async () => {
      const response = await request({
        method: "POST",
        url: `${idpBaseUrl}/token`,
        form: {
          client_id: id,
          client_secret: secret,
          grant_type: "client_credentials",
        },
        ...(timeoutMs == null ? {} : { timeoutMs }),
      });

      const token = asNonEmptyString(response.body?.access_token);
      if (token == null) {
        throw new Error("Flutterwave did not return a transfer access token.");
      }
      const expiresInSeconds = asNumber(response.body?.expires_in) ?? 600;
      transferTokenCache = {
        token,
        expiresAt: currentNow + Math.max(60, expiresInSeconds) * 1000,
      };
      return token;
    })();
    try {
      return await transferTokenPromise;
    } finally {
      transferTokenPromise = null;
    }
  }

  async function initializeWalletDepositPayment({
    txRef,
    amountNaira,
    redirectUrl,
    customerEmail,
    customerName,
    customerPhone,
    meta,
    paymentOptions = "banktransfer, card, ussd",
  }) {
    const reference = asNonEmptyString(txRef);
    const redirect = asNonEmptyString(redirectUrl);
    const email = asNonEmptyString(customerEmail);
    const amount = asNumber(amountNaira);

    if (reference == null) throw new Error("Invalid Flutterwave tx_ref.");
    if (amount == null || !Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_WHOLE_NAIRA) {
      throw new Error("Invalid Flutterwave payment amount.");
    }
    if (redirect == null) throw new Error("Missing Flutterwave redirect URL.");
    if (email == null) throw new Error("Missing Flutterwave customer email.");

    const customer = { email };
    const name = asNonEmptyString(customerName);
    const phone = asNonEmptyString(customerPhone);
    if (name != null) customer.name = name;
    if (phone != null) customer.phonenumber = phone;

    const response = await request({
      method: "POST",
      url: `${apiBaseUrl}/payments`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
      body: {
        tx_ref: reference,
        amount,
        currency: "NGN",
        redirect_url: redirect,
        payment_options: paymentOptions,
        customer,
        customizations: {
          title: "DigiCamp Wallet Deposit",
          description: "Fund your DigiCamp wallet",
        },
        meta: meta ?? undefined,
      },
    });

    const paymentLink = asNonEmptyString(response.body?.data?.link);
    if (paymentLink == null) {
      throw new Error("Flutterwave did not return a checkout link.");
    }

    return {
      paymentLink,
      raw: response.body,
    };
  }

  async function createBankTransferCharge({
    txRef,
    amountNaira,
    expiresSeconds,
    customerEmail,
    customerName,
    customerPhone,
    meta,
  } = {}) {
    const reference = asNonEmptyString(txRef);
    const email = asNonEmptyString(customerEmail);
    const amount = asNumber(amountNaira);
    const expires = asNumber(expiresSeconds);
    if (reference == null) throw new Error("Invalid Flutterwave tx_ref.");
    if (amount == null || amount <= 0 || !Number.isSafeInteger(amount) || amount > MAX_WHOLE_NAIRA) {
      throw new Error("Invalid Flutterwave bank-transfer amount.");
    }
    if (expires == null || expires <= 0 || !Number.isInteger(expires)) {
      throw new Error("Invalid Flutterwave bank-transfer expiry.");
    }
    if (email == null) throw new Error("Missing Flutterwave customer email.");

    const body = {
      tx_ref: reference,
      amount,
      currency: "NGN",
      email,
      is_permanent: false,
      bank_transfer_options: {
        expires,
      },
      meta: meta ?? undefined,
    };
    const name = asNonEmptyString(customerName);
    const phone = asNonEmptyString(customerPhone);
    if (name != null) body.fullname = name;
    if (phone != null) body.phone_number = phone;

    const response = await request({
      method: "POST",
      url: `${apiBaseUrl}/charges?type=bank_transfer`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
      body,
    });
    return response.body;
  }

  async function verifyTransactionById(transactionId) {
    const id = asNumber(transactionId);
    if (id == null || id <= 0) {
      throw new Error("Invalid Flutterwave transaction id.");
    }

    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/transactions/${id}/verify`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
    });

    return response.body?.data ?? null;
  }

  async function verifyTransactionByReference(txRef) {
    const reference = asNonEmptyString(txRef);
    if (reference == null) throw new Error("Invalid Flutterwave tx_ref.");

    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(
        reference
      )}`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
    });

    return response.body?.data ?? null;
  }

  async function listBanks({ country = "NG", includeProviderType = true } = {}) {
    const normalizedCountry = asNonEmptyString(country)?.toUpperCase() ?? "NG";
    const include = includeProviderType ? "?include_provider_type=1" : "";
    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/banks/${encodeURIComponent(normalizedCountry)}${include}`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
    });

    return Array.isArray(response.body?.data) ? response.body.data : [];
  }

  async function resolveBankAccount({ accountNumber, accountBank } = {}) {
    const number = asNonEmptyString(accountNumber);
    const bank = asNonEmptyString(accountBank);
    if (number == null || !/^[0-9]{10,20}$/.test(number)) {
      throw new Error("Invalid Flutterwave account number.");
    }
    if (bank == null) throw new Error("Invalid Flutterwave account bank.");

    const response = await request({
      method: "POST",
      url: `${apiBaseUrl}/accounts/resolve`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
      body: {
        account_number: number,
        account_bank: bank,
      },
    });

    return response.body?.data ?? null;
  }

  async function createDirectBankTransfer({
    accountBank,
    accountNumber,
    amountNaira,
    currency = "NGN",
    callbackUrl,
    narration,
    reference,
    idempotencyKey,
    traceId,
    meta,
  } = {}) {
    const bank = asNonEmptyString(accountBank);
    const number = asNonEmptyString(accountNumber);
    const amount = asNumber(amountNaira);
    const transferCurrency = asNonEmptyString(currency) ?? "NGN";
    const callback = asNonEmptyString(callbackUrl);
    const transferReference = asNonEmptyString(reference);
    const transferIdempotencyKey = asNonEmptyString(idempotencyKey);
    const transferTraceId = asNonEmptyString(traceId);

    if (bank == null) throw new Error("Invalid Flutterwave transfer bank code.");
    if (number == null || !/^[0-9]{10,20}$/.test(number)) {
      throw new Error("Invalid Flutterwave transfer account number.");
    }
    if (amount == null || !Number.isSafeInteger(amount) || amount <= 0 || amount > MAX_WHOLE_NAIRA) {
      throw new Error("Invalid Flutterwave transfer amount.");
    }
    if (callback == null) throw new Error("Missing Flutterwave transfer callback URL.");
    if (transferReference == null) {
      throw new Error("Invalid Flutterwave transfer reference.");
    }
    if (transferIdempotencyKey == null) {
      throw new Error("Invalid Flutterwave transfer idempotency key.");
    }
    if (transferTraceId == null) throw new Error("Invalid Flutterwave transfer trace id.");

    const token = await getTransferAccessToken();
    const response = await request({
      method: "POST",
      url: `${transferApiBaseUrl}/direct-transfers`,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Trace-Id": transferTraceId,
        "X-Idempotency-Key": transferIdempotencyKey,
      },
      body: {
        action: "instant",
        type: "bank",
        callback_url: callback,
        narration: asNonEmptyString(narration) ?? "DigiCamp Driver Withdrawal",
        reference: transferReference,
        payment_instruction: {
          amount: {
            value: amount,
            applies_to: "destination_currency",
          },
          source_currency: transferCurrency,
          destination_currency: transferCurrency,
          recipient: {
            bank: {
              code: bank,
              account_number: number,
            },
          },
        },
        meta: meta ?? undefined,
      },
    });

    return attachProviderResponseMetadata(
      response.body?.data ?? response.body ?? null,
      {
        idempotencyCacheHit:
          response.headers?.["x-idempotency-cache-hit"]
            ?.toString()
            .toLowerCase() === "true",
        statusCode: response.statusCode ?? null,
      }
    );
  }

  async function retrieveTransfer(transferId, { traceId } = {}) {
    const id = asNonEmptyString(transferId);
    if (id == null) throw new Error("Invalid Flutterwave transfer id.");
    const token = await getTransferAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
    };
    const safeTraceId = asNonEmptyString(traceId);
    if (safeTraceId != null) headers["X-Trace-Id"] = safeTraceId;

    const response = await request({
      method: "GET",
      url: `${transferApiBaseUrl}/transfers/${encodeURIComponent(id)}`,
      headers,
    });

    return response.body?.data ?? response.body ?? null;
  }

  function requireV4Header(value, fieldName) {
    const normalized = asNonEmptyString(value);
    if (normalized == null || !/^[A-Za-z0-9]{12,255}$/.test(normalized)) {
      throw new Error(`${fieldName} must contain 12 to 255 alphanumeric characters.`);
    }
    return normalized;
  }

  function requireV4Reference(value) {
    const normalized = asNonEmptyString(value);
    if (
      normalized == null ||
      normalized.length < 6 ||
      normalized.length > 42 ||
      !/^[A-Za-z0-9-]+$/.test(normalized)
    ) {
      throw new Error("Invalid Flutterwave V4 reference.");
    }
    return normalized;
  }

  async function v4Request({
    method,
    path,
    body,
    idempotencyKey,
    traceId,
    timeoutMs,
  }) {
    const requestBudgetMs = timeoutMs ?? 30000;
    const requestDeadlineMs = timeoutMs == null ? null : Date.now() + requestBudgetMs;
    const headers = {};
    if (idempotencyKey != null) {
      headers["X-Idempotency-Key"] = requireV4Header(
        idempotencyKey,
        "X-Idempotency-Key"
      );
    }
    const token = await getTransferAccessToken({ timeoutMs: requestBudgetMs });
    headers.Authorization = `Bearer ${token}`;
    if (traceId != null) {
      headers["X-Trace-Id"] = requireV4Header(traceId, "X-Trace-Id");
    }
    const remainingMs = requestDeadlineMs == null
      ? requestBudgetMs
      : requestDeadlineMs - Date.now();
    if (remainingMs <= 0) {
      const error = new Error("Flutterwave request timed out.");
      error.code = "FLW_REQUEST_TIMEOUT";
      error.provider = "flutterwave";
      error.providerTransportError = true;
      error.statusCode = 408;
      error.providerOperation = `${String(method).toUpperCase()} ${new URL(transferApiBaseUrl).hostname}${path.split("?")[0]}`;
      throw error;
    }
    const response = await request({
      method,
      url: `${transferApiBaseUrl}${path}`,
      headers,
      body,
      timeoutMs: remainingMs,
    });
    if (response.headers?.["x-idempotency-cache-hit"] === "true") {
      logger?.info?.({
        event: "flutterwave_v4_idempotency_cache_hit",
        method,
        path: path.split("?")[0],
        traceId: traceId ?? null,
      });
    }
    return response.body;
  }

  async function createV4Customer({
    firstName,
    lastName,
    email,
    idempotencyKey,
    traceId,
    timeoutMs,
  } = {}) {
    const first = asNonEmptyString(firstName);
    const last = asNonEmptyString(lastName);
    const customerEmail = asNonEmptyString(email);
    if (first == null || last == null) {
      throw new Error("Flutterwave customer first and last name are required.");
    }
    if (customerEmail == null) throw new Error("Flutterwave customer email is required.");
    const response = await v4Request({
      method: "POST",
      path: "/customers",
      idempotencyKey,
      traceId,
      timeoutMs,
      body: {
        name: { first, last },
        email: customerEmail,
      },
    });
    return response?.data ?? null;
  }

  async function createStaticVirtualAccount({
    reference,
    customerId,
    narration,
    identityType,
    identityNumber,
    idempotencyKey,
    traceId,
    timeoutMs,
  } = {}) {
    const accountReference = requireV4Reference(reference);
    const customer = asNonEmptyString(customerId);
    const accountNarration = asNonEmptyString(narration);
    const type = asNonEmptyString(identityType)?.toLowerCase();
    const identity = asNonEmptyString(identityNumber);
    if (customer == null) throw new Error("Flutterwave customer id is required.");
    if (accountNarration == null) throw new Error("Flutterwave narration is required.");
    if (!new Set(["nin", "bvn"]).has(type) || !/^[0-9]{11}$/.test(identity ?? "")) {
      throw new Error("A valid NIN or BVN is required.");
    }
    const response = await v4Request({
      method: "POST",
      path: "/virtual-accounts",
      idempotencyKey,
      traceId,
      timeoutMs,
      body: {
        reference: accountReference,
        customer_id: customer,
        amount: 0,
        currency: "NGN",
        bank_code: "090567",
        account_type: "static",
        narration: accountNarration,
        [type]: identity,
      },
    });
    return response?.data ?? null;
  }

  async function listVirtualAccounts({
    reference,
    page = 1,
    size = 10,
    traceId,
    timeoutMs,
  } = {}) {
    const params = new URLSearchParams();
    const normalizedReference = asNonEmptyString(reference);
    if (normalizedReference != null) params.set("reference", normalizedReference);
    params.set("page", `${Math.max(1, Number(page) || 1)}`);
    params.set("size", `${Math.max(10, Math.min(50, Number(size) || 10))}`);
    const response = await v4Request({
      method: "GET",
      path: `/virtual-accounts?${params.toString()}`,
      traceId,
      timeoutMs,
    });
    return {
      data: Array.isArray(response?.data) ? response.data : [],
      pageInfo: response?.meta?.page_info ?? null,
    };
  }

  async function retrieveVirtualAccount(virtualAccountId, { traceId } = {}) {
    const id = asNonEmptyString(virtualAccountId);
    if (id == null) throw new Error("Flutterwave virtual account id is required.");
    const response = await v4Request({
      method: "GET",
      path: `/virtual-accounts/${encodeURIComponent(id)}`,
      traceId,
    });
    return response?.data ?? null;
  }

  async function deactivateVirtualAccount(virtualAccountId, { traceId } = {}) {
    const id = asNonEmptyString(virtualAccountId);
    if (id == null) throw new Error("Flutterwave virtual account id is required.");
    const response = await v4Request({
      method: "PUT",
      path: `/virtual-accounts/${encodeURIComponent(id)}`,
      traceId,
      body: { action_type: "update_status", status: "inactive" },
    });
    return response?.data ?? response ?? null;
  }

  async function retrieveV4Charge(chargeId, { traceId } = {}) {
    const id = asNonEmptyString(chargeId);
    if (id == null || !/^[A-Za-z0-9_-]{6,128}$/.test(id)) {
      throw new Error("Invalid Flutterwave V4 charge id.");
    }
    const response = await v4Request({
      method: "GET",
      path: `/charges/${encodeURIComponent(id)}`,
      traceId,
    });
    return response?.data ?? null;
  }

  async function listV4Charges({
    status,
    reference,
    customerId,
    virtualAccountId,
    from,
    to,
    page = 1,
    size = 50,
    traceId,
  } = {}) {
    const params = new URLSearchParams();
    const values = {
      status,
      reference,
      customer_id: customerId,
      virtual_account_id: virtualAccountId,
      from,
      to,
    };
    for (const [keyName, value] of Object.entries(values)) {
      const normalized = asNonEmptyString(value);
      if (normalized != null) params.set(keyName, normalized);
    }
    params.set("page", `${Math.max(1, Number(page) || 1)}`);
    params.set("size", `${Math.max(10, Math.min(50, Number(size) || 50))}`);
    const response = await v4Request({
      method: "GET",
      path: `/charges?${params.toString()}`,
      traceId,
    });
    return {
      data: Array.isArray(response?.data) ? response.data : [],
      pageInfo: response?.meta?.page_info ?? null,
    };
  }

  logger?.info?.({ event: "flutterwave_client_ready" });

  return {
    initializeWalletDepositPayment,
    createBankTransferCharge,
    verifyTransactionById,
    verifyTransactionByReference,
    listBanks,
    resolveBankAccount,
    getTransferAccessToken,
    createDirectBankTransfer,
    retrieveTransfer,
    createV4Customer,
    createStaticVirtualAccount,
    listVirtualAccounts,
    retrieveVirtualAccount,
    deactivateVirtualAccount,
    retrieveV4Charge,
    listV4Charges,
  };
}

module.exports = {
  getProviderResponseMetadata,
  createFlutterwaveClient,
  createFlutterwaveHttpError,
  requestJson,
  asNonEmptyString,
  asNumber,
};
