const https = require("https");
const { URL } = require("url");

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

function requestJson({ method, url, headers, body, form, family }) {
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
        const chunks = [];
        response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsedBody = null;
          if (text.trim().length > 0) {
            try {
              parsedBody = JSON.parse(text);
            } catch (_) {
              parsedBody = null;
            }
          }

          if ((response.statusCode ?? 500) >= 400) {
            const message =
              parsedBody?.message ||
              parsedBody?.error ||
              `Flutterwave request failed with ${response.statusCode}.`;
            const error = new Error(message);
            error.statusCode = response.statusCode;
            error.responseBody = parsedBody;
            return reject(error);
          }

          return resolve({
            statusCode: response.statusCode ?? 200,
            body: parsedBody,
          });
        });
      }
    );

    request.on("error", reject);
    request.setTimeout(15000, () =>
      request.destroy(new Error("Flutterwave request timed out."))
    );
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

  async function getTransferAccessToken({ now = Date.now } = {}) {
    const currentNow = typeof now === "function" ? now() : Date.now();
    if (
      transferTokenCache?.token &&
      Number.isFinite(transferTokenCache.expiresAt) &&
      transferTokenCache.expiresAt - currentNow > 60_000
    ) {
      return transferTokenCache.token;
    }

    const { oauthClientId: id, oauthClientSecret: secret } =
      requireTransferCredentials();
    const response = await request({
      method: "POST",
      url: `${idpBaseUrl}/token`,
      form: {
        client_id: id,
        client_secret: secret,
        grant_type: "client_credentials",
      },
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
  }

  async function initializeSubscriptionPayment({
    txRef,
    amountNaira,
    billingEmail,
    paymentPlanId,
    redirectUrl,
    customerName,
    customerPhone,
    meta,
  }) {
    const response = await request({
      method: "POST",
      url: `${apiBaseUrl}/payments`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
      body: {
        tx_ref: txRef,
        amount: amountNaira,
        currency: "NGN",
        redirect_url: redirectUrl,
        payment_plan: paymentPlanId,
        customer: {
          email: billingEmail,
          name: customerName,
          phone_number: customerPhone ?? undefined,
        },
        customizations: {
          title: "Uniride Pro",
          description: "Monthly Uniride Pro subscription",
        },
        meta: meta ?? undefined,
      },
    });

    const checkoutUrl = asNonEmptyString(response.body?.data?.link);
    if (checkoutUrl == null) {
      throw new Error("Flutterwave did not return a checkout link.");
    }

    return {
      checkoutUrl,
      raw: response.body,
    };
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
    if (amount == null || amount <= 0) {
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
    if (amount == null || amount <= 0) {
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

    return response.body?.data ?? response.body ?? null;
  }

  async function retrieveTransfer(transferId, { idempotencyKey, traceId } = {}) {
    const id = asNonEmptyString(transferId);
    if (id == null) throw new Error("Invalid Flutterwave transfer id.");
    const token = await getTransferAccessToken();
    const headers = {
      Authorization: `Bearer ${token}`,
    };
    const safeTraceId = asNonEmptyString(traceId);
    const safeIdempotencyKey = asNonEmptyString(idempotencyKey);
    if (safeTraceId != null) headers["X-Trace-Id"] = safeTraceId;
    if (safeIdempotencyKey != null) headers["X-Idempotency-Key"] = safeIdempotencyKey;

    const response = await request({
      method: "GET",
      url: `${transferApiBaseUrl}/transfers/${encodeURIComponent(id)}`,
      headers,
    });

    return response.body?.data ?? response.body ?? null;
  }

  async function retryTransfer({
    transferId,
    reference,
    callbackUrl,
    idempotencyKey,
    traceId,
    meta,
  } = {}) {
    const id = asNonEmptyString(transferId);
    const retryReference = asNonEmptyString(reference);
    const callback = asNonEmptyString(callbackUrl);
    const retryIdempotencyKey = asNonEmptyString(idempotencyKey);
    const retryTraceId = asNonEmptyString(traceId);
    if (id == null) throw new Error("Invalid Flutterwave transfer id.");
    if (retryReference == null) throw new Error("Invalid Flutterwave retry reference.");
    if (callback == null) throw new Error("Missing Flutterwave transfer callback URL.");
    if (retryIdempotencyKey == null) {
      throw new Error("Invalid Flutterwave retry idempotency key.");
    }
    if (retryTraceId == null) throw new Error("Invalid Flutterwave retry trace id.");

    const token = await getTransferAccessToken();
    const response = await request({
      method: "POST",
      url: `${transferApiBaseUrl}/transfers/${encodeURIComponent(id)}/retries`,
      headers: {
        Authorization: `Bearer ${token}`,
        "X-Trace-Id": retryTraceId,
        "X-Idempotency-Key": retryIdempotencyKey,
      },
      body: {
        action: "retry",
        reference: retryReference,
        callback_url: callback,
        meta: meta ?? undefined,
      },
    });

    return response.body?.data ?? response.body ?? null;
  }

  async function listSubscriptions() {
    const response = await request({
      method: "GET",
      url: `${apiBaseUrl}/subscriptions`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
    });

    return Array.isArray(response.body?.data) ? response.body.data : [];
  }

  async function cancelSubscription(subscriptionId) {
    const id = asNumber(subscriptionId);
    if (id == null || id <= 0) {
      throw new Error("Invalid Flutterwave subscription id.");
    }

    const response = await request({
      method: "PUT",
      url: `${apiBaseUrl}/subscriptions/${id}/cancel`,
      headers: {
        Authorization: `Bearer ${requireSecretKey()}`,
      },
    });

    return response.body?.data ?? null;
  }

  logger?.info?.({ event: "flutterwave_client_ready" });

  return {
    initializeSubscriptionPayment,
    initializeWalletDepositPayment,
    verifyTransactionById,
    verifyTransactionByReference,
    listBanks,
    resolveBankAccount,
    getTransferAccessToken,
    createDirectBankTransfer,
    retrieveTransfer,
    retryTransfer,
    listSubscriptions,
    cancelSubscription,
  };
}

module.exports = {
  createFlutterwaveClient,
  requestJson,
  asNonEmptyString,
  asNumber,
};
